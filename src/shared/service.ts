// Request handling for the Swoop game server. Platform-neutral: the Supabase Edge Function supplies a
// Postgres-backed Repo, and the tests supply an in-memory one.
//
// Every request is one JSON object: { op, code?, token?, payload?, v? }.
//  - op is one of the original socket event names ('room:create', 'game:action', ...), plus
//    'room:sync' (heartbeat / fetch my view) and 'room:tick' (run anything that has come due).
//  - token is the player's secret session token. Only its SHA-256 hash is stored.
// The reply is an Ack, plus the caller's private RoomView and the chat when they are in a room.
import type { Ack, ChatMessage, JoinResult, RoomView } from './protocol';
import { DEFAULT_TIMING, fail, newRoom, RoomOps, type RoomData, type Timing } from './roomcore';
import { hashToken, isRoomCode, newToken, roomCode, sanitizeName } from './security';
import { cleanNote, cleanUpload, type HandRecord, type MoveRecord, type NoteRecord } from './training';

export interface RoomRow { data: RoomData; version: number }

export type WriteResult = { write: 'none' } | { write: 'save'; data: RoomData; version: number } | { write: 'delete' };

export interface Repo {
  /**
   * Run `fn` while holding an exclusive lock on the room (so concurrent requests apply one at a time),
   * then perform the write it asks for plus any presence updates recorded with `touch`.
   */
  withRoom<T>(code: string, fn: (row: RoomRow | null, presence: Record<string, number>, touch: (playerId: string, at: number) => void) => Promise<WriteResult & { result: T }>): Promise<T>;
  /** Insert a brand-new room. Returns false if the code is already taken. */
  insertRoom(code: string, data: RoomData, playerId: string, at: number): Promise<boolean>;
  /** Tell everyone in the room that it changed (no game data is sent this way). */
  broadcast(code: string, version: number): Promise<void>;
  /** Delete rooms nobody has used for a while. */
  sweep(): Promise<void>;
  countRooms(): Promise<number>;
  /**
   * Save recorded human moves and hand results (for improving the AI). Optional: stores without it skip logging.
   * Online games call it after replying (it may run in the background); uploads from phones pass wait=true.
   */
  logTraining?(moves: MoveRecord[], hands: HandRecord[], wait?: boolean): Promise<void>;
  logNote?(note: NoteRecord): Promise<void>;
}

export interface Reply<T = unknown> extends Ack<T> {
  view?: RoomView;
  chat?: ChatMessage[];
  /** True when the caller's view is already current (sync/tick with an up-to-date version). */
  same?: boolean;
}

export interface Deps {
  repo: Repo;
  now: () => number;
  timing?: Partial<Timing>;
  /** Refuse to create rooms once this many exist. */
  maxRooms?: number;
}

const AUTH_OPS = new Set([
  'room:resume', 'room:sync', 'room:tick', 'room:leave',
  'lobby:ready', 'lobby:settings', 'lobby:addAI', 'lobby:removeAI', 'lobby:kick', 'lobby:start',
  'game:action', 'game:readyNext', 'game:replaceWithAI', 'game:rematchVote', 'game:rematch', 'game:toLobby',
  'chat:send', 'chat:mute'
]);

export async function handleRequest(body: unknown, deps: Deps): Promise<Reply> {
  if (!body || typeof body !== 'object') return fail('bad_request', 'Invalid request.');
  const req = body as { op?: unknown; code?: unknown; token?: unknown; payload?: any; v?: unknown };
  const op = typeof req.op === 'string' ? req.op : '';
  const timing: Timing = { ...DEFAULT_TIMING, ...deps.timing };
  const p = req.payload;

  if (op === 'room:create') return create(p, deps, timing);
  if (op === 'room:join') return join(p, deps, timing);
  if (op === 'log:upload') return upload(p, deps);
  if (op === 'log:note') return saveNote(p, deps);
  if (AUTH_OPS.has(op)) return authed(op, req.code, req.token, p, typeof req.v === 'number' ? req.v : null, deps, timing);
  return fail('bad_request', 'Unknown request.');
}

async function create(p: any, deps: Deps, timing: Timing): Promise<Reply<JoinResult>> {
  const name = sanitizeName(p?.name);
  if (!name) return fail('bad_name', 'Enter a display name.');
  await deps.repo.sweep().catch(() => {});
  if (await deps.repo.countRooms() >= (deps.maxRooms ?? 2000)) return fail('busy', 'Too many rooms are open right now. Try again soon.');
  const token = newToken();
  const tokenHash = await hashToken(token);
  for (let attempt = 0; attempt < 10; attempt++) {
    const now = deps.now();
    const code = roomCode();
    const presence: Record<string, number> = {};
    const ops = new RoomOps(newRoom(code, now), { ...timing, now, presence });
    const player = ops.createHost(name, p?.avatar, tokenHash);
    ops.plan();
    if (await deps.repo.insertRoom(code, ops.room, player.id, now)) {
      return { ok: true, data: { code, token, playerId: player.id }, view: ops.viewForPlayer(player, 1), chat: ops.room.chat };
    }
  }
  return fail('server_error', 'Could not create a room. Try again.');
}

async function join(p: any, deps: Deps, timing: Timing): Promise<Reply<JoinResult>> {
  const code = typeof p?.code === 'string' ? p.code.trim().toUpperCase() : '';
  if (!isRoomCode(code)) return fail('bad_code', 'Room codes are six letters or numbers.');
  const name = sanitizeName(p?.name);
  const token = newToken();
  const tokenHash = await hashToken(token);
  let version = 0;
  const reply = await deps.repo.withRoom<Reply<JoinResult>>(code, async (row, presence, touch) => {
    if (!row) return { write: 'none', result: fail('no_room', 'Room not found. Check the code with your host.') };
    if (!name) return { write: 'none', result: fail('bad_name', 'Enter a display name.') };
    const now = deps.now();
    const ops = new RoomOps(row.data, { ...timing, now, presence });
    ops.reconcile();
    const r = ops.join(name, p?.avatar, tokenHash);
    if (!r.ok || !r.data) return { write: 'none', result: r as Reply<JoinResult> };
    const player = r.data;
    touch(player.id, now);
    ops.runDue();
    ops.plan();
    ops.room.lastActivity = now;
    version = row.version + 1;
    return {
      write: 'save', data: ops.room, version,
      result: { ok: true, data: { code, token, playerId: player.id }, view: ops.viewForPlayer(player, version), chat: ops.room.chat }
    };
  });
  if (reply.ok) await deps.repo.broadcast(code, version).catch(() => {});
  return reply;
}

async function authed(op: string, rawCode: unknown, token: unknown, p: any, knownVersion: number | null, deps: Deps, timing: Timing): Promise<Reply> {
  const code = typeof rawCode === 'string' ? rawCode.toUpperCase() : '';
  if (!isRoomCode(code) || typeof token !== 'string' || !token || token.length > 100) return fail('bad_session', 'Session not found.');
  const tokenHash = await hashToken(token);
  let changedVersion = 0;
  let training: RoomOps['training'] | null = null;
  const reply = await deps.repo.withRoom<Reply>(code, async (row, presence, touch) => {
    if (!row) return { write: 'none', result: fail('no_room', 'That room has closed.') };
    const now = deps.now();
    const ops = new RoomOps(row.data, { ...timing, now, presence });
    const player = ops.findByTokenHash(tokenHash);
    if (!player) {
      const reason = ops.kickReason(tokenHash);
      return { write: 'none', result: reason ? fail('kicked', reason) : fail('bad_session', 'Session not found for this room.') };
    }
    const before = JSON.stringify(row.data);
    training = ops.training;
    presence[player.id] = now;
    ops.reconcile();
    let result: Ack = { ok: true };
    if (op !== 'room:resume' && op !== 'room:sync' && op !== 'room:tick') result = ops.dispatch(player, op, p);
    if (ops.deleted) return { write: 'delete', result };
    if (op !== 'room:leave') touch(player.id, now);
    ops.runDue();
    ops.plan();
    const changed = JSON.stringify(ops.room) !== before;
    const version = changed ? row.version + 1 : row.version;
    if (changed) { ops.room.lastActivity = now; changedVersion = version; }
    const out: Reply = { ...result };
    if (op === 'room:resume') out.data = { code, token, playerId: player.id } satisfies JoinResult;
    if (op === 'room:leave') {
      // The player is gone; nothing more to show them.
    } else if (!changed && knownVersion === version && (op === 'room:sync' || op === 'room:tick')) {
      out.same = true;
    } else {
      out.view = ops.viewForPlayer(player, version);
      out.chat = ops.room.chat;
    }
    return changed ? { write: 'save', data: ops.room, version, result: out } : { write: 'none', result: out };
  });
  if (changedVersion) await deps.repo.broadcast(code, changedVersion).catch(() => {});
  const t = training as RoomOps['training'] | null;
  if (t && (t.moves.length || t.hands.length) && changedVersion) await deps.repo.logTraining?.(t.moves, t.hands).catch(() => {});
  return reply;
}

/** A player's explanation of a move that surprised Super Hard. */
async function saveNote(p: any, deps: Deps): Promise<Reply> {
  const note = cleanNote(p);
  if (!note || !deps.repo.logNote) return { ok: true, data: { saved: 0 } };
  try { await deps.repo.logNote(note); } catch { return fail('server_error', 'Could not save.'); }
  return { ok: true, data: { saved: 1 } };
}

/** Records from solo games, uploaded by phones in batches. */
async function upload(p: any, deps: Deps): Promise<Reply> {
  if (!deps.repo.logTraining) return { ok: true, data: { saved: 0 } };
  const { moves, hands } = cleanUpload(p ?? {});
  if (!moves.length && !hands.length) return { ok: true, data: { saved: 0 } };
  try { await deps.repo.logTraining(moves, hands, true); } catch { return fail('server_error', 'Could not save.'); }
  return { ok: true, data: { saved: moves.length + hands.length } };
}
