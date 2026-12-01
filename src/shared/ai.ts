// Strategic AI. Works ONLY from a PlayerView, so it never sees hidden cards, mystery values or undealt cards.
import type { CardMemory } from './memory.js';
import { cardPoints, isSwoopCard, rankOrder, RANKS, topRun } from './engine.js';
import type { Action, Card, Difficulty, PlayerView, Rank } from './types.js';

interface Candidate {
  action: Action;
  score: number;
  label: string;
}

const ALL_RANKS: Rank[] = [...RANKS, 'JK'];
/**
 * Strategy switches and weights (the simulator in tests/unit/ai-strategy.test.ts flips these).
 * saveLow / freeCollect are Super Hard's "keep your low cards for later" strategy (hand-trained by Gilito):
 *  - Play the highest card you legally can, so low cards (easier to play later) are saved.
 *  - "Free" collects: when picking up the Pile adds no turns to clearing your cards (every Pile card
 *    matches a rank you hold, and "max four" doesn't push a rank to five), shed a higher card instead.
 *  - Smart 10s/Jokers: never burn them on an empty pile, play one at a time, and save them for a Pile whose
 *    collection would add turns; dump them when an opponent has 4 or fewer cards or we're nearly out.
 *    (Hoarding them completely tested worse: using one instead of a weak play is still good.)
 *  - Card memory: remembers who collected which cards (public), avoids leaving a run the next player can
 *    finish into a Swoop, and leaves a card the next player is known to be unable to follow.
 * In AI-vs-AI simulations Super Hard beats Hard in about 99% of games, and the smart-10s version beats
 * the earlier "dump them early" Super Hard in about 59% of games. Card memory adds about 53% vs 47%.
 */
export const TUNE = {
  track: true, risk: true, collectBonus: true, noise: true,
  saveLow: true, slRank: 1.5, slOffset: 8, mysBoost: 30, swoopBoost: 27, collectBoost: 10,
  freeCollect: true, fcRank: 0.5, fcPts: 0.5, fcFlat: 2,
  // Smart 10s/Jokers (Super Hard): save them for a Pile that would cost turns to pick up, dump them when someone is low.
  smartSwoop: true, ssBase: 6, ssTurn: 14, ssPts: 0.25, ssLen: 1.2, ssExtra: 8, ssIdle: 30, ssDanger: 4, ssMine: 4, ssEmpty: -10,
  // Card memory: remember who collected which cards (needs a CardMemory passed in).
  mem: true, memSwoop: 25, memForce: 15
};

/**
 * Rough minimum number of turns needed to clear these cards: one turn per rank (a set goes down together),
 * or one per four with "max four matching" on (five 7s take two turns). Each Mystery Card takes its own turn.
 */
export function turnsToClear(counts: Map<Rank, number>, mysteries: number, maxFour: boolean): number {
  let t = mysteries;
  for (const n of counts.values()) if (n > 0) t += maxFour ? Math.ceil(n / 4) : 1;
  return t;
}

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

export function chooseAction(view: PlayerView, difficulty: Difficulty, rand: () => number = Math.random, mem?: CardMemory): Action {
  const cands = candidates(view, difficulty, mem);
  const hardish = difficulty === 'hard' || difficulty === 'superhard';
  if (!cands.length) throw new Error('AI has no legal action');
  let noise = difficulty === 'easy' ? 14 : difficulty === 'medium' || !TUNE.noise || !hardish ? 3 : 0.5;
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

export function candidates(view: PlayerView, difficulty: Difficulty, mem?: CardMemory): Candidate[] {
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
  const hardish = difficulty === 'hard' || difficulty === 'superhard'; // Super Hard keeps everything Hard does
  const danger = difficulty !== 'easy' && minOpp <= 4;
  const myTotal = me.totalCards;
  const dist = hardish && TUNE.track ? unseenCounts(view) : uniformCounts();
  const unseenTotal = Math.max(1, Object.values(dist).reduce((a, b) => a + b, 0));
  const out: Candidate[] = [];
  const myMysteries = me.table.filter((t) => t.hasMystery).length;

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

  // Card memory (Super Hard): what the next player is known to hold (collected cards + face-up table cards).
  const nextSeat = (seat + 1) % 4;
  const nextP = view.players[nextSeat];
  const useMem = !!mem && difficulty === 'superhard' && TUNE.mem;
  const nextHas = (r: Rank) => (mem?.known[nextSeat].get(r) ?? 0) + nextP.table.filter((t) => t.faceUp?.rank === r).length;
  const nextFullyKnown = useMem && mem!.knownCount(nextSeat) >= nextP.handCount && !nextP.table.some((t) => t.mysteryAvailable);
  /** Adjustment for leaving `rank` on top with a run of `runAfter`, given what the next player holds. */
  function memAdjust(rank: Rank, runAfter: number): number {
    if (!useMem || runAfter >= 4) return 0;
    let adj = 0;
    if (nextHas(rank) >= 4 - runAfter) adj -= TUNE.memSwoop; // they could finish the four and Swoop
    if (nextFullyKnown) {
      const ranks = new Set<Rank>([...mem!.known[nextSeat].entries()].filter(([, n]) => n > 0).map(([r]) => r));
      for (const t of nextP.table) if (t.faceUp) ranks.add(t.faceUp.rank);
      const canFollow = [...ranks].some((r) => isSwoopCard(r) || rankOrder(r) <= rankOrder(rank));
      if (!canFollow) adj += TUNE.memForce; // they'll have to pick up the Pile
    }
    return adj;
  }

  function threeRisk(rank: Rank): number {
    // Leaving three of a kind on top lets the next player Swoop with one card.
    const p = Math.min(1, (dist[rank] / unseenTotal) * Math.min(15, nextOpp) * 1.2);
    return hardish && TUNE.risk ? 3 + 4 * p : 5;
  }

  const hasNormal = [...groups.keys()].some((r) => !isSwoopCard(r) && (!top || rankOrder(r) <= rankOrder(top.rank)));
  // Positive = prefer playing low cards (forces the next player to collect); negative = save them for later.
  const saveLow = difficulty === 'superhard' && TUNE.saveLow;
  const lowWeight = danger ? 1.6 : 0.6;
  const endgame = myTotal <= 4 || danger;

  for (const [rank, g] of groups) {
    const pts = cardPoints(rank);
    if (isSwoopCard(rank)) {
      if (saveLow && TUNE.smartSwoop) {
        // A 10/Joker never costs a turn whenever it's played, so it's worth most when it saves us from a bad Pile.
        // Early on: keep it unless the alternative is collecting, then weigh what collecting would cost.
        // When an opponent is low or we're nearly out: get rid of them (each one left is 50 points).
        const nonSwoop = new Map<Rank, number>();
        for (const [r, gg] of groups) if (!isSwoopCard(r)) nonSwoop.set(r, gg.total);
        let extraTurns = 0;
        if (!hasNormal && nonSwoop.size && pile.length) {
          extraTurns = Infinity;
          for (const [r, n] of nonSwoop) {
            const playedOnly = new Map(nonSwoop); playedOnly.set(r, 0);
            const after = new Map(playedOnly);
            for (const c of pile) after.set(c.rank, (after.get(c.rank) ?? 0) + 1);
            after.set(r, (after.get(r) ?? 0) + n); // the played cards start the new Pile; count them as still to clear
            extraTurns = Math.min(extraTurns, turnsToClear(after, myMysteries, maxFour) - turnsToClear(nonSwoop, myMysteries, maxFour));
          }
        }
        for (let k = 1; k <= g.total; k++) {
          const faceUps = Math.min(k, g.faceUp);
          let score: number;
          const dumpNow = minOpp <= TUNE.ssDanger || myTotal <= TUNE.ssMine;
          if (dumpNow || !nonSwoop.size) score = k * 4 + pts * k * 0.3 + faceUps * 3 + 20 + 12 * k;
          else if (!pile.length) score = TUNE.ssEmpty - (k - 1) * TUNE.ssExtra + faceUps * 2;
          else if (hasNormal) score = TUNE.ssIdle - (k - 1) * TUNE.ssExtra + faceUps * 2;
          else score = TUNE.ssBase + Math.max(0, extraTurns) * TUNE.ssTurn + pilePts * TUNE.ssPts + pile.length * TUNE.ssLen
            - (k - 1) * TUNE.ssExtra + faceUps * 2;
          out.push({ action: { type: 'play', cardIds: pickCards(available, rank, k).map((c) => c.id) }, score, label: `swoop ${rank}x${k}` });
        }
        continue;
      }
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
        if (saveLow) score += TUNE.swoopBoost; // a Swoop costs no turn (you go again), and holding 10s/Jokers risks 50 points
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
          // Hard saves low cards for later (prefers the highest legal play); the others play low to force collects.
          score += saveLow ? TUNE.slOffset + rankOrder(rank) * TUNE.slRank : (13 - rankOrder(rank)) * lowWeight;
          if (runAfter === 3) score -= threeRisk(rank);
          if (!top) score += g.total * 1.5; // lead with sets
        }
        score += memAdjust(rank, runAfter);
        out.push({ action: { type: 'play', cardIds: cs.map((c) => c.id) }, score, label: `play ${rank}x${k}` });
      } else {
        // Collecting the pile. Count how many of this rank we'd hold after collecting.
        const inPile = pile.filter((c) => c.rank === rank).length;
        const totalRank = g.total + inPile;
        const canSwoop = view.settings.allowAddAfterCollect && totalRank >= 4 && (!maxFour || true);
        let s = score - (pile.length * 3.2 + pilePts * 0.45) - rankOrder(rank) * 0.3 - 6;
        if (canSwoop) s += 36 + (hardish && TUNE.collectBonus ? 6 : 0);
        // A "free" collect: if every card in the Pile matches ranks we already hold, picking it up doesn't add
        // a turn to clearing our cards. Then shedding these higher cards now and keeping our low cards for
        // later (low cards are easier to play) is worth more than the Pile's size suggests.
        if (saveLow && TUNE.freeCollect && !canSwoop && pile.length) {
          const counts = new Map<Rank, number>([...groups].map(([r, gg]) => [r, gg.total]));
          const playedOnly = new Map(counts);
          playedOnly.set(rank, (playedOnly.get(rank) ?? 0) - k);
          const afterCollect = new Map(playedOnly);
          for (const c of pile) afterCollect.set(c.rank, (afterCollect.get(c.rank) ?? 0) + 1);
          const extraTurns = turnsToClear(afterCollect, myMysteries, maxFour) - turnsToClear(playedOnly, myMysteries, maxFour);
          if (extraTurns <= 0) {
            // Undo the size-based penalty; keep a points cost (more if someone is about to go out).
            s += pile.length * 3.2 + pilePts * 0.45;
            s -= pilePts * (danger ? 0.5 : TUNE.fcPts) + TUNE.fcFlat;
            s += rankOrder(rank) * TUNE.fcRank; // the higher the card we shed, the better
          }
        }
        if (difficulty === 'easy' && hasNormal) s -= 30;
        if (saveLow) s += TUNE.collectBoost;
        s += memAdjust(rank, k);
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
    if (saveLow) score += TUNE.mysBoost; // each Mystery Card needs a turn of its own: don't leave them all for the end
    out.push({ action: { type: 'mystery', slot }, score, label: `mystery ${slot}` });
  });

  return out;
}
