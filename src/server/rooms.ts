// Authoritative multiplayer room management. All shuffling, validation and scoring happens here.
import type { Server, Socket } from 'socket.io';
import { applyAction, createGame, EngineError, nextHand, viewFor } from '../shared/engine.js';
import { chooseAction } from '../shared/ai.js';
import { AVATARS, QUICK_MESSAGES, REACTIONS } from '../shared/protocol.js';
import type { Ack, ChatMessage, ClientEvents, JoinResult, RoomPhase, RoomView, ServerEvents, SeatView } from '../shared/protocol.js';
import { DEFAULT_SETTINGS } from '../shared/types.js';
import type { Action, Difficulty, GameSettings, GameState } from '../shared/types.js';
import { cryptoRand, hashToken, isRoomCode, newId, newToken, RateLimiter, roomCode, sanitizeChat, sanitizeName } from './security.js';
import type { RoomStore } from './store.js';

type IO = Server<ClientEvents, ServerEvents>;
type Sock = Socket<ClientEvents, ServerEvents>;

interface PlayerRec { id: string; tokenHash: string; name: string; avatar: string; seat: number }
interface SeatRec {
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
}

const BOT_NAMES = ['Ava', 'Milo', 'Zara', 'Otis', 'Juno', 'Rex'];

export interface RoomManagerOptions {
  aiDelayMs?: number;
  roomIdleMs?: number;
  emptyRoomMs?: number;
  /** Milliseconds per 'second' for grace periods and turn timers (tests use a small value). */
  secondMs?: number;
  /** Rooms one IP may create in a burst. */
  createBurst?: number;
}

export class RoomManager {
  rooms = new Map<string, RoomData>();
  private sockets = new Map<string, string>(); // playerId -> socket.id
  private timers = new Map<string, NodeJS.Timeout[]>();
  private saveTimers = new Map<string, NodeJS.Timeout>();
  private actionLimiter = new RateLimiter(20, 8);
  private chatLimiter = new RateLimiter(5, 0.5);
  private createLimiter: RateLimiter;
  private aiDelay: number;
  private roomIdleMs: number;
  private emptyRoomMs: number;
  private sec: number;

  constructor(private io: IO, private store: RoomStore, opts: RoomManagerOptions = {}) {
    this.aiDelay = opts.aiDelayMs ?? 1100;
    this.roomIdleMs = opts.roomIdleMs ?? 6 * 3600_000;
    this.emptyRoomMs = opts.emptyRoomMs ?? 30 * 60_000;
    this.sec = opts.secondMs ?? 1000;
    this.createLimiter = new RateLimiter(opts.createBurst ?? 10, 0.2);
  }

  async restore(): Promise<void> {
    for (const { code, data } of await this.store.loadAll()) {
      const room = data as RoomData;
      if (!room?.seats || !isRoomCode(code)) continue;
      const now = Date.now();
      for (const s of room.seats) if (s.kind === 'human') { s.connected = false; s.disconnectedAt = now; }
      room.turnDeadline = null;
      this.rooms.set(code, room);
      this.schedule(room);
    }
  }

  // ---------------------------------------------------------------- helpers
  private touch(room: RoomData) {
    room.lastActivity = Date.now();
    clearTimeout(this.saveTimers.get(room.code));
    this.saveTimers.set(room.code, setTimeout(() => {
      this.saveTimers.delete(room.code);
      if (this.rooms.has(room.code)) this.store.save(room.code, room).catch((e) => console.error('save failed', e));
    }, 150));
  }

  private seatView(room: RoomData, i: number): SeatView {
    const s = room.seats[i];
    return {
      kind: s.kind, name: s.name, avatar: s.avatar, playerId: s.playerId, ready: s.kind !== 'human' || s.ready,
      connected: s.kind !== 'human' || s.connected, isHost: !!s.playerId && s.playerId === room.hostId,
      aiControlled: s.kind === 'human' && (s.replacedByAI || this.graceExpired(room, i)),
      difficulty: s.kind === 'ai' ? room.settings.aiDifficulty : undefined, chatMuted: s.chatMuted
    };
  }

  private graceExpired(room: RoomData, seat: number): boolean {
    const s = room.seats[seat];
    return s.kind === 'human' && !s.connected && !!s.disconnectedAt && Date.now() - s.disconnectedAt >= room.settings.graceSeconds * this.sec;
  }

  private viewForPlayer(room: RoomData, p: PlayerRec): RoomView {
    return {
      code: room.code,
      phase: room.phase,
      seats: room.seats.map((_, i) => this.seatView(room, i)),
      settings: room.settings,
      you: { playerId: p.id, seat: p.seat, isHost: room.hostId === p.id },
      game: room.game ? viewFor(room.game, p.seat) : null,
      turnDeadline: room.turnDeadline,
      readyNext: room.readyNext,
      rematchVotes: room.rematchVotes,
      serverTime: Date.now()
    };
  }

  broadcast(room: RoomData) {
    for (const p of Object.values(room.players)) {
      const sid = this.sockets.get(p.id);
      if (!sid) continue;
      this.io.to(sid).emit('room:state', this.viewForPlayer(room, p));
    }
  }

  private pushChat(room: RoomData, m: Omit<ChatMessage, 'id' | 'ts'>) {
    const msg: ChatMessage = { ...m, id: newId('m'), ts: Date.now() };
    room.chat.push(msg);
    if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
    this.io.to(`room:${room.code}`).emit('chat:message', msg);
  }

  private system(room: RoomData, text: string) {
    this.pushChat(room, { seat: -1, name: 'Table', kind: 'system', text });
  }

  private botName(room: RoomData): string {
    const used = new Set(room.seats.map((s) => s.name));
    return 'Bot ' + (BOT_NAMES.find((n) => !used.has('Bot ' + n)) ?? 'X');
  }

  private makeAI(room: RoomData, seat: number) {
    room.seats[seat] = {
      kind: 'ai', name: this.botName(room), avatar: '🤖', ready: true, connected: true,
      disconnectedAt: null, replacedByAI: false, pendingReclaim: false, chatMuted: false
    };
  }

  private emptySeat(): SeatRec {
    return { kind: 'empty', name: 'Open seat', avatar: '', ready: false, connected: false, disconnectedAt: null, replacedByAI: false, pendingReclaim: false, chatMuted: false };
  }

  private ctx(socket: Sock): { room: RoomData; player: PlayerRec } | null {
    const code = socket.data.code as string | undefined;
    const pid = socket.data.playerId as string | undefined;
    if (!code || !pid) return null;
    const room = this.rooms.get(code);
    const player = room?.players[pid];
    if (!room || !player || this.sockets.get(pid) !== socket.id) return null;
    return { room, player };
  }

  private bind(socket: Sock, room: RoomData, player: PlayerRec) {
    const old = this.sockets.get(player.id);
    if (old && old !== socket.id) {
      const oldSock = this.io.sockets.sockets.get(old);
      oldSock?.emit('room:kicked', { reason: 'Opened in another tab or device.' });
      if (oldSock) { oldSock.data.code = undefined; oldSock.leave(`room:${room.code}`); }
    }
    this.sockets.set(player.id, socket.id);
    socket.data.code = room.code;
    socket.data.playerId = player.id;
    socket.join(`room:${room.code}`);
    socket.emit('chat:history', room.chat);
  }

  // ---------------------------------------------------------------- socket wiring
  attach(socket: Sock) {
    const ip = (socket.handshake.headers['x-forwarded-for'] as string | undefined)?.split(',')[0].trim() || socket.handshake.address;
    const guard = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
      if (!this.actionLimiter.take(socket.id)) {
        const ack = a[a.length - 1];
        if (typeof ack === 'function') (ack as (r: Ack) => void)({ ok: false, error: 'Slow down!', code: 'rate_limited' });
        return;
      }
      try { fn(...a); } catch (e) {
        console.error(e);
        const ack = a[a.length - 1];
        if (typeof ack === 'function') (ack as (r: Ack) => void)({ ok: false, error: 'Server error', code: 'server_error' });
      }
    };
    const reply = (ack: unknown, r: Ack) => { if (typeof ack === 'function') (ack as (r: Ack) => void)(r); };

    socket.on('room:create', guard((p, ack) => {
      if (!this.createLimiter.take(ip)) return reply(ack, { ok: false, error: 'Too many rooms created. Try again soon.', code: 'rate_limited' });
      reply(ack, this.create(socket, p?.name, p?.avatar));
    }));
    socket.on('room:join', guard((p, ack) => reply(ack, this.join(socket, p?.code, p?.name, p?.avatar))));
    socket.on('room:resume', guard((p, ack) => reply(ack, this.resume(socket, p?.code, p?.token))));
    socket.on('room:leave', guard((ack) => reply(ack, this.leave(socket))));
    socket.on('lobby:ready', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.phase !== 'lobby') return fail('not_lobby', 'The game has started.');
      room.seats[player.seat].ready = !!p?.ready;
      return ok();
    }))));
    socket.on('lobby:settings', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id) return fail('not_host', 'Only the host can change rules.');
      if (room.phase !== 'lobby') return fail('not_lobby', 'Rules are locked once the game starts.');
      room.settings = cleanSettings({ ...room.settings, ...(p?.settings ?? {}) });
      for (const s of room.seats) if (s.kind === 'human' && s.playerId !== room.hostId) s.ready = false; // re-review rules
      return ok();
    }))));
    socket.on('lobby:addAI', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id || room.phase !== 'lobby') return fail('not_host', 'Only the host can add AI in the lobby.');
      const seat = p?.seat;
      if (!Number.isInteger(seat) || room.seats[seat]?.kind !== 'empty') return fail('bad_seat', 'That seat is not open.');
      this.makeAI(room, seat);
      return ok();
    }))));
    socket.on('lobby:removeAI', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id || room.phase !== 'lobby') return fail('not_host', 'Only the host can remove AI in the lobby.');
      const seat = p?.seat;
      if (!Number.isInteger(seat) || room.seats[seat]?.kind !== 'ai') return fail('bad_seat', 'No AI in that seat.');
      room.seats[seat] = this.emptySeat();
      return ok();
    }))));
    socket.on('lobby:kick', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id) return fail('not_host', 'Only the host can remove players.');
      if (room.phase !== 'lobby') return fail('not_lobby', 'Players can only be removed in the lobby. Use "Replace with AI" during a game.');
      const target = room.players[p?.playerId];
      if (!target || target.id === player.id) return fail('bad_player', 'Unknown player.');
      this.removePlayer(room, target, 'You were removed from the room by the host.');
      return ok();
    }))));
    socket.on('lobby:start', guard((ack) => reply(ack, this.withCtx(socket, ({ room, player }) => this.start(room, player)))));
    socket.on('game:action', guard((p, ack) => reply(ack, this.action(socket, p))));
    socket.on('game:readyNext', guard((ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.phase !== 'handOver') return fail('bad_phase', 'Not between hands.');
      room.readyNext[player.seat] = true;
      this.maybeNextHand(room);
      return ok();
    }))));
    socket.on('game:replaceWithAI', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id) return fail('not_host', 'Only the host can do that.');
      const s = room.seats[p?.seat];
      if (!s || s.kind !== 'human' || s.connected) return fail('bad_seat', 'Only disconnected players can be replaced.');
      s.replacedByAI = true;
      this.system(room, `${s.name} is now played by the AI until they return.`);
      return ok();
    }))));
    socket.on('game:rematchVote', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.phase !== 'gameOver') return fail('bad_phase', 'The game is not over.');
      room.rematchVotes[player.seat] = !!p?.vote;
      const humans = room.seats.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === 'human' && s.connected);
      if (humans.length && humans.every(({ i }) => room.rematchVotes[i])) this.startGame(room);
      return ok();
    }))));
    socket.on('game:rematch', guard((ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id) return fail('not_host', 'Only the host can start a rematch.');
      if (room.phase !== 'gameOver') return fail('bad_phase', 'The game is not over.');
      this.startGame(room);
      return ok();
    }))));
    socket.on('game:toLobby', guard((ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id) return fail('not_host', 'Only the host can do that.');
      if (room.phase !== 'gameOver') return fail('bad_phase', 'Finish the game first.');
      room.phase = 'lobby';
      room.game = null;
      for (const s of room.seats) if (s.kind === 'human') { s.ready = s.playerId === room.hostId; s.replacedByAI = false; }
      return ok();
    }))));
    socket.on('chat:send', (p, ack) => reply(ack, this.chat(socket, p)));
    socket.on('chat:mute', guard((p, ack) => reply(ack, this.withCtx(socket, ({ room, player }) => {
      if (room.hostId !== player.id) return fail('not_host', 'Only the host can mute players.');
      const t = room.players[p?.playerId];
      if (!t) return fail('bad_player', 'Unknown player.');
      room.seats[t.seat].chatMuted = !!p?.muted;
      return ok();
    }))));
    socket.on('disconnect', () => this.onDisconnect(socket));
  }

  private withCtx(socket: Sock, fn: (c: { room: RoomData; player: PlayerRec }) => Ack): Ack {
    const c = this.ctx(socket);
    if (!c) return fail('no_room', 'You are not in a room.');
    const r = fn(c);
    if (r.ok && this.rooms.has(c.room.code)) { this.touch(c.room); this.broadcast(c.room); }
    return r;
  }

  // ---------------------------------------------------------------- room lifecycle
  create(socket: Sock, rawName: unknown, avatar: unknown): Ack<JoinResult> {
    const name = sanitizeName(rawName);
    if (!name) return fail('bad_name', 'Enter a display name.');
    this.leave(socket);
    let code = roomCode();
    while (this.rooms.has(code)) code = roomCode();
    const now = Date.now();
    const room: RoomData = {
      code, hostId: null, createdAt: now, lastActivity: now, phase: 'lobby', settings: { ...DEFAULT_SETTINGS },
      seats: [0, 1, 2, 3].map(() => this.emptySeat()), players: {}, game: null,
      readyNext: [false, false, false, false], rematchVotes: [false, false, false, false], chat: [], turnDeadline: null, recentActionIds: []
    };
    this.rooms.set(code, room);
    const token = newToken();
    const player = this.addPlayer(room, 0, name, avatar, token);
    room.hostId = player.id;
    room.seats[0].ready = true;
    this.bind(socket, room, player);
    this.touch(room);
    this.broadcast(room);
    return { ok: true, data: { code, token, playerId: player.id } };
  }

  private addPlayer(room: RoomData, seat: number, name: string, avatar: unknown, token: string): PlayerRec {
    const p: PlayerRec = {
      id: newId('p'), tokenHash: hashToken(token), name, seat,
      avatar: typeof avatar === 'string' && AVATARS.includes(avatar) ? avatar : AVATARS[seat]
    };
    room.players[p.id] = p;
    room.seats[seat] = {
      kind: 'human', playerId: p.id, name, avatar: p.avatar, ready: false, connected: true,
      disconnectedAt: null, replacedByAI: false, pendingReclaim: false, chatMuted: false
    };
    return p;
  }

  join(socket: Sock, rawCode: unknown, rawName: unknown, avatar: unknown): Ack<JoinResult> {
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    if (!isRoomCode(code)) return fail('bad_code', 'Room codes are six letters or numbers.');
    const room = this.rooms.get(code);
    if (!room) return fail('no_room', 'Room not found. Check the code with your host.');
    const name = sanitizeName(rawName);
    if (!name) return fail('bad_name', 'Enter a display name.');
    if (room.phase !== 'lobby') return fail('locked', 'This game has already started. Only existing players can rejoin.');
    let seat = room.seats.findIndex((s) => s.kind === 'empty');
    if (seat < 0) seat = room.seats.findIndex((s) => s.kind === 'ai'); // humans displace AI in the lobby
    if (seat < 0) return fail('full', 'This room is full.');
    this.leave(socket);
    const token = newToken();
    const player = this.addPlayer(room, seat, name, avatar, token);
    this.bind(socket, room, player);
    this.system(room, `${name} joined.`);
    this.touch(room);
    this.broadcast(room);
    return { ok: true, data: { code, token, playerId: player.id } };
  }

  resume(socket: Sock, rawCode: unknown, token: unknown): Ack<JoinResult> {
    const code = typeof rawCode === 'string' ? rawCode.toUpperCase() : '';
    if (!isRoomCode(code) || typeof token !== 'string' || token.length > 100) return fail('bad_session', 'Session not found.');
    const room = this.rooms.get(code);
    if (!room) return fail('no_room', 'That room has closed.');
    const h = hashToken(token);
    const player = Object.values(room.players).find((p) => p.tokenHash === h);
    if (!player) return fail('bad_session', 'Session not found for this room.');
    const seat = room.seats[player.seat];
    const wasAway = !seat.connected;
    seat.connected = true;
    seat.disconnectedAt = null;
    if (seat.replacedByAI) {
      // Regain control at a safe point between turns.
      if (room.phase === 'playing' && room.game?.current === player.seat) seat.pendingReclaim = true;
      else seat.replacedByAI = false;
    }
    if (!room.hostId || !room.players[room.hostId]) room.hostId = player.id;
    this.bind(socket, room, player);
    if (wasAway) this.system(room, `${player.name} reconnected.`);
    this.schedule(room);
    this.touch(room);
    this.broadcast(room);
    return { ok: true, data: { code, token, playerId: player.id } };
  }

  leave(socket: Sock): Ack {
    const c = this.ctx(socket);
    if (!c) return ok();
    const { room, player } = c;
    this.sockets.delete(player.id);
    socket.leave(`room:${room.code}`);
    socket.data.code = undefined;
    this.removePlayer(room, player, null);
    return ok();
  }

  private removePlayer(room: RoomData, player: PlayerRec, kickReason: string | null) {
    const sid = this.sockets.get(player.id);
    if (sid) {
      const s = this.io.sockets.sockets.get(sid);
      if (kickReason) s?.emit('room:kicked', { reason: kickReason });
      if (s) { s.leave(`room:${room.code}`); s.data.code = undefined; }
      this.sockets.delete(player.id);
    }
    delete room.players[player.id];
    const name = player.name;
    if (room.phase === 'lobby') room.seats[player.seat] = this.emptySeat();
    else { this.makeAI(room, player.seat); room.seats[player.seat].name = `${name} (AI)`; }
    this.system(room, room.phase === 'lobby' ? `${name} left.` : `${name} left - the AI takes over their seat.`);
    if (room.hostId === player.id) this.transferHost(room);
    if (!Object.keys(room.players).length) { this.deleteRoom(room.code); return; }
    this.schedule(room);
    this.touch(room);
    this.broadcast(room);
  }

  private transferHost(room: RoomData) {
    const next = room.seats.find((s) => s.kind === 'human' && s.connected && s.playerId && room.players[s.playerId])
      ?? room.seats.find((s) => s.kind === 'human' && s.playerId && room.players[s.playerId]);
    room.hostId = next?.playerId ?? null;
    if (next) { next.ready = true; this.system(room, `${next.name} is now the host.`); }
  }

  deleteRoom(code: string) {
    for (const t of this.timers.get(code) ?? []) clearTimeout(t);
    this.timers.delete(code);
    clearTimeout(this.saveTimers.get(code));
    this.rooms.delete(code);
    this.store.remove(code).catch(() => {});
  }

  private onDisconnect(socket: Sock) {
    const c = this.ctx(socket);
    if (!c) return;
    const { room, player } = c;
    this.sockets.delete(player.id);
    const seat = room.seats[player.seat];
    seat.connected = false;
    seat.disconnectedAt = Date.now();
    if (room.phase === 'lobby') seat.ready = false;
    this.system(room, `${player.name} disconnected.`);
    this.schedule(room);
    this.touch(room);
    this.broadcast(room);
  }

  /** Remove idle rooms. Called periodically. */
  sweep(now = Date.now()) {
    for (const room of this.rooms.values()) {
      const anyone = room.seats.some((s) => s.kind === 'human' && s.connected);
      if (now - room.lastActivity > this.roomIdleMs || (!anyone && now - room.lastActivity > this.emptyRoomMs)) this.deleteRoom(room.code);
      else if (room.hostId) {
        // Transfer hosting if the host has been gone past the grace period.
        const hs = room.seats.find((s) => s.playerId === room.hostId);
        if (hs && !hs.connected && hs.disconnectedAt && now - hs.disconnectedAt > room.settings.graceSeconds * this.sec) {
          const other = room.seats.find((s) => s.kind === 'human' && s.connected);
          if (other) { this.transferHost(room); this.touch(room); this.broadcast(room); }
        }
      }
    }
  }

  // ---------------------------------------------------------------- gameplay
  private start(room: RoomData, player: PlayerRec): Ack {
    if (room.hostId !== player.id) return fail('not_host', 'Only the host can start.');
    if (room.phase !== 'lobby') return fail('not_lobby', 'Already started.');
    const notReady = room.seats.filter((s) => s.kind === 'human' && (!s.ready || !s.connected) && s.playerId !== room.hostId);
    if (notReady.length) return fail('not_ready', `Waiting for ${notReady.map((s) => s.name).join(', ')} to be ready.`);
    this.startGame(room);
    return ok();
  }

  private startGame(room: RoomData) {
    room.seats.forEach((s, i) => { if (s.kind === 'empty') this.makeAI(room, i); });
    const prevDealer = room.game ? room.game.dealer : cryptoRand(4);
    room.game = createGame(room.settings, cryptoRand, (prevDealer + 1) % 4);
    room.phase = 'playing';
    room.readyNext = [false, false, false, false];
    room.rematchVotes = [false, false, false, false];
    room.recentActionIds = [];
    this.system(room, 'Game started. Good luck!');
    this.schedule(room);
    this.touch(room);
    this.broadcast(room);
  }

  private action(socket: Sock, p: { actionId: string; seq: number; action: Action } | undefined): Ack {
    const c = this.ctx(socket);
    if (!c) return fail('no_room', 'You are not in a room.');
    const { room, player } = c;
    if (!p || typeof p.actionId !== 'string' || p.actionId.length > 64) return fail('bad_action', 'Invalid request.');
    if (room.recentActionIds.includes(p.actionId)) return fail('duplicate', 'Already processed.');
    if (!room.game || room.phase !== 'playing') return fail('not_playing', 'No hand in progress.');
    if (p.seq !== room.game.seq) return fail('stale', 'The table changed - try again.');
    const seat = room.seats[player.seat];
    if (seat.replacedByAI && !seat.pendingReclaim) return fail('ai_controlled', 'The AI is covering your seat. You will regain control shortly.');
    if (seat.pendingReclaim) return fail('ai_controlled', 'You will regain control after this turn.');
    const err = this.apply(room, player.seat, sanitizeAction(p.action));
    if (err) return err;
    room.recentActionIds.push(p.actionId);
    if (room.recentActionIds.length > 50) room.recentActionIds.shift();
    return ok();
  }

  /** Apply an action authoritatively on a copy, then commit. Returns an error Ack or null. */
  private apply(room: RoomData, seat: number, action: Action | null): Ack | null {
    if (!room.game || !action) return fail('bad_action', 'Invalid action.');
    const next = structuredClone(room.game);
    try {
      applyAction(next, seat, action);
    } catch (e) {
      if (e instanceof EngineError) return fail(e.code, e.message);
      throw e;
    }
    room.game = next;
    this.afterChange(room);
    return null;
  }

  private afterChange(room: RoomData) {
    const g = room.game!;
    // Hand back control to returning players once their turn is over.
    room.seats.forEach((s, i) => {
      if (s.pendingReclaim && (g.current !== i || g.phase !== 'playing')) { s.pendingReclaim = false; s.replacedByAI = false; }
    });
    if (g.phase === 'handOver' || g.phase === 'gameOver') {
      room.phase = g.phase;
      room.readyNext = room.seats.map((s) => s.kind !== 'human');
    } else {
      room.phase = 'playing';
    }
    this.schedule(room);
    this.touch(room);
    this.broadcast(room);
  }

  private maybeNextHand(room: RoomData) {
    if (room.phase !== 'handOver' || !room.game) return;
    const allReady = room.seats.every((s, i) => s.kind !== 'human' || !s.connected || s.replacedByAI || room.readyNext[i]);
    const anyHuman = room.seats.some((s) => s.kind === 'human' && s.connected);
    if (!allReady && anyHuman) return;
    nextHand(room.game, cryptoRand);
    room.phase = 'playing';
    room.readyNext = [false, false, false, false];
    this.schedule(room);
    this.touch(room);
    this.broadcast(room);
  }

  /** Decide who acts next and set the right timers (AI move, grace expiry, turn timer). */
  private schedule(room: RoomData) {
    for (const t of this.timers.get(room.code) ?? []) clearTimeout(t);
    const timers: NodeJS.Timeout[] = [];
    this.timers.set(room.code, timers);
    room.turnDeadline = null;
    const g = room.game;
    // Nobody connected: freeze the table (progress is preserved) until someone reconnects.
    if (!room.seats.some((s) => s.kind === 'human' && s.connected)) return;
    if (room.phase === 'handOver') {
      // If nobody is around to press ready, continue automatically after a pause.
      timers.push(setTimeout(() => this.maybeNextHand(room), 500));
      return;
    }
    if (room.phase !== 'playing' || !g || g.phase !== 'playing') return;
    const seatIdx = g.current;
    const seat = room.seats[seatIdx];
    const seq = g.seq;
    const aiMove = (difficulty: Difficulty, delay: number) => {
      timers.push(setTimeout(() => {
        if (!room.game || room.game.seq !== seq || !this.rooms.has(room.code)) return;
        const action = chooseAction(viewFor(room.game, seatIdx), difficulty);
        const err = this.apply(room, seatIdx, action);
        if (err) {
          console.error('AI produced invalid action', err, action);
          this.schedule(room);
        }
      }, delay));
    };
    const human = seat.kind === 'human';
    if (!human) return aiMove(room.settings.aiDifficulty, this.aiDelay);
    if (seat.replacedByAI || seat.pendingReclaim) return aiMove(room.settings.aiDifficulty, this.aiDelay);
    if (!seat.connected) {
      const remaining = seat.disconnectedAt ? seat.disconnectedAt + room.settings.graceSeconds * this.sec - Date.now() : 0;
      if (remaining <= 0) return aiMove('medium', this.aiDelay);
      timers.push(setTimeout(() => { this.schedule(room); this.broadcast(room); }, remaining + 20));
      return;
    }
    if (room.settings.turnTimer > 0) {
      const ms = room.settings.turnTimer * this.sec;
      room.turnDeadline = Date.now() + ms;
      timers.push(setTimeout(() => {
        if (!room.game || room.game.seq !== seq) return;
        this.system(room, `${seat.name} ran out of time - auto-play.`);
        aiMove('medium', 0);
      }, ms));
    }
  }

  private chat(socket: Sock, p: { kind: 'text' | 'quick' | 'reaction'; text: string } | undefined): Ack {
    const c = this.ctx(socket);
    if (!c) return fail('no_room', 'You are not in a room.');
    const { room, player } = c;
    if (!room.settings.chatEnabled) return fail('chat_off', 'Chat is turned off for this room.');
    if (room.seats[player.seat].chatMuted) return fail('muted', 'The host has muted your chat.');
    if (!this.chatLimiter.take(player.id)) return fail('rate_limited', 'You are sending messages too quickly.');
    const kind = p?.kind;
    let text = '';
    if (kind === 'quick') { if (!QUICK_MESSAGES.includes(p!.text)) return fail('bad_msg', 'Unknown message.'); text = p!.text; }
    else if (kind === 'reaction') { if (!REACTIONS.includes(p!.text)) return fail('bad_msg', 'Unknown reaction.'); text = p!.text; }
    else if (kind === 'text') { text = sanitizeChat(p!.text); if (!text) return fail('bad_msg', 'Empty message.'); }
    else return fail('bad_msg', 'Unknown message.');
    this.pushChat(room, { seat: player.seat, name: player.name, kind, text });
    this.touch(room);
    return ok();
  }
}

function ok(): Ack { return { ok: true }; }
function fail(code: string, error: string): { ok: false; code: string; error: string } { return { ok: false, code, error }; }

function cleanSettings(s: GameSettings): GameSettings {
  const pick = <T>(v: T, allowed: T[], d: T) => (allowed.includes(v) ? v : d);
  return {
    maxFourMatching: !!s.maxFourMatching,
    allowAddAfterCollect: !!s.allowAddAfterCollect,
    allowNewMysterySameTurn: !!s.allowNewMysterySameTurn,
    aiDifficulty: pick(s.aiDifficulty, ['easy', 'medium', 'hard'], 'medium'),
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
