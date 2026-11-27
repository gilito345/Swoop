import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as ioc, type Socket } from 'socket.io-client';
import { startServer } from '../../src/server/index';
import { MemoryStore } from '../../src/server/store';
import { chooseAction } from '../../src/shared/ai';
import type { Ack, ChatMessage, JoinResult, RoomView } from '../../src/shared/protocol';

type Srv = Awaited<ReturnType<typeof startServer>>;
let srv: Srv;
let url: string;
const store = new MemoryStore();
const sockets: Socket[] = [];

beforeAll(async () => {
  srv = await startServer({ port: 0, store, staticDir: null, aiDelayMs: 5, secondMs: 10, createBurst: 1000 });
  url = `http://localhost:${srv.port}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  await srv.close();
});

class Client {
  sock: Socket;
  state: RoomView | null = null;
  chat: ChatMessage[] = [];
  kicked: string | null = null;
  token = '';
  code = '';
  constructor() {
    this.sock = ioc(url, { transports: ['websocket'], forceNew: true });
    sockets.push(this.sock);
    this.sock.on('room:state', (v: RoomView) => { this.state = v; });
    this.sock.on('chat:message', (m: ChatMessage) => this.chat.push(m));
    this.sock.on('room:kicked', (p: { reason: string }) => { this.kicked = p.reason; });
  }
  emit<T = unknown>(ev: string, ...args: unknown[]): Promise<Ack<T>> {
    return new Promise((res) => this.sock.emit(ev, ...args, (r: Ack<T>) => res(r)));
  }
  async create(name: string) {
    const r = await this.emit<JoinResult>('room:create', { name, avatar: '🦊' });
    expect(r.ok).toBe(true);
    this.token = r.data!.token; this.code = r.data!.code;
    await this.waitFor((s) => s.code === this.code);
    return r.data!;
  }
  async join(code: string, name: string) {
    const r = await this.emit<JoinResult>('room:join', { code, name, avatar: '🐼' });
    if (r.ok) { this.token = r.data!.token; this.code = code; await this.waitFor((s) => s.code === code); }
    return r;
  }
  async waitFor(pred: (s: RoomView) => boolean, ms = 8000): Promise<RoomView> {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (this.state && pred(this.state)) return this.state;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timeout waiting for state: ' + JSON.stringify(this.state?.phase));
  }
  async act(action: unknown, actionId = Math.random().toString(36).slice(2)) {
    return this.emit('game:action', { actionId, seq: this.state!.game!.seq, action });
  }
}

async function readyAll(...cs: Client[]) {
  for (const c of cs) await c.emit('lobby:ready', { ready: true });
}

/** Humans play by asking the (view-only) AI what to do with their own view. */
async function playUntil(clients: Client[], done: () => boolean, maxMs = 20000) {
  const t0 = Date.now();
  while (!done()) {
    if (Date.now() - t0 > maxMs) throw new Error('playUntil timeout');
    for (const c of clients) {
      const s = c.state;
      const key = `${s?.phase}:${s?.game?.seq}:${s?.readyNext?.join()}`;
      if ((c as any).lastKey === key) continue;
      let r: Ack | null = null;
      if (s?.phase === 'playing' && s.game && s.game.phase === 'playing' && s.game.current === s.you.seat && !s.seats[s.you.seat].aiControlled) {
        r = await c.act(chooseAction(s.game, 'medium'));
      }
      if (s?.phase === 'handOver' && !s.readyNext[s.you.seat]) r = await c.emit('game:readyNext');
      if (r?.ok) (c as any).lastKey = key;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('rooms and lobby', () => {
  it('host creates a room with a six-character code; others join by code; AI fills seats', async () => {
    const host = new Client();
    const { code } = await host.create('Host');
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    const g = new Client();
    const r = await g.join(code, 'Guest');
    expect(r.ok).toBe(true);
    const s = await host.waitFor((v) => v.seats[1].kind === 'human');
    expect(s.seats[0].isHost).toBe(true);
    expect(s.seats[1].name).toBe('Guest');
    expect((await host.emit('lobby:addAI', { seat: 2 })).ok).toBe(true);
    expect((await g.emit('lobby:addAI', { seat: 3 })).ok).toBe(false); // not host
    // start blocked until guest ready
    const blocked = await host.emit('lobby:start');
    expect(blocked.ok).toBe(false);
    await readyAll(g);
    expect((await host.emit('lobby:start')).ok).toBe(true);
    const v = await g.waitFor((x) => x.phase === 'playing');
    expect(v.seats.filter((x) => x.kind === 'ai')).toHaveLength(2);
    // room locked
    const late = await new Client().join(code, 'Late');
    expect(late.ok).toBe(false);
    expect(late.code).toBe('locked');
  });

  it('rejects bad codes and unknown rooms; host can kick and change rules', async () => {
    const c = new Client();
    expect((await c.join('abc', 'X')).code).toBe('bad_code');
    expect((await c.join('ZZZZZZ', 'X')).code).toBe('no_room');
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client();
    await g.join(code, 'G');
    await readyAll(g);
    expect((await host.emit('lobby:settings', { settings: { endScore: 100, maxFourMatching: false } })).ok).toBe(true);
    const s = await g.waitFor((v) => v.settings.endScore === 100);
    expect(s.settings.maxFourMatching).toBe(false);
    expect(s.seats[1].ready).toBe(false); // must re-review rules
    const pid = s.you.playerId;
    expect((await host.emit('lobby:kick', { playerId: pid })).ok).toBe(true);
    await host.waitFor((v) => v.seats[1].kind === 'empty');
    expect(g.kicked).toBeTruthy();
  });

  it('multiple rooms run independently', async () => {
    const a = new Client(); const b = new Client();
    const ra = await a.create('A'); const rb = await b.create('B');
    expect(ra.code).not.toBe(rb.code);
    await a.emit('lobby:start'); await b.emit('lobby:start');
    const va = await a.waitFor((v) => v.phase === 'playing');
    const vb = await b.waitFor((v) => v.phase === 'playing');
    expect(va.code).not.toBe(vb.code);
    expect(srv.rooms.rooms.get(ra.code)!.game).not.toBe(srv.rooms.rooms.get(rb.code)!.game);
  });
});

describe('fair play and synchronisation', () => {
  it('players only see their own hand; mystery values and undealt cards never sent', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:start');
    const hv = await host.waitFor((v) => v.phase === 'playing');
    const gv = await g.waitFor((v) => v.phase === 'playing');
    const game = srv.rooms.rooms.get(code)!.game!;
    expect(hv.game!.players[0].hand).toHaveLength(11);
    expect(hv.game!.players[1].hand).toBeUndefined();
    expect(gv.game!.players[0].hand).toBeUndefined();
    for (const v of [hv, gv]) {
      const json = JSON.stringify(v);
      for (const p of game.players) for (const t of p.table) expect(json).not.toContain(t.mystery!.id);
      for (const c of game.undealt) expect(json).not.toContain(c.id);
    }
    const guestHandIds = game.players[1].hand.map((c) => c.id);
    for (const id of guestHandIds) expect(JSON.stringify(hv)).not.toContain(id);
  });

  it('rejects out-of-turn, duplicate, stale and foreign-card actions', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:start');
    await host.waitFor((v) => v.phase === 'playing');
    const room = srv.rooms.rooms.get(code)!;
    // Force a known turn for the test: make it the host's turn.
    room.game!.current = 0; room.game!.seq += 1;
    srv.rooms.broadcast(room);
    const hv = await host.waitFor((v) => v.game!.current === 0 && v.game!.seq === room.game!.seq);
    await g.waitFor((v) => v.game!.seq === room.game!.seq);
    const notMine = await g.act({ type: 'play', cardIds: [g.state!.game!.players[1].hand![0].id] });
    expect(notMine.code).toBe('not_your_turn');
    const foreign = await host.act({ type: 'play', cardIds: [room.game!.players[1].hand[0].id] });
    expect(foreign.code).toBe('not_your_card');
    const pick = hv.game!.players[0].hand!.find((c) => c.rank !== '10' && c.rank !== 'JK')!;
    const id = 'dup-1';
    const first = await host.act({ type: 'play', cardIds: [pick.id] }, id);
    expect(first.ok).toBe(true);
    const again = await host.emit('game:action', { actionId: id, seq: room.game!.seq, action: { type: 'play', cardIds: [pick.id] } });
    expect(again.code).toBe('duplicate');
    const stale = await host.emit('game:action', { actionId: 'x2', seq: 0, action: { type: 'pass' } });
    expect(stale.code).toBe('stale');
    const garbage = await host.emit('game:action', { actionId: 'x3', seq: room.game!.seq, action: { type: 'hack', cardIds: 'all' } });
    expect(garbage.ok).toBe(false);
  });

  it('simultaneous actions: only one succeeds', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:start');
    await host.waitFor((v) => v.phase === 'playing');
    const room = srv.rooms.rooms.get(code)!;
    room.game!.current = 0; room.game!.pile = []; room.game!.seq += 1;
    srv.rooms.broadcast(room);
    const v = await host.waitFor((x) => x.game!.seq === room.game!.seq);
    const cards = v.game!.players[0].hand!.filter((c) => c.rank !== '10' && c.rank !== 'JK');
    const results = await Promise.all(cards.slice(0, 3).map((c, i) => host.emit('game:action', { actionId: 'sim' + i, seq: v.game!.seq, action: { type: 'play', cardIds: [c.id] } })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('four humans on separate connections stay in sync through a full hand', async () => {
    const host = new Client();
    const { code } = await host.create('P1');
    const others = [new Client(), new Client(), new Client()];
    for (const [i, c] of others.entries()) expect((await c.join(code, `P${i + 2}`)).ok).toBe(true);
    await readyAll(...others);
    expect((await host.emit('lobby:start')).ok).toBe(true);
    const all = [host, ...others];
    await Promise.all(all.map((c) => c.waitFor((v) => v.phase === 'playing')));
    expect(all.map((c) => c.state!.you.seat).sort()).toEqual([0, 1, 2, 3]);
    await playUntil(all, () => host.state!.phase === 'handOver' || host.state!.phase === 'gameOver');
    await new Promise((r) => setTimeout(r, 50));
    const seqs = all.map((c) => c.state!.game!.seq);
    expect(new Set(seqs).size).toBe(1);
    const piles = all.map((c) => JSON.stringify(c.state!.game!.pile));
    expect(new Set(piles).size).toBe(1);
    expect(host.state!.game!.handResult).not.toBeNull();
    const scores = all.map((c) => JSON.stringify(c.state!.game!.scores));
    expect(new Set(scores).size).toBe(1);
  });

  it('mixed human + AI game plays to completion and supports a rematch in the same room', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:settings', { settings: { endScore: 100 } });
    await g.emit('lobby:ready', { ready: true });
    await host.emit('lobby:start');
    await host.waitFor((v) => v.phase === 'playing');
    await playUntil([host, g], () => host.state!.phase === 'gameOver', 60000);
    const v = host.state!;
    expect(v.game!.gameResult).not.toBeNull();
    expect(Math.max(...v.game!.scores)).toBeGreaterThanOrEqual(100);
    await new Promise((r) => setTimeout(r, 2600)); // let the per-socket rate limit refill after bot-speed play
    const v1 = await g.emit('game:rematchVote', { vote: true });
    const v2 = await host.emit('game:rematchVote', { vote: true });
    expect([v1, v2]).toEqual([{ ok: true }, { ok: true }]);
    const re = await host.waitFor((x) => x.phase === 'playing' && x.game!.handNumber === 1 && x.game!.scores.every((s) => s === 0));
    expect(re.code).toBe(code);
  }, 70000);
});

describe('disconnections and recovery', () => {
  it('browser refresh: reconnect with session token restores seat and cards', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:start');
    const before = await g.waitFor((v) => v.phase === 'playing');
    const hand = before.game!.players[1].hand!.map((c) => c.id).sort();
    const token = g.token;
    g.sock.close();
    const hv = await host.waitFor((v) => !v.seats[1].connected);
    expect(hv.seats[1].connected).toBe(false);
    const g2 = new Client();
    const r = await g2.emit<JoinResult>('room:resume', { code, token });
    expect(r.ok).toBe(true);
    const after = await g2.waitFor((v) => v.code === code && v.phase !== 'lobby');
    expect(after.you.seat).toBe(1);
    const room = srv.rooms.rooms.get(code)!;
    const nowHand = room.game!.players[1].hand.map((c) => c.id).sort();
    expect(after.game!.players[1].hand!.map((c) => c.id).sort()).toEqual(nowHand);
    void hand;
    expect((await new Client().emit('room:resume', { code, token: 'forged-token' })).ok).toBe(false);
    await host.waitFor((v) => v.seats[1].connected);
  });

  it('player disconnecting during their turn: AI covers after the grace period; host can replace; player reclaims', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:settings', { settings: { graceSeconds: 30 } }); // 30 * 10ms in tests
    await g.emit('lobby:ready', { ready: true });
    await host.emit('lobby:start');
    await host.waitFor((v) => v.phase === 'playing');
    const room = srv.rooms.rooms.get(code)!;
    const token = g.token;
    g.sock.close();
    await host.waitFor((v) => !v.seats[1].connected);
    // Host keeps playing; the game must keep moving past the guest's turns.
    const startSeq = room.game!.seq;
    await playUntil([host], () => room.game!.seq > startSeq + 8 || room.phase !== 'playing');
    expect(room.game!.seq).toBeGreaterThan(startSeq);
    expect((await host.emit('game:replaceWithAI', { seat: 1 })).ok).toBe(true);
    expect(room.seats[1].replacedByAI).toBe(true);
    const g2 = new Client();
    expect((await g2.emit('room:resume', { code, token })).ok).toBe(true);
    await playUntil([host, g2], () => !room.seats[1].replacedByAI || room.phase !== 'playing');
    expect(room.seats[1].replacedByAI).toBe(false);
  });

  it('host leaving transfers hosting privileges', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await host.emit('room:leave');
    const v = await g.waitFor((x) => x.you.isHost);
    expect(v.you.isHost).toBe(true);
    expect(srv.rooms.rooms.get(code)!.hostId).toBe(v.you.playerId);
  });

  it('turn timer auto-plays for an inactive player', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:settings', { settings: { turnTimer: 30 } }); // 300ms in tests
    await host.emit('lobby:start');
    const room = srv.rooms.rooms.get(code)!;
    await host.waitFor((v) => v.phase === 'playing' && v.game!.current === 0, 15000);
    const seq = room.game!.seq;
    expect(host.state!.turnDeadline).not.toBeNull();
    await host.waitFor((v) => v.game!.seq > seq, 3000);
    expect(host.chat.some((m) => m.text.includes('ran out of time'))).toBe(true);
  });

  it('game progress persists across a server restart', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:start');
    await host.waitFor((v) => v.phase === 'playing');
    await new Promise((r) => setTimeout(r, 300)); // allow debounced save
    const saved = (await store.loadAll()).find((r) => r.code === code);
    expect(saved).toBeTruthy();
    const srv2 = await startServer({ port: 0, store, staticDir: null, aiDelayMs: 5, secondMs: 10, createBurst: 1000 });
    try {
      const c = ioc(`http://localhost:${srv2.port}`, { transports: ['websocket'], forceNew: true });
      sockets.push(c);
      const r: Ack<JoinResult> = await new Promise((res) => c.emit('room:resume', { code, token: host.token }, res));
      expect(r.ok).toBe(true);
      expect(srv2.rooms.rooms.get(code)!.game!.handNumber).toBe(1);
    } finally { await srv2.close(); }
  });
});

describe('chat and social', () => {
  it('quick messages, reactions, moderation, mute and rate limits', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    expect((await g.emit('chat:send', { kind: 'quick', text: 'Nice Swoop!' })).ok).toBe(true);
    expect((await g.emit('chat:send', { kind: 'quick', text: 'custom spoof' })).ok).toBe(false);
    expect((await g.emit('chat:send', { kind: 'reaction', text: '🔥' })).ok).toBe(true);
    expect((await g.emit('chat:send', { kind: 'text', text: '<script>shit</script>' })).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    const last = host.chat.filter((m) => m.kind === 'text').pop()!;
    expect(last.text).not.toContain('shit');
    const pid = g.state!.you.playerId;
    await host.emit('chat:mute', { playerId: pid, muted: true });
    expect((await g.emit('chat:send', { kind: 'text', text: 'hello' })).code).toBe('muted');
    await host.emit('chat:mute', { playerId: pid, muted: false });
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await g.emit('chat:send', { kind: 'text', text: 'spam' + i }));
    expect(results.some((r) => r.code === 'rate_limited')).toBe(true);
  });
});
