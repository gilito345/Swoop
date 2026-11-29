// Super Hard's "keep your low cards for later" strategy (see TUNE in src/shared/ai.ts):
// turn counting, free collects, saving low cards, and a small simulation to guard against regressions.
import { describe, expect, it } from 'vitest';
import { applyAction, createGame, nextHand, viewFor } from '../../src/shared/engine';
import { candidates, chooseAction, TUNE, turnsToClear } from '../../src/shared/ai';
import type { Difficulty, Rank } from '../../src/shared/types';
import { cards, scenario } from './helpers';

const counts = (o: Partial<Record<Rank, number>>) => new Map(Object.entries(o) as [Rank, number][]);
const score = (s: ReturnType<typeof scenario>, label: string, d: Difficulty = 'superhard') =>
  candidates(viewFor(s, 0), d).find((c) => c.label === label)?.score;
const best = (s: ReturnType<typeof scenario>, d: Difficulty) =>
  candidates(viewFor(s, 0), d).sort((a, b) => b.score - a.score)[0].label;

describe('turns to clear', () => {
  it('one turn per rank, plus one per Mystery Card', () => {
    expect(turnsToClear(counts({ '7': 3, '9': 2, K: 1 }), 0, true)).toBe(3);
    expect(turnsToClear(counts({ '7': 3 }), 2, true)).toBe(3);
  });
  it('with "max four matching" on, five of a rank takes two turns', () => {
    expect(turnsToClear(counts({ '7': 5 }), 0, true)).toBe(2);
    expect(turnsToClear(counts({ '7': 5 }), 0, false)).toBe(1);
  });
});

describe('free collects', () => {
  // You hold a 7 and two 9s; the Pile is two 7s. Collecting with the 9s adds no turn: you already need one for 7s.
  const pos = (pile: Rank[], hand: Rank[], maxFour = true) => scenario({
    settings: { maxFourMatching: maxFour },
    pile: cards(...pile),
    players: [{ hand: cards(...hand), faceUp: cards('A', '2', '6', 'K'), mystery: cards('8', '8', '8', '8') }, {}, {}, {}]
  });

  it('a collect that adds no turns scores higher than one that does', () => {
    const free = score(pos(['7', '7'], ['3', '7', '9', '9']), 'collect 9x2')!;
    const notFree = score(pos(['8', '8'], ['3', '7', '9', '9']), 'collect 9x2')!; // no 8s held: one more turn
    expect(free).toBeGreaterThan(notFree + 5);
  });

  it('five of a kind under "max four" is not free; with the rule off it is', () => {
    const five = score(pos(['7', '7'], ['3', '7', '7', '7', '9', '9']), 'collect 9x2')!;
    const fiveNoRule = score(pos(['7', '7'], ['3', '7', '7', '7', '9', '9'], false), 'collect 9x2')!;
    expect(fiveNoRule).toBeGreaterThan(five + 5);
  });

  it('only Super Hard uses it', () => {
    const s = pos(['7', '7'], ['3', '7', '9', '9']);
    const saved = { ...TUNE };
    TUNE.freeCollect = false;
    const off = score(s, 'collect 9x2', 'superhard')!;
    const hardOff = score(s, 'collect 9x2', 'hard');
    Object.assign(TUNE, saved);
    expect(score(s, 'collect 9x2', 'superhard')!).toBeGreaterThan(off);
    expect(score(s, 'collect 9x2', 'hard')).toBe(hardOff);
  });
});

describe('saving low cards', () => {
  it('Super Hard plays its higher legal card and keeps the low one; Hard and Medium play low', () => {
    const s = scenario({ pile: cards('9'), players: [{ hand: cards('2', '6', 'Q'), faceUp: [], mystery: [] }, {}, {}, {}] });
    expect(best(s, 'superhard')).toBe('play 6x1');
    expect(best(s, 'hard')).toBe('play 2x1');
    expect(best(s, 'medium')).toBe('play 2x1');
  });
});

describe('simulation', () => {
  it('Super Hard beats Hard in most games', () => {
    let seed = 12345;
    const r = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
    const rint = (n: number) => Math.floor(r() * n);
    let wins = 0;
    const games = 40;
    for (let g = 0; g < games; g++) {
      const isNew = (seat: number) => (g % 2 === 0 ? seat % 2 === 0 : seat % 2 === 1);
      const st = createGame({ endScore: 300 }, rint, g % 4);
      for (let guard = 0; st.phase !== 'gameOver' && guard < 20000; guard++) {
        if (st.phase === 'handOver') { nextHand(st, rint); continue; }
        applyAction(st, st.current, chooseAction(viewFor(st, st.current), isNew(st.current) ? 'superhard' : 'hard', r));
      }
      const min = Math.min(...st.scores);
      if (isNew(st.scores.indexOf(min))) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(games * 0.8);
  });
});

describe('10s and Jokers (Super Hard)', () => {
  const opp = { hand: cards('5', '6', '7', '8', '9', 'J', 'Q', 'K') }; // nobody is close to going out
  it('does not burn its 10s on an empty pile early in the hand', () => {
    const s = scenario({ players: [{ hand: cards('10', '10', '4', '6', '9', 'K'), faceUp: [], mystery: [] }, opp, opp, opp] });
    expect(best(s, 'superhard')).not.toMatch(/^swoop/);
  });
  it('uses one 10 to avoid picking up a pile that would cost extra turns', () => {
    const s = scenario({ pile: cards('9', '8', '4', '3'), players: [{ hand: cards('10', '10', 'J', 'Q', 'K', 'K'), faceUp: [], mystery: [] }, opp, opp, opp] });
    expect(best(s, 'superhard')).toBe('swoop 10x1');
  });
  it('dumps its 10s when an opponent is about to go out', () => {
    const s = scenario({ players: [{ hand: cards('10', '10', '4', '6', '9', 'K'), faceUp: [], mystery: [] }, { hand: cards('5', '6') }, opp, opp] });
    expect(best(s, 'superhard')).toBe('swoop 10x2');
  });
});
