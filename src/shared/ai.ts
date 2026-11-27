// Strategic AI. Works ONLY from a PlayerView, so it never sees hidden cards, mystery values or undealt cards.
import { cardPoints, isSwoopCard, rankOrder, RANKS, topRun } from './engine.js';
import type { Action, Card, Difficulty, PlayerView, Rank } from './types.js';

interface Candidate {
  action: Action;
  score: number;
  label: string;
}

const ALL_RANKS: Rank[] = [...RANKS, 'JK'];
export const TUNE = { track: true, risk: true, collectBonus: true, noise: true };

/** Counts of cards this seat cannot see (other hands, mystery cards, undealt), inferred from public info. */
export function unseenCounts(view: PlayerView): Record<Rank, number> {
  const counts = {} as Record<Rank, number>;
  for (const r of ALL_RANKS) counts[r] = r === 'JK' ? 4 : 8;
  const seen: Rank[] = [...view.pile.map((c) => c.rank), ...view.removedRanks];
  for (const p of view.players) for (const t of p.table) if (t.faceUp) seen.push(t.faceUp.rank);
  const me = view.seat != null ? view.players[view.seat] : undefined;
  if (me?.hand) seen.push(...me.hand.map((c) => c.rank));
  for (const r of seen) counts[r] = Math.max(0, counts[r] - 1);
  return counts;
}

function uniformCounts(): Record<Rank, number> {
  const counts = {} as Record<Rank, number>;
  for (const r of ALL_RANKS) counts[r] = r === 'JK' ? 4 : 8;
  return counts;
}

function pickCards(available: { card: Card; faceUp: boolean }[], rank: Rank, k: number): Card[] {
  // Prefer face-up table cards first: they uncover Mystery Cards and are otherwise stuck on the table.
  return available
    .filter((a) => a.card.rank === rank)
    .sort((a, b) => Number(b.faceUp) - Number(a.faceUp))
    .slice(0, k)
    .map((a) => a.card);
}

export function chooseAction(view: PlayerView, difficulty: Difficulty, rand: () => number = Math.random): Action {
  const cands = candidates(view, difficulty);
  if (!cands.length) throw new Error('AI has no legal action');
  let noise = difficulty === 'easy' ? 14 : difficulty === 'medium' || !TUNE.noise ? 3 : 0.5;
  // Break endless collect cycles in the endgame: the more collecting this hand, the more varied the play.
  const sinceDeal = view.log.slice(view.log.map((e) => e.type).lastIndexOf('deal') + 1);
  const collects = sinceDeal.filter((e) => e.type === 'collect').length;
  if (collects > 10) noise += (collects - 10) * 3;
  let best = cands[0];
  let bestScore = -Infinity;
  for (const c of cands) {
    const s = c.score + (rand() - 0.5) * 2 * noise;
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return best.action;
}

export function candidates(view: PlayerView, difficulty: Difficulty): Candidate[] {
  const seat = view.seat!;
  const me = view.players[seat];
  const hand = me.hand ?? [];
  const available = [
    ...hand.map((card) => ({ card, faceUp: false })),
    ...me.table.filter((t) => t.faceUp).map((t) => ({ card: t.faceUp!, faceUp: true }))
  ];
  const pile = view.pile;
  const top = pile[pile.length - 1];
  const run = topRun(pile);
  const pilePts = pile.reduce((s, c) => s + cardPoints(c.rank), 0);
  const maxFour = view.settings.maxFourMatching;
  const others = view.players.map((p, i) => ({ i, n: p.totalCards })).filter((o) => o.i !== seat);
  const minOpp = Math.min(...others.map((o) => o.n));
  const nextOpp = view.players[(seat + 1) % 4].totalCards;
  const danger = difficulty !== 'easy' && minOpp <= 4;
  const myTotal = me.totalCards;
  const dist = difficulty === 'hard' && TUNE.track ? unseenCounts(view) : uniformCounts();
  const unseenTotal = Math.max(1, Object.values(dist).reduce((a, b) => a + b, 0));
  const out: Candidate[] = [];

  const groups = new Map<Rank, { total: number; faceUp: number }>();
  for (const a of available) {
    const g = groups.get(a.card.rank) ?? { total: 0, faceUp: 0 };
    g.total++; if (a.faceUp) g.faceUp++;
    groups.set(a.card.rank, g);
  }

  // ----- Add-matching phase -----
  if (view.turnPhase === 'addMatching' && view.addRank) {
    const g = groups.get(view.addRank);
    out.push({ action: { type: 'pass' }, score: 0, label: 'pass' });
    if (g) {
      const room = maxFour ? 4 - run : g.total;
      for (let k = 1; k <= Math.min(room, g.total); k++) {
        const cs = pickCards(available, view.addRank, k);
        const swoop = run + k >= 4;
        let score = 5 + k * 4 + cardPoints(view.addRank) * k * 0.4 + (swoop ? 40 : 0);
        if (!swoop && run + k === 3) score -= threeRisk(view.addRank);
        out.push({ action: { type: 'add', cardIds: cs.map((c) => c.id) }, score, label: `add ${k}` });
      }
    }
    return out;
  }

  function threeRisk(rank: Rank): number {
    // Leaving three of a kind on top lets the next player Swoop with one card.
    const p = Math.min(1, (dist[rank] / unseenTotal) * Math.min(15, nextOpp) * 1.2);
    return difficulty === 'hard' && TUNE.risk ? 3 + 4 * p : 5;
  }

  const hasNormal = [...groups.keys()].some((r) => !isSwoopCard(r) && (!top || rankOrder(r) <= rankOrder(top.rank)));
  const lowWeight = danger ? 1.6 : 0.6;
  const endgame = myTotal <= 4 || danger;

  for (const [rank, g] of groups) {
    const pts = cardPoints(rank);
    if (isSwoopCard(rank)) {
      for (let k = 1; k <= g.total; k++) {
        const faceUps = Math.min(k, g.faceUp);
        let score = k * 4 + pts * k * 0.3 + faceUps * 3 + 8;
        if (hasNormal && !endgame && difficulty !== 'easy') {
          // Preserve swoop cards for difficult situations; but a big pile makes clearing more attractive.
          score -= 32 - Math.min(14, pile.length * 1.5);
          if (k > 1) score -= 6 * (k - 1);
        }
        if (!hasNormal) score += 18 + pile.length * 2 + pilePts * 0.25; // avoids collecting
        if (endgame) score += 12 * k;
        out.push({ action: { type: 'play', cardIds: pickCards(available, rank, k).map((c) => c.id) }, score, label: `swoop ${rank}x${k}` });
      }
      continue;
    }
    const higher = !!top && rankOrder(rank) > rankOrder(top.rank);
    const equal = !!top && top.rank === rank;
    for (let k = 1; k <= g.total; k++) {
      const runAfter = higher ? k : (equal ? run + k : k);
      if (maxFour && runAfter > 4) continue;
      const cs = pickCards(available, rank, k);
      const faceUps = Math.min(k, g.faceUp);
      const split = g.total - k;
      let score = k * 4 + pts * k * 0.4 + faceUps * 3 - (split > 0 ? 2 + split : 0);
      if (!higher) {
        if (runAfter >= 4) score += 40 + pilePts * 0.05;
        else {
          score += (13 - rankOrder(rank)) * lowWeight; // force opponents to collect
          if (runAfter === 3) score -= threeRisk(rank);
          if (!top) score += g.total * 1.5; // lead with sets
        }
        out.push({ action: { type: 'play', cardIds: cs.map((c) => c.id) }, score, label: `play ${rank}x${k}` });
      } else {
        // Collecting the pile. Count how many of this rank we'd hold after collecting.
        const inPile = pile.filter((c) => c.rank === rank).length;
        const totalRank = g.total + inPile;
        const canSwoop = view.settings.allowAddAfterCollect && totalRank >= 4 && (!maxFour || true);
        let s = score - (pile.length * 3.2 + pilePts * 0.45) - rankOrder(rank) * 0.3 - 6;
        if (canSwoop) s += 36 + (difficulty === 'hard' && TUNE.collectBonus ? 6 : 0);
        if (difficulty === 'easy' && hasNormal) s -= 30;
        out.push({ action: { type: 'play', cardIds: cs.map((c) => c.id), collect: true }, score: s, label: `collect ${rank}x${k}` });
      }
    }
  }

  // ----- Mystery cards -----
  me.table.forEach((t, slot) => {
    if (!t.mysteryAvailable) return;
    const pSwoop = (dist['10'] + dist['JK']) / unseenTotal;
    let pHigher = 0;
    let pEqual = 0;
    if (top) {
      for (const r of RANKS) {
        if (isSwoopCard(r)) continue;
        if (rankOrder(r) > rankOrder(top.rank)) pHigher += dist[r] / unseenTotal;
        if (r === top.rank) pEqual += dist[r] / unseenTotal;
      }
    }
    const pFour = run === 3 ? pEqual : 0;
    let score = 4 + 3 + 6 * 0.4 + pSwoop * 18 + pFour * 30 - pHigher * (pile.length * 3.2 + pilePts * 0.45 + 4);
    if (!available.length) score += 50; // only option
    if (difficulty === 'easy') score -= 4;
    out.push({ action: { type: 'mystery', slot }, score, label: `mystery ${slot}` });
  });

  return out;
}
