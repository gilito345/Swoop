// Multiplayer tests for the serverless game server (src/shared/service.ts + roomcore.ts), run against an
// in-memory repo with a controllable clock. Each Client behaves like one phone: it sends requests, keeps
// the latest private view it was given, and "syncs" the way a phone does after a realtime signal.
import { beforeAll, describe, expect, it } from 'vitest';
import { chooseAction } from '../../src/shared/ai';
import type { Ack, ChatMessage, JoinResult, RoomView } from '../../src/shared/protocol';
import { handleRequest, type Deps, type Reply } from '../../src/shared/service';
import { MemoryRepo } from './memoryRepo';

let clock = 1_700_000_000_000;
const repo = new MemoryRepo();
const deps: Deps = { repo, now: () => clock, timing: { aiDelayMs: 1100, staleMs: 25_000, secondMs: 1000 } };
const advance = (ms: number) => { clock += ms; };

beforeAll(() => { repo.rooms.clear(); });

class Client {
  state: RoomView | null = null;
  chat: ChatMessage[] = [];
  kicked: string | null = null;
  token = '';
  code = '';
  lastKey = '';
  /** Opted out of move recording (the Settings toggle). */
  noLog = false;

  async call<T = unknown>(op: string, payload?: unknown): Promise<Reply<T>> {
    const r = await handleRequest({ op, code: this.code, token: this.token, payload, v: this.state?.version }, deps) as Reply<T>;
    if (r.view && (!this.state || (r.view.version ?? 0) >= (this.state.version ?? 0))) this.state = r.view;
    if (r.chat) this.chat = r.chat;
    if (r.code === 'kicked') this.kicked = r.error ?? 'kicked';
    return r;
  }
  async emit<T = unknown>(op: string, payload?: unknown): Promise<Ack<T>> {
    const { view: _v, chat: _c, same: _s, ...ack } = await this.call<T>(op, payload);
    return ack;
  }
  sync() { return this.call('room:sync'); }
  async create(name: string) {
    const r = await this.call<JoinResult>('room:create', { name, avatar: '🦊' });
    expect(r.ok).toBe(true);
    this.token = r.data!.token; this.code = r.data!.code;
    return r.data!;
  }
  async join(code: string, name: string) {
    const r = await this.call<JoinResult>('room:join', { code, name, avatar: '🐼' });
    if (r.ok) { this.token = r.data!.token; this.code = code; }
    const { view: _v, chat: _c, ...ack } = r;
    return ack;
  }
  act(action: unknown, actionId = Math.random().toString(36).slice(2)) {
    return this.emit('game:action', { actionId, seq: this.state!.game!.seq, action, ...(this.noLog ? { log: false } : {}) });
  }
}

async function syncAll(cs: Client[]) { for (const c of cs) await c.sync(); }
async function readyAll(...cs: Client[]) { for (const c of cs) await c.emit('lobby:ready', { ready: true }); }

/**
 * Drive a game: connected clients sync (like a heartbeat), humans play by asking the view-only AI what
 * to do with their own view, and when nobody can act the clock jumps to the next due time and the
 * first client asks the server to tick (as the designated phone does).
 */
async function playUntil(clients: Client[], done: () => boolean, maxSteps = 6000) {
  for (let step = 0; !done(); step++) {
    if (step > maxSteps) throw new Error('playUntil: too many steps');
    await syncAll(clients);
    if (done()) break;
    let acted = false;
    for (const c of clients) {
      const s = c.state!;
      const key = `${s.phase}:${s.game?.seq}:${s.readyNext.join()}`;
      if (c.lastKey === key) continue;
      let r: Ack | null = null;
      if (s.phase === 'playing' && s.game?.phase === 'playing' && s.game.current === s.you.seat && !s.seats[s.you.seat].aiControlled) {
        r = await c.act(chooseAction(s.game, 'medium'));
      }
      if (s.phase === 'handOver' && !s.readyNext[s.you.seat]) r = await c.emit('game:readyNext');
      if (r?.ok) { c.lastKey = key; acted = true; }
    }
    if (acted || done()) continue;
    const due = clients[0].state?.dueAt;
    advance(due ? Math.max(1, due - clock) : 1000);
    await clients[0].call('room:tick');
  }
}

/** Every hidden card id in the stored room that the given seat must not be able to see. */
function hiddenIds(code: string, seat: number): string[] {
  const g = repo.get(code)!.game!;
  const ids: string[] = [];
  g.players.forEach((p, i) => {
    if (i !== seat) ids.push(...p.hand.map((c) => c.id));
    for (const t of p.table) if (t.mystery) ids.push(t.mystery.id);
  });
  ids.push(...g.undealt.map((c) => c.id));
  return ids;
}

describe('rooms and lobby', () => {
  it('host creates a room with a six-character code; others join by code; AI fills seats', async () => {
    const host = new Client();
    const { code } = await host.create('Host');
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    const g = new Client();
    expect((await g.join(code, 'Guest')).ok).toBe(true);
    await host.sync();
    expect(host.state!.seats[0].isHost).toBe(true);
    expect(host.state!.seats[1].name).toBe('Guest');
    expect((await host.emit('lobby:addAI', { seat: 2 })).ok).toBe(true);
    expect((await g.emit('lobby:addAI', { seat: 3 })).ok).toBe(false); // not host
    expect((await host.emit('lobby:start')).ok).toBe(false); // guest not ready
    await readyAll(g);
    expect((await host.emit('lobby:start')).ok).toBe(true);
    await g.sync();
    expect(g.state!.phase).toBe('playing');
    expect(g.state!.seats.filter((x) => x.kind === 'ai')).toHaveLength(2);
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
    await g.sync();
    expect(g.state!.settings.endScore).toBe(100);
    expect(g.state!.settings.maxFourMatching).toBe(false);
    expect((await host.emit('lobby:settings', { settings: { aiDifficulty: 'superhard' } })).ok).toBe(true);
    await g.sync();
    expect(g.state!.settings.aiDifficulty).toBe('superhard');
    await host.emit('lobby:settings', { settings: { aiDifficulty: 'impossible' } });
    await g.sync();
    expect(g.state!.settings.aiDifficulty).toBe('medium'); // unknown values fall back
    expect(g.state!.seats[1].ready).toBe(false); // must re-review rules
    expect((await host.emit('lobby:kick', { playerId: g.state!.you.playerId })).ok).toBe(true);
    expect(host.state!.seats[1].kind).toBe('empty');
    const r = await g.sync();
    expect(r.code).toBe('kicked');
    expect(g.kicked).toBeTruthy();
  });

  it('multiple rooms run independently', async () => {
    const a = new Client(); const b = new Client();
    const ra = await a.create('A'); const rb = await b.create('B');
    expect(ra.code).not.toBe(rb.code);
    await a.emit('lobby:start'); await b.emit('lobby:start');
    expect(a.state!.phase).toBe('playing');
    expect(b.state!.phase).toBe('playing');
    expect(repo.get(ra.code)!.game!.gameId).not.toBe(repo.get(rb.code)!.game!.gameId);
  });

  it('every change bumps the version and signals the room; an up-to-date sync is cheap', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const v1 = host.state!.version!;
    const before = repo.broadcasts.length;
    await new Client().join(code, 'G');
    expect(repo.broadcasts.slice(before).some((b) => b.code === code && b.version === v1 + 1)).toBe(true);
    await host.sync();
    expect(host.state!.version).toBe(v1 + 1);
    const again = await host.sync();
    expect(again.same).toBe(true);
    expect(again.view).toBeUndefined();
  });
});

describe('fair play and synchronisation', () => {
  it('players only see their own hand; mystery values and undealt cards never sent', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:start');
    await syncAll([host, g]);
    const hv = host.state!; const gv = g.state!;
    expect(hv.game!.players[0].hand).toHaveLength(11);
    expect(hv.game!.players[1].hand).toBeUndefined();
    expect(gv.game!.players[0].hand).toBeUndefined();
    for (const [v, seat] of [[hv, 0], [gv, 1]] as const) {
      const json = JSON.stringify(v);
      for (const id of hiddenIds(code, seat)) expect(json).not.toContain(id);
    }
    // And nobody can read room storage through the reply (no tokens or hashes leak).
    const stored = repo.get(code)!;
    for (const p of Object.values(stored.players)) expect(JSON.stringify(hv)).not.toContain(p.tokenHash);
  });

  it('rejects out-of-turn, duplicate, stale and foreign-card actions', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:start');
    repo.mutate(code, (d) => { d.game!.current = 0; d.game!.seq += 1; d.actAt = clock; });
    await syncAll([host, g]);
    const seq = repo.get(code)!.game!.seq;
    expect(host.state!.game!.seq).toBe(seq);
    const notMine = await g.act({ type: 'play', cardIds: [g.state!.game!.players[1].hand![0].id] });
    expect(notMine.code).toBe('not_your_turn');
    const foreign = await host.act({ type: 'play', cardIds: [repo.get(code)!.game!.players[1].hand[0].id] });
    expect(foreign.code).toBe('not_your_card');
    const pick = host.state!.game!.players[0].hand!.find((c) => c.rank !== '10' && c.rank !== 'JK')!;
    const first = await host.emit('game:action', { actionId: 'dup-1', seq, action: { type: 'play', cardIds: [pick.id] } });
    expect(first.ok).toBe(true);
    const again = await host.emit('game:action', { actionId: 'dup-1', seq: repo.get(code)!.game!.seq, action: { type: 'play', cardIds: [pick.id] } });
    expect(again.code).toBe('duplicate');
    const stale = await host.emit('game:action', { actionId: 'x2', seq: 0, action: { type: 'pass' } });
    expect(stale.code).toBe('stale');
    const garbage = await host.emit('game:action', { actionId: 'x3', seq: repo.get(code)!.game!.seq, action: { type: 'hack', cardIds: 'all' } });
    expect(garbage.ok).toBe(false);
  });

  it('simultaneous actions: only one succeeds', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:start');
    repo.mutate(code, (d) => { d.game!.current = 0; d.game!.pile = []; d.game!.seq += 1; d.actAt = clock; });
    await host.sync();
    const v = host.state!;
    const cards = v.game!.players[0].hand!.filter((c) => c.rank !== '10' && c.rank !== 'JK');
    const results = await Promise.all(cards.slice(0, 3).map((c, i) => host.emit('game:action', { actionId: 'sim' + i, seq: v.game!.seq, action: { type: 'play', cardIds: [c.id] } })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('AI turns wait for the pacing delay and only happen when a phone asks the server to tick', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:start');
    repo.mutate(code, (d) => { d.game!.current = 1; d.game!.seq += 1; d.actAt = clock; });
    await host.sync();
    const seq = host.state!.game!.seq;
    expect(host.state!.dueAt).toBe(clock + 1100);
    advance(500);
    await host.call('room:tick');
    expect(host.state!.game!.seq).toBe(seq); // too early
    advance(700);
    await host.call('room:tick');
    expect(host.state!.game!.seq).toBeGreaterThan(seq);
  });

  it('four humans on separate phones stay in sync through a full hand', async () => {
    const host = new Client();
    const { code } = await host.create('P1');
    const others = [new Client(), new Client(), new Client()];
    for (const [i, c] of others.entries()) expect((await c.join(code, `P${i + 2}`)).ok).toBe(true);
    await readyAll(...others);
    expect((await host.emit('lobby:start')).ok).toBe(true);
    const all = [host, ...others];
    await syncAll(all);
    expect(all.map((c) => c.state!.you.seat).sort()).toEqual([0, 1, 2, 3]);
    await playUntil(all, () => host.state!.phase === 'handOver' || host.state!.phase === 'gameOver');
    await syncAll(all);
    expect(new Set(all.map((c) => c.state!.game!.seq)).size).toBe(1);
    expect(new Set(all.map((c) => JSON.stringify(c.state!.game!.pile))).size).toBe(1);
    expect(host.state!.game!.handResult).not.toBeNull();
    expect(new Set(all.map((c) => JSON.stringify(c.state!.game!.scores))).size).toBe(1);
  });

  it('records human moves (compared with Super Hard) and hand results, except for players who opted out', async () => {
    repo.moves.length = 0; repo.hands.length = 0;
    const host = new Client();
    const { code } = await host.create('Gilito');
    const g = new Client(); await g.join(code, 'Primo');
    const quiet = new Client(); await quiet.join(code, 'Quiet');
    quiet.noLog = true;
    await readyAll(g, quiet);
    await host.emit('lobby:start');
    await playUntil([host, g, quiet], () => host.state!.phase === 'handOver' || host.state!.phase === 'gameOver');
    const names = new Set(repo.moves.map((m) => m.name));
    expect(names.has('Gilito') || names.has('Primo')).toBe(true);
    expect(names.has('Quiet')).toBe(false);
    expect(repo.moves.every((m) => m.room === code && m.source === 'online' && m.hand === 1)).toBe(true);
    // Disagreements keep the position for replaying; agreements don't.
    for (const m of repo.moves) {
      expect(m.agreed ? m.data === undefined && m.gap === 0 : !!m.data && m.human !== m.ai).toBe(true);
      if (m.data) expect(m.data.view.players[m.seat].hand).toBeDefined();
    }
    // One hand row per opted-in human; nobody else's hidden cards stored.
    expect(repo.hands.map((h) => h.name).sort()).toEqual(['Gilito', 'Primo']);
    expect(repo.hands.every((h) => !!h.difficulty) && repo.moves.every((m) => !!m.difficulty)).toBe(true);
    expect(repo.hands.filter((h) => h.place != null).every((h) => Number.isFinite(h.margin))).toBe(true);
    expect(repo.hands.filter((h) => h.won).length).toBeLessThanOrEqual(1);
    const otherHands = repo.moves.filter((m) => m.data).flatMap((m) => m.data!.view.players.filter((_, i) => i !== m.seat).map((p) => p.hand));
    expect(otherHands.every((h) => h === undefined)).toBe(true);
  });

  it('accepts batches of solo-game records and drops malformed ones', async () => {
    repo.moves.length = 0; repo.hands.length = 0;
    const r = await handleRequest({ op: 'log:upload', payload: {
      moves: [{ game: 'g1', hand: 1, seat: 0, player: 'dev', name: 'Gilito', human: 'play 7x2', ai: 'play 7x2', agreed: true, gap: 0 }, 'junk', null],
      hands: [{ game: 'g1', hand: 1, seat: 0, player: 'dev', name: 'Gilito', won: true, points: 0, total: 0 }]
    } }, deps);
    expect(r.ok).toBe(true);
    expect(repo.moves).toHaveLength(1);
    expect(repo.moves[0].source).toBe('solo');
    expect(repo.hands).toHaveLength(1);
    // Explanations of surprising moves
    const n = await handleRequest({ op: 'log:note', payload: { game: 'g1', hand: 2, seat: 0, player: 'dev', name: 'Gilito', difficulty: 'superhard', human: 'collect Kx1', ai: 'play Qx1', gap: 40, note: '  I wanted the Kings  ' } }, deps);
    expect(n.ok).toBe(true);
    expect((repo as any).notes).toHaveLength(1);
    expect((repo as any).notes[0].note).toBe('I wanted the Kings');
    await handleRequest({ op: 'log:note', payload: { game: 'g1', note: '   ' } }, deps);
    expect((repo as any).notes).toHaveLength(1);
  });

  it('mixed human + AI game plays to completion and supports a rematch in the same room', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await host.emit('lobby:settings', { settings: { endScore: 100 } });
    await readyAll(g);
    await host.emit('lobby:start');
    await playUntil([host, g], () => host.state!.phase === 'gameOver');
    const v = host.state!;
    expect(v.game!.gameResult).not.toBeNull();
    expect(Math.max(...v.game!.scores)).toBeGreaterThanOrEqual(100);
    const v1 = await g.emit('game:rematchVote', { vote: true });
    const v2 = await host.emit('game:rematchVote', { vote: true });
    expect([v1, v2]).toEqual([{ ok: true }, { ok: true }]);
    await host.sync();
    const re = host.state!;
    expect(re.phase).toBe('playing');
    expect(re.game!.handNumber).toBe(1);
    expect(re.game!.scores.every((s) => s === 0)).toBe(true);
    expect(re.code).toBe(code);
  });
});

describe('disconnections and recovery', () => {
  it('browser refresh: a new page with the saved token gets the same seat and cards', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await readyAll(g);
    await host.emit('lobby:start');
    await g.sync();
    const token = g.token;
    // The guest's phone goes quiet long enough to count as disconnected.
    advance(26_000);
    await host.sync();
    expect(host.state!.seats[1].connected).toBe(false);
    const g2 = new Client(); g2.code = code; g2.token = token;
    const r = await g2.call<JoinResult>('room:resume');
    expect(r.ok).toBe(true);
    expect(g2.state!.you.seat).toBe(1);
    const nowHand = repo.get(code)!.game!.players[1].hand.map((c) => c.id).sort();
    expect(g2.state!.game!.players[1].hand!.map((c) => c.id).sort()).toEqual(nowHand);
    const forged = new Client(); forged.code = code; forged.token = 'forged-token';
    expect((await forged.emit('room:resume')).ok).toBe(false);
    await host.sync();
    expect(host.state!.seats[1].connected).toBe(true);
    expect(host.chat.some((m) => m.text === 'G reconnected.')).toBe(true);
  });

  it('player disconnecting: AI covers after the grace period; host can replace; player reclaims', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await host.emit('lobby:settings', { settings: { graceSeconds: 30 } });
    await readyAll(g);
    await host.emit('lobby:start');
    const token = g.token;
    // Guest's phone goes away (no more requests). The host keeps playing; the clock moves on.
    const startSeq = repo.get(code)!.game!.seq;
    await playUntil([host], () => repo.get(code)!.game!.seq > startSeq + 12 || repo.get(code)!.phase !== 'playing');
    expect(host.state!.seats[1].connected).toBe(false);
    expect(repo.get(code)!.game!.seq).toBeGreaterThan(startSeq);
    expect((await host.emit('game:replaceWithAI', { seat: 1 })).ok).toBe(true);
    expect(repo.get(code)!.seats[1].replacedByAI).toBe(true);
    const g2 = new Client(); g2.code = code; g2.token = token;
    expect((await g2.emit('room:resume')).ok).toBe(true);
    await playUntil([host, g2], () => !repo.get(code)!.seats[1].replacedByAI || repo.get(code)!.phase !== 'playing');
    expect(repo.get(code)!.seats[1].replacedByAI).toBe(false);
  });

  it('host leaving transfers hosting privileges; last player leaving deletes the room', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await host.emit('room:leave');
    await g.sync();
    expect(g.state!.you.isHost).toBe(true);
    expect(repo.get(code)!.hostId).toBe(g.state!.you.playerId);
    await g.emit('room:leave');
    expect(repo.get(code)).toBeUndefined();
  });

  it('host gone past the grace period hands hosting to a connected player', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    const g = new Client(); await g.join(code, 'G');
    await host.emit('lobby:settings', { settings: { graceSeconds: 30 } });
    for (let t = 0; t < 8; t++) { advance(10_000); await g.sync(); } // host silent for 80s
    expect(g.state!.you.isHost).toBe(true);
    void code;
  });

  it('turn timer auto-plays for an inactive player', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:settings', { settings: { turnTimer: 30 } });
    await host.emit('lobby:start');
    repo.mutate(code, (d) => { d.game!.current = 0; d.game!.seq += 1; d.actAt = clock; });
    await host.sync();
    const seq = host.state!.game!.seq;
    expect(host.state!.turnDeadline).toBe(clock + 30_000);
    expect(host.state!.dueAt).toBe(clock + 30_000);
    advance(29_000);
    await host.call('room:tick');
    expect(host.state!.game!.seq).toBe(seq);
    advance(1_500);
    await host.call('room:tick');
    expect(host.state!.game!.seq).toBeGreaterThan(seq);
    expect(host.chat.some((m) => m.text.includes('ran out of time'))).toBe(true);
  });

  it('nobody connected freezes the table until someone comes back', async () => {
    const host = new Client();
    const { code } = await host.create('H');
    await host.emit('lobby:start');
    repo.mutate(code, (d) => { d.game!.current = 2; d.game!.seq += 1; d.actAt = clock; });
    advance(10 * 60_000); // everyone away for ten minutes
    const seq = repo.get(code)!.game!.seq;
    await host.call('room:tick'); // coming back counts as reconnecting first, then play resumes
    expect(host.state!.seats[0].connected).toBe(true);
    expect(repo.get(code)!.game!.seq).toBeGreaterThanOrEqual(seq);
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
    await host.sync();
    const last = host.chat.filter((m) => m.kind === 'text').pop()!;
    expect(last.text).not.toContain('shit');
    const pid = g.state!.you.playerId;
    await host.emit('chat:mute', { playerId: pid, muted: true });
    expect((await g.emit('chat:send', { kind: 'text', text: 'hello' })).code).toBe('muted');
    await host.emit('chat:mute', { playerId: pid, muted: false });
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await g.emit('chat:send', { kind: 'text', text: 'spam' + i }));
    expect(results.some((r) => r.code === 'rate_limited')).toBe(true);
    void code;
  });
});
