// Authoritative multiplayer room logic, written as plain functions over a RoomData object so it can run
// in a stateless serverless function (Supabase Edge Functions). Each request loads a room, applies one
// operation plus anything that has come due (AI moves, turn timer, disconnect grace), and saves it back.
//
// This is a port of the original Socket.IO RoomManager. The rules engine and AI are unchanged; what
// changed is how time and connections are handled:
//  - Timers are replaced by due times. `room.dueAt` says when the next automatic step (an AI move, a
//    turn-timer expiry, a grace period ending) should happen, and clients ask the server to "tick" then.
//  - Sockets are replaced by presence. Each phone pings regularly; a player is connected while their
//    last ping is recent (`staleMs`).
import { applyAction, createGame, EngineError, nextHand, viewFor } from './engine';
import { chooseAction } from './ai';
import { CardMemory } from './memory';
import { lookaheadAction, usesLookahead } from './lookahead';
import { AVATARS, QUICK_MESSAGES, REACTIONS } from './protocol';
import type { Ack, ChatMessage, RoomPhase, RoomView, SeatView } from './protocol';
import { DEFAULT_SETTINGS } from './types';
import type { Action, Difficulty, GameSettings, GameState } from './types';
import { cryptoRand, newId, sanitizeChat } from './security';
import { handRecords, moveRecord, type HandRecord, type MoveRecord } from './training';

export interface PlayerRec { id: string; tokenHash: string; name: string; avatar: string; seat: number }
export interface SeatRec {
  kind: 'human' | 'ai' | 'empty';
  playerId?: string;
  name: string;
  avatar: string;
  ready: boolean;
  connected: boolean;
  disconnectedAt: number | null;
  replacedByAI: boolean;
  pendingReclaim: boolean;
  chatMuted: boolean;
  /** The player opted out of having their moves recorded (Settings). */
  noLog?: boolean;
}
export interface RoomData {
  code: string;
  hostId: string | null;
  createdAt: number;
  lastActivity: number;
  phase: RoomPhase;
  settings: GameSettings;
  seats: SeatRec[];
  players: Record<string, PlayerRec>;
  game: GameState | null;
  readyNext: boolean[];
  rematchVotes: boolean[];
  chat: ChatMessage[];
  turnDeadline: number | null;
  recentActionIds: string[];
  /** When the game state last changed (AI moves are paced from here). */
  actAt: number;
  /** Game seq the current turn deadline belongs to. */
  turnSeq: number | null;
  /** When the next automatic step is due, or null. */
  dueAt: number | null;
  /** Players removed by the host, so their phone can be told why (token hash -> reason). */
  kicked: { h: string; reason: string }[];
  /** Chat rate limiting (token bucket per player). */
  chatBuckets: Record<string, { tokens: number; at: number }>;
}

export interface Timing {
  /** Pause before an AI move. */
  aiDelayMs: number;
  /** A player counts as disconnected once their last ping is older than this. */
  staleMs: number;
  /** Milliseconds per "second" for grace periods and turn timers (tests use a small value). */
  secondMs: number;
}
export const DEFAULT_TIMING: Timing = { aiDelayMs: 1100, staleMs: 25_000, secondMs: 1000 };

export interface Ctx extends Timing {
  now: number;
  /** playerId -> last ping time (ms). */
  presence: Record<string, number>;
}

const BOT_NAMES = ['Ava', 'Milo', 'Zara', 'Otis', 'Juno', 'Rex'];

export function ok(): Ack { return { ok: true }; }
export function fail(code: string, error: string): { ok: false; code: string; error: string } { return { ok: false, code, error }; }

function emptySeat(): SeatRec {
  return { kind: 'empty', name: 'Open seat', avatar: '', ready: false, connected: false, disconnectedAt: null, replacedByAI: false, pendingReclaim: false, chatMuted: false };
}

export function newRoom(code: string, now: number): RoomData {
  return {
    code, hostId: null, createdAt: now, lastActivity: now, phase: 'lobby', settings: { ...DEFAULT_SETTINGS },
    seats: [0, 1, 2, 3].map(() => emptySeat()), players: {}, game: null,
    readyNext: [false, false, false, false], rematchVotes: [false, false, false, false], chat: [], turnDeadline: null, recentActionIds: [],
    actAt: now, turnSeq: null, dueAt: null, kicked: [], chatBuckets: {}
  };
}

export class RoomOps {
  /** Set when the last player leaves: the room should be deleted. */
  deleted = false;
  /** Human moves and hand results recorded during this request (see training.ts), saved by the caller. */
  training: { moves: MoveRecord[]; hands: HandRecord[] } = { moves: [], hands: [] };

  constructor(public room: RoomData, private c: Ctx) {}

  private get now() { return this.c.now; }

  // ---------------------------------------------------------------- views
  private graceExpired(seat: number): boolean {
    const s = this.room.seats[seat];
    return s.kind === 'human' && !s.connected && !!s.disconnectedAt && this.now - s.disconnectedAt >= this.room.settings.graceSeconds * this.c.secondMs;
  }

  seatView(i: number): SeatView {
    const room = this.room;
    const s = room.seats[i];
    return {
      kind: s.kind, name: s.name, avatar: s.avatar, playerId: s.playerId, ready: s.kind !== 'human' || s.ready,
      connected: s.kind !== 'human' || s.connected, isHost: !!s.playerId && s.playerId === room.hostId,
      aiControlled: s.kind === 'human' && (s.replacedByAI || this.graceExpired(i)),
      difficulty: s.kind === 'ai' ? room.settings.aiDifficulty : undefined, chatMuted: s.chatMuted
    };
  }

  viewForPlayer(p: PlayerRec, version: number): RoomView {
    const room = this.room;
    return {
      code: room.code,
      phase: room.phase,
      seats: room.seats.map((_, i) => this.seatView(i)),
      settings: room.settings,
      you: { playerId: p.id, seat: p.seat, isHost: room.hostId === p.id },
      game: room.game ? viewFor(room.game, p.seat) : null,
      turnDeadline: room.turnDeadline,
      readyNext: room.readyNext,
      rematchVotes: room.rematchVotes,
      serverTime: this.now,
      version,
      dueAt: room.dueAt
    };
  }

  findByTokenHash(h: string): PlayerRec | undefined {
    return Object.values(this.room.players).find((p) => p.tokenHash === h);
  }

  kickReason(h: string): string | undefined {
    return this.room.kicked.find((k) => k.h === h)?.reason;
  }

  // ---------------------------------------------------------------- helpers
  private pushChat(m: Omit<ChatMessage, 'id' | 'ts'>) {
    const room = this.room;
    room.chat.push({ ...m, id: newId('m'), ts: this.now });
    if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
  }

  private system(text: string) {
    this.pushChat({ seat: -1, name: 'Table', kind: 'system', text });
  }

  private botName(): string {
    const used = new Set(this.room.seats.map((s) => s.name));
    return 'Bot ' + (BOT_NAMES.find((n) => !used.has('Bot ' + n)) ?? 'X');
  }

  private makeAI(seat: number) {
    this.room.seats[seat] = {
      kind: 'ai', name: this.botName(), avatar: '🤖', ready: true, connected: true,
      disconnectedAt: null, replacedByAI: false, pendingReclaim: false, chatMuted: false
    };
  }

  private anyoneConnected(): boolean {
    return this.room.seats.some((s) => s.kind === 'human' && s.connected);
  }

  // ---------------------------------------------------------------- room lifecycle
  addPlayer(seat: number, name: string, avatar: unknown, tokenHash: string): PlayerRec {
    const room = this.room;
    const p: PlayerRec = {
      id: newId('p'), tokenHash, name, seat,
      avatar: typeof avatar === 'string' && AVATARS.includes(avatar) ? avatar : AVATARS[seat]
    };
    room.players[p.id] = p;
    room.seats[seat] = {
      kind: 'human', playerId: p.id, name, avatar: p.avatar, ready: false, connected: true,
      disconnectedAt: null, replacedByAI: false, pendingReclaim: false, chatMuted: false
    };
    this.c.presence[p.id] = this.now;
    return p;
  }

  /** Host creates the room: they take seat 0. `name` must already be sanitised. */
  createHost(name: string, avatar: unknown, tokenHash: string): PlayerRec {
    const player = this.addPlayer(0, name, avatar, tokenHash);
    this.room.hostId = player.id;
    this.room.seats[0].ready = true;
    return player;
  }

  /** `name` must already be sanitised. */
  join(name: string, avatar: unknown, tokenHash: string): Ack<PlayerRec> {
    const room = this.room;
    if (room.phase !== 'lobby') return fail('locked', 'This game has already started. Only existing players can rejoin.');
    let seat = room.seats.findIndex((s) => s.kind === 'empty');
    if (seat < 0) seat = room.seats.findIndex((s) => s.kind === 'ai'); // humans displace AI in the lobby
    if (seat < 0) return fail('full', 'This room is full.');
    const player = this.addPlayer(seat, name, avatar, tokenHash);
    this.system(`${name} joined.`);
    return { ok: true, data: player };
  }

  removePlayer(player: PlayerRec, kickReason: string | null) {
    const room = this.room;
    if (kickReason) {
      room.kicked.push({ h: player.tokenHash, reason: kickReason });
      if (room.kicked.length > 20) room.kicked.shift();
    }
    delete room.players[player.id];
    delete room.chatBuckets[player.id];
    const name = player.name;
    if (room.phase === 'lobby') room.seats[player.seat] = emptySeat();
    else { this.makeAI(player.seat); room.seats[player.seat].name = `${name} (AI)`; }
    this.system(room.phase === 'lobby' ? `${name} left.` : `${name} left - the AI takes over their seat.`);
    if (room.hostId === player.id) this.transferHost();
    if (!Object.keys(room.players).length) this.deleted = true;
  }

  private transferHost() {
    const room = this.room;
    const next = room.seats.find((s) => s.kind === 'human' && s.connected && s.playerId && room.players[s.playerId])
      ?? room.seats.find((s) => s.kind === 'human' && s.playerId && room.players[s.playerId]);
    room.hostId = next?.playerId ?? null;
    if (next) { next.ready = true; this.system(`${next.name} is now the host.`); }
  }

  /**
   * Bring connection state in line with presence: mark players whose pings stopped as disconnected,
   * and players who are back as reconnected (taking their seat back from the AI at a safe point).
   * Also hands hosting over if the host has been gone past the grace period.
   */
  reconcile() {
    const room = this.room;
    const now = this.now;
    room.seats.forEach((seat, i) => {
      if (seat.kind !== 'human' || !seat.playerId) return;
      const player = room.players[seat.playerId];
      if (!player) return;
      const seen = this.c.presence[seat.playerId];
      const live = seen !== undefined && now - seen < this.c.staleMs;
      if (seat.connected && !live) {
        seat.connected = false;
        seat.disconnectedAt = seen !== undefined ? Math.min(now, seen + this.c.staleMs) : now;
        if (room.phase === 'lobby') seat.ready = false;
        this.system(`${player.name} disconnected.`);
      } else if (!seat.connected && live) {
        seat.connected = true;
        seat.disconnectedAt = null;
        if (seat.replacedByAI) {
          // Regain control at a safe point between turns.
          if (room.phase === 'playing' && room.game?.current === i) seat.pendingReclaim = true;
          else seat.replacedByAI = false;
        }
        if (!room.hostId || !room.players[room.hostId]) room.hostId = player.id;
        this.system(`${player.name} reconnected.`);
      }
    });
    // Transfer hosting if the host has been gone past the grace period.
    if (room.hostId) {
      const hs = room.seats.find((s) => s.playerId === room.hostId);
      if (hs && !hs.connected && hs.disconnectedAt && now - hs.disconnectedAt > room.settings.graceSeconds * this.c.secondMs) {
        if (room.seats.some((s) => s.kind === 'human' && s.connected)) this.transferHost();
      }
    }
  }

  // ---------------------------------------------------------------- operations
  /** Apply one client operation for `player`. Mirrors the original socket events. */
  dispatch(player: PlayerRec, op: string, p: any): Ack {
    const room = this.room;
    switch (op) {
      case 'room:leave':
        this.removePlayer(player, null);
        return ok();
      case 'lobby:ready':
        if (room.phase !== 'lobby') return fail('not_lobby', 'The game has started.');
        room.seats[player.seat].ready = !!p?.ready;
        return ok();
      case 'lobby:settings':
        if (room.hostId !== player.id) return fail('not_host', 'Only the host can change rules.');
        if (room.phase !== 'lobby') return fail('not_lobby', 'Rules are locked once the game starts.');
        room.settings = cleanSettings({ ...room.settings, ...(p?.settings ?? {}) });
        for (const s of room.seats) if (s.kind === 'human' && s.playerId !== room.hostId) s.ready = false; // re-review rules
        return ok();
      case 'lobby:addAI': {
        if (room.hostId !== player.id || room.phase !== 'lobby') return fail('not_host', 'Only the host can add AI in the lobby.');
        const seat = p?.seat;
        if (!Number.isInteger(seat) || room.seats[seat]?.kind !== 'empty') return fail('bad_seat', 'That seat is not open.');
        this.makeAI(seat);
        return ok();
      }
      case 'lobby:removeAI': {
        if (room.hostId !== player.id || room.phase !== 'lobby') return fail('not_host', 'Only the host can remove AI in the lobby.');
        const seat = p?.seat;
        if (!Number.isInteger(seat) || room.seats[seat]?.kind !== 'ai') return fail('bad_seat', 'No AI in that seat.');
        room.seats[seat] = emptySeat();
        return ok();
      }
      case 'lobby:kick': {
        if (room.hostId !== player.id) return fail('not_host', 'Only the host can remove players.');
        if (room.phase !== 'lobby') return fail('not_lobby', 'Players can only be removed in the lobby. Use "Replace with AI" during a game.');
        const target = typeof p?.playerId === 'string' ? room.players[p.playerId] : undefined;
        if (!target || target.id === player.id) return fail('bad_player', 'Unknown player.');
        this.removePlayer(target, 'You were removed from the room by the host.');
        return ok();
      }
      case 'lobby:start':
        return this.start(player);
      case 'game:action':
        return this.action(player, p);
      case 'game:readyNext':
        if (room.phase !== 'handOver') return fail('bad_phase', 'Not between hands.');
        room.readyNext[player.seat] = true;
        this.maybeNextHand();
        return ok();
      case 'game:replaceWithAI': {
        if (room.hostId !== player.id) return fail('not_host', 'Only the host can do that.');
        const s = Number.isInteger(p?.seat) ? room.seats[p.seat] : undefined;
        if (!s || s.kind !== 'human' || s.connected) return fail('bad_seat', 'Only disconnected players can be replaced.');
        s.replacedByAI = true;
        this.system(`${s.name} is now played by the AI until they return.`);
        return ok();
      }
      case 'game:rematchVote': {
        if (room.phase !== 'gameOver') return fail('bad_phase', 'The game is not over.');
        room.rematchVotes[player.seat] = !!p?.vote;
        const humans = room.seats.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === 'human' && s.connected);
        if (humans.length && humans.every(({ i }) => room.rematchVotes[i])) this.startGame();
        return ok();
      }
      case 'game:rematch':
        if (room.hostId !== player.id) return fail('not_host', 'Only the host can start a rematch.');
        if (room.phase !== 'gameOver') return fail('bad_phase', 'The game is not over.');
        this.startGame();
        return ok();
      case 'game:toLobby':
        if (room.hostId !== player.id) return fail('not_host', 'Only the host can do that.');
        if (room.phase !== 'gameOver') return fail('bad_phase', 'Finish the game first.');
        room.phase = 'lobby';
        room.game = null;
        for (const s of room.seats) if (s.kind === 'human') { s.ready = s.playerId === room.hostId; s.replacedByAI = false; }
        return ok();
      case 'chat:send':
        return this.chat(player, p);
      case 'chat:mute': {
        if (room.hostId !== player.id) return fail('not_host', 'Only the host can mute players.');
        const t = typeof p?.playerId === 'string' ? room.players[p.playerId] : undefined;
        if (!t) return fail('bad_player', 'Unknown player.');
        room.seats[t.seat].chatMuted = !!p?.muted;
        return ok();
      }
      default:
        return fail('bad_request', 'Unknown request.');
    }
  }

  // ---------------------------------------------------------------- gameplay
  private start(player: PlayerRec): Ack {
    const room = this.room;
    if (room.hostId !== player.id) return fail('not_host', 'Only the host can start.');
    if (room.phase !== 'lobby') return fail('not_lobby', 'Already started.');
    const notReady = room.seats.filter((s) => s.kind === 'human' && (!s.ready || !s.connected) && s.playerId !== room.hostId);
    if (notReady.length) return fail('not_ready', `Waiting for ${notReady.map((s) => s.name).join(', ')} to be ready.`);
    this.startGame();
    return ok();
  }

  private startGame() {
    const room = this.room;
    room.seats.forEach((s, i) => { if (s.kind === 'empty') this.makeAI(i); });
    const prevDealer = room.game ? room.game.dealer : cryptoRand(4);
    room.game = createGame(room.settings, cryptoRand, (prevDealer + 1) % 4);
    room.phase = 'playing';
    room.readyNext = [false, false, false, false];
    room.rematchVotes = [false, false, false, false];
    room.recentActionIds = [];
    room.actAt = this.now;
    this.system('Game started. Good luck!');
  }

  private action(player: PlayerRec, p: { actionId: string; seq: number; action: Action; log?: boolean } | undefined): Ack {
    const room = this.room;
    if (!p || typeof p.actionId !== 'string' || p.actionId.length > 64) return fail('bad_action', 'Invalid request.');
    if (room.recentActionIds.includes(p.actionId)) return fail('duplicate', 'Already processed.');
    if (!room.game || room.phase !== 'playing') return fail('not_playing', 'No hand in progress.');
    if (p.seq !== room.game.seq) return fail('stale', 'The table changed - try again.');
    const seat = room.seats[player.seat];
    if (seat.replacedByAI && !seat.pendingReclaim) return fail('ai_controlled', 'The AI is covering your seat. You will regain control shortly.');
    if (seat.pendingReclaim) return fail('ai_controlled', 'You will regain control after this turn.');
    const action = sanitizeAction(p.action);
    seat.noLog = p.log === false;
    // Compare with what Super Hard would do, from the position before the move (recorded only if the move is legal).
    let rec: MoveRecord | null = null;
    if (!seat.noLog && action && room.game) {
      try {
        rec = moveRecord({ source: 'online', room: room.code, game: room.game.gameId, player: player.id, name: player.name }, viewFor(room.game, player.seat), action);
      } catch { rec = null; }
    }
    const err = this.apply(player.seat, action);
    if (err) return err;
    if (rec) this.training.moves.push(rec);
    room.recentActionIds.push(p.actionId);
    if (room.recentActionIds.length > 50) room.recentActionIds.shift();
    return ok();
  }

  /** Apply an action authoritatively on a copy, then commit. Returns an error Ack or null. */
  private apply(seat: number, action: Action | null): Ack | null {
    const room = this.room;
    if (!room.game || !action) return fail('bad_action', 'Invalid action.');
    const next = structuredClone(room.game);
    try {
      applyAction(next, seat, action);
    } catch (e) {
      if (e instanceof EngineError) return fail(e.code, e.message);
      throw e;
    }
    room.game = next;
    room.actAt = this.now;
    this.afterChange();
    return null;
  }

  private afterChange() {
    const room = this.room;
    const g = room.game!;
    // Hand back control to returning players once their turn is over.
    room.seats.forEach((s, i) => {
      if (s.pendingReclaim && (g.current !== i || g.phase !== 'playing')) { s.pendingReclaim = false; s.replacedByAI = false; }
    });
    if (g.phase === 'handOver' || g.phase === 'gameOver') {
      if (room.phase === 'playing') {
        // A hand just ended: record how each (opted-in) human did.
        const seats = room.seats.flatMap((s, i) => (s.kind === 'human' && s.playerId && !s.noLog ? [{ seat: i, player: s.playerId, name: s.name }] : []));
        if (seats.length) this.training.hands.push(...handRecords(g, seats, { source: 'online', room: room.code }));
      }
      room.phase = g.phase;
      room.readyNext = room.seats.map((s) => s.kind !== 'human');
    } else {
      room.phase = 'playing';
    }
  }

  private maybeNextHand() {
    const room = this.room;
    if (room.phase !== 'handOver' || !room.game) return;
    const allReady = room.seats.every((s, i) => s.kind !== 'human' || !s.connected || s.replacedByAI || room.readyNext[i]);
    const anyHuman = room.seats.some((s) => s.kind === 'human' && s.connected);
    if (!allReady && anyHuman) return;
    nextHand(room.game, cryptoRand);
    room.phase = 'playing';
    room.readyNext = [false, false, false, false];
    room.actAt = this.now;
  }

  /** Who moves automatically on the current turn, and when. Null when a connected human is to act with no timer. */
  private autoMove(): { due: number; difficulty: Difficulty; timeout: boolean } | null {
    const room = this.room;
    const g = room.game;
    // Nobody connected: freeze the table (progress is preserved) until someone comes back.
    if (!this.anyoneConnected()) return null;
    if (room.phase !== 'playing' || !g || g.phase !== 'playing') return null;
    const seat = room.seats[g.current];
    const paced = room.actAt + this.c.aiDelayMs;
    if (seat.kind !== 'human' || seat.replacedByAI || seat.pendingReclaim) return { due: paced, difficulty: room.settings.aiDifficulty, timeout: false };
    if (!seat.connected) {
      const graceEnd = (seat.disconnectedAt ?? this.now) + room.settings.graceSeconds * this.c.secondMs;
      return { due: Math.max(graceEnd, paced), difficulty: 'medium', timeout: false };
    }
    if (room.turnDeadline !== null) return { due: room.turnDeadline, difficulty: 'medium', timeout: true };
    return null;
  }

  /** Perform at most one automatic step that has come due. */
  runDue() {
    const room = this.room;
    if (room.phase === 'handOver') { this.maybeNextHand(); return; }
    this.planTurnTimer();
    const auto = this.autoMove();
    if (!auto || this.now < auto.due) return;
    const g = room.game!;
    const seatIdx = g.current;
    if (auto.timeout) this.system(`${room.seats[seatIdx].name} ran out of time - auto-play.`);
    const view = viewFor(g, seatIdx);
    const mem = CardMemory.fromLog(g.log, view);
    const action = usesLookahead(auto.difficulty) ? lookaheadAction(view, mem) : chooseAction(view, auto.difficulty, Math.random, mem);
    const err = this.apply(seatIdx, action);
    if (err) console.error('AI produced invalid action', err, action);
  }

  private planTurnTimer() {
    const room = this.room;
    const g = room.game;
    const seat = g ? room.seats[g.current] : undefined;
    const timed = room.settings.turnTimer > 0 && room.phase === 'playing' && g?.phase === 'playing' && !!seat
      && seat.kind === 'human' && seat.connected && !seat.replacedByAI && !seat.pendingReclaim && this.anyoneConnected();
    if (!timed) { room.turnDeadline = null; room.turnSeq = null; return; }
    if (room.turnSeq !== g!.seq || room.turnDeadline === null) {
      room.turnDeadline = this.now + room.settings.turnTimer * this.c.secondMs;
      room.turnSeq = g!.seq;
    }
  }

  /** Work out the turn deadline and when clients should next ask the server to tick. Call after any change. */
  plan() {
    const room = this.room;
    this.planTurnTimer();
    const times: number[] = [];
    const auto = this.autoMove();
    if (auto) times.push(auto.due);
    // Host hand-over once the host's grace period ends.
    const hs = room.hostId ? room.seats.find((s) => s.playerId === room.hostId) : undefined;
    if (hs && !hs.connected && hs.disconnectedAt && this.anyoneConnected()) times.push(hs.disconnectedAt + room.settings.graceSeconds * this.c.secondMs + 1);
    room.dueAt = times.length ? Math.min(...times) : null;
  }

  private chat(player: PlayerRec, p: { kind: 'text' | 'quick' | 'reaction'; text: string } | undefined): Ack {
    const room = this.room;
    if (!room.settings.chatEnabled) return fail('chat_off', 'Chat is turned off for this room.');
    if (room.seats[player.seat].chatMuted) return fail('muted', 'The host has muted your chat.');
    if (!this.takeChatToken(player.id)) return fail('rate_limited', 'You are sending messages too quickly.');
    const kind = p?.kind;
    let text = '';
    if (kind === 'quick') { if (!QUICK_MESSAGES.includes(p!.text)) return fail('bad_msg', 'Unknown message.'); text = p!.text; }
    else if (kind === 'reaction') { if (!REACTIONS.includes(p!.text)) return fail('bad_msg', 'Unknown reaction.'); text = p!.text; }
    else if (kind === 'text') { text = sanitizeChat(p!.text); if (!text) return fail('bad_msg', 'Empty message.'); }
    else return fail('bad_msg', 'Unknown message.');
    this.pushChat({ seat: player.seat, name: player.name, kind, text });
    return ok();
  }

  /** Token bucket: 5 messages in a burst, refilling one every two seconds. */
  private takeChatToken(pid: string): boolean {
    const capacity = 5, perSecond = 0.5;
    const b = this.room.chatBuckets[pid] ?? { tokens: capacity, at: this.now };
    b.tokens = Math.min(capacity, b.tokens + ((this.now - b.at) / 1000) * perSecond);
    b.at = this.now;
    this.room.chatBuckets[pid] = b;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

function cleanSettings(s: GameSettings): GameSettings {
  const pick = <T>(v: T, allowed: T[], d: T) => (allowed.includes(v) ? v : d);
  return {
    maxFourMatching: !!s.maxFourMatching,
    allowAddAfterCollect: !!s.allowAddAfterCollect,
    allowNewMysterySameTurn: !!s.allowNewMysterySameTurn,
    aiDifficulty: pick(s.aiDifficulty === 'lookahead' ? 'superhard' : s.aiDifficulty, ['easy', 'medium', 'hard', 'superhard'], 'medium'),
    endScore: pick(Number(s.endScore) as GameSettings['endScore'], [100, 200, 300, 500], 300),
    turnTimer: pick(Number(s.turnTimer) as GameSettings['turnTimer'], [0, 30, 60, 120], 0),
    graceSeconds: pick(Number(s.graceSeconds), [30, 60, 120, 300], 60),
    chatEnabled: s.chatEnabled !== false
  };
}

function sanitizeAction(a: unknown): Action | null {
  if (!a || typeof a !== 'object') return null;
  const x = a as Record<string, unknown>;
  const idList = (v: unknown) => Array.isArray(v) && v.length <= 12 && v.every((s) => typeof s === 'string' && s.length < 20) ? (v as string[]) : null;
  switch (x.type) {
    case 'play': { const ids = idList(x.cardIds); return ids ? { type: 'play', cardIds: ids, collect: x.collect === true } : null; }
    case 'add': { const ids = idList(x.cardIds); return ids ? { type: 'add', cardIds: ids } : null; }
    case 'mystery': return Number.isInteger(x.slot) ? { type: 'mystery', slot: x.slot as number } : null;
    case 'pass': return { type: 'pass' };
    default: return null;
  }
}
