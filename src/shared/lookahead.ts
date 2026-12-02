// Super Hard's look-ahead: before choosing, play out the rest of the hand several times for each of the
// best few moves, guessing the hidden cards differently each time, and pick the move that works out best.
// The guesses only use what this seat can see: its own cards, face-up cards, the Pile, cards removed by
// Swoops, and (with card memory) the cards other players were seen to collect.
import { applyAction, buildDeck, viewFor } from './engine.js';
import { candidates, chooseAction } from './ai.js';
import type { CardMemory } from './memory.js';
import type { Action, Card, GameState, PlayerView, Rank } from './types.js';

export const LOOK = {
  /** Play-outs per candidate move. */
  rollouts: 48,
  /** How many of the best-scoring candidates to compare. */
  top: 3,
  /** Candidates scoring this far below the best aren't worth checking. */
  window: 45,
  /** Stop early after this many milliseconds (0 = no limit); keeps phones and the server snappy. */
  budgetMs: 250,
  /** Weight of the other players' points against our own (1 = equal). */
  oppWeight: 1,
  /** Only overrule Super Hard's own first choice if another move averages at least this many points better. */
  margin: 3
};

/** Difficulties that use look-ahead ('lookahead' is the retired name of the same level). */
export const usesLookahead = (d: string) => d === 'superhard' || d === 'lookahead';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** A full game state consistent with what `view` shows, with hidden cards dealt at random. */
export function guessState(view: PlayerView, mem: CardMemory | undefined, rand: () => number): GameState {
  const seat = view.seat!;
  const pool = new Map<Rank, number>();
  for (const c of buildDeck()) pool.set(c.rank, (pool.get(c.rank) ?? 0) + 1);
  const take = (r: Rank) => { const n = pool.get(r) ?? 0; if (n > 0) { pool.set(r, n - 1); return true; } return false; };
  const me = view.players[seat];
  for (const c of me.hand ?? []) take(c.rank);
  for (const p of view.players) for (const t of p.table) if (t.faceUp) take(t.faceUp.rank);
  for (const c of view.pile) take(c.rank);
  for (const r of view.removedRanks) take(r);

  let n = 0;
  const card = (rank: Rank): Card => ({ id: `g${n++}`, rank, suit: rank === 'JK' ? 'X' : 'S' });
  // Cards other players were seen to collect go to them first.
  const known: Card[][] = view.players.map((p, i) => {
    if (i === seat || !mem) return [];
    const out: Card[] = [];
    for (const [r, k] of mem.known[i]) for (let j = 0; j < k && out.length < p.handCount; j++) if (take(r)) out.push(card(r));
    return out;
  });
  const rest: Rank[] = [];
  for (const [r, k] of pool) for (let j = 0; j < k; j++) rest.push(r);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  const draw = (): Card => card(rest.pop() ?? '5');

  const players = view.players.map((p, i) => ({
    hand: i === seat ? (p.hand ?? []).slice() : [...known[i], ...Array.from({ length: Math.max(0, p.handCount - known[i].length) }, draw)],
    table: p.table.map((t) => ({ faceUp: t.faceUp, mystery: t.hasMystery ? draw() : null }))
  }));
  const uncovered = view.players[seat].table.flatMap((t, slot) => (t.hasMystery && !t.faceUp && !t.mysteryAvailable && view.current === seat ? [slot] : []));
  return {
    gameId: view.gameId, settings: view.settings, handNumber: view.handNumber, dealer: view.dealer, current: view.current,
    phase: 'playing', turnPhase: view.turnPhase, addRank: view.addRank, pile: view.pile.slice(),
    removed: view.removedRanks.map(card), undealt: Array.from({ length: view.undealtCount }, draw), players,
    scores: view.scores.slice(), uncoveredThisTurn: uncovered, seq: 0, eventSeq: 0, log: [], lastEvents: [],
    handResult: null, history: [], gameResult: null, stats: view.stats.map((s) => ({ ...s }))
  };
}

function clone(st: GameState): GameState {
  return {
    ...st, pile: st.pile.slice(), removed: st.removed.slice(), undealt: st.undealt,
    players: st.players.map((p) => ({ hand: p.hand.slice(), table: p.table.map((t) => ({ ...t })) })),
    scores: st.scores.slice(), uncoveredThisTurn: st.uncoveredThisTurn.slice(), log: [], lastEvents: [], history: [],
    stats: st.stats.map((s) => ({ ...s }))
  };
}

/** Finish the hand with every seat playing Super Hard; returns how well it went for `seat`. */
function playOut(st: GameState, seat: number, rand: () => number): number {
  for (let steps = 0; st.phase === 'playing' && steps < 600; steps++) {
    applyAction(st, st.current, chooseAction(viewFor(st, st.current), 'superhard', rand));
    if (st.log.length > 80) st.log.splice(0, st.log.length - 40);
  }
  const r = st.handResult;
  if (!r) return 0;
  const opp = r.penalties.filter((_, i) => i !== seat);
  return (opp.reduce((a, b) => a + b, 0) / opp.length) * LOOK.oppWeight - r.penalties[seat];
}

/** Super Hard's move. Falls back to the plain heuristic choice when there's nothing to compare. */
export function lookaheadAction(view: PlayerView, mem: CardMemory | undefined, rand: () => number = Math.random): Action {
  const cands = candidates(view, 'superhard', mem).sort((a, b) => b.score - a.score);
  if (!cands.length) throw new Error('AI has no legal action');
  const pool = cands.filter((c) => c.score >= cands[0].score - LOOK.window).slice(0, LOOK.top);
  if (pool.length < 2) return cands[0].action;
  const seat = view.seat!;
  const total = pool.map(() => 0);
  let done = 0;
  const t0 = now();
  for (let r = 0; r < LOOK.rollouts; r++) {
    const base = guessState(view, mem, rand);
    pool.forEach((c, i) => {
      const st = clone(base);
      try { applyAction(st, seat, c.action); total[i] += playOut(st, seat, rand); } catch { total[i] -= 1000; }
    });
    done++;
    if (LOOK.budgetMs && now() - t0 > LOOK.budgetMs) break;
  }
  let best = 0;
  for (let i = 1; i < pool.length; i++) if (total[i] > total[best]) best = i;
  if (done && (total[best] - total[0]) / done < LOOK.margin) best = 0;
  return done ? pool[best].action : cands[0].action;
}
