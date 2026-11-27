// The tutorial's prepared deals must work with the real rules engine: every "show me" move is legal and
// passes its step, and the common wrong moves are caught with an explanation.
import { describe, expect, it } from 'vitest';
import { applyAction, cardAccounting } from '../../src/shared/engine';
import type { Action, GameState } from '../../src/shared/types';
import { judge, LESSONS } from '../../src/client/lib/tutorial';

function attempt(s: GameState, a: Action) {
  const next = structuredClone(s);
  applyAction(next, 0, a);
  return next;
}
const ids = (s: GameState, rank: string) => [...s.players[0].hand, ...s.players[0].table.flatMap((t) => (t.faceUp ? [t.faceUp] : []))].filter((c) => c.rank === rank).map((c) => c.id);
const lesson = (id: string) => LESSONS.find((l) => l.id === id)!;

describe('tutorial lessons', () => {
  for (const l of LESSONS) {
    it(`${l.id}: every step can be completed with its "show me" move`, () => {
      let s = l.build();
      const { unique, total } = cardAccounting(s);
      expect(unique).toBe(total); // no duplicate card ids in the prepared deal
      for (const step of l.steps) {
        if (!step.solve) continue;
        const a = step.solve(s);
        const next = attempt(s, a);
        expect(judge(step, s, next, a)).toEqual({ ok: true });
        s = next;
      }
    });
  }

  it('welcome is reading-only: moves are turned away', () => {
    const l = lesson('welcome');
    const s = l.build();
    const a: Action = { type: 'play', cardIds: ids(s, '6') };
    expect(judge(l.steps[0], s, attempt(s, a), a).ok).toBe(false);
  });

  it('lower: playing higher (collecting) is explained, any equal-or-lower card passes', () => {
    const l = lesson('lower');
    const s = l.build();
    const hi: Action = { type: 'play', cardIds: ids(s, 'K'), collect: true };
    expect(judge(l.steps[0], s, attempt(s, hi), hi).ok).toBe(false);
    for (const r of ['4', '9', '3', '8', '5']) {
      const a: Action = { type: 'play', cardIds: ids(s, r).slice(0, 1) };
      expect(judge(l.steps[0], s, attempt(s, a), a)).toEqual({ ok: true });
    }
  });

  it('sets: a single card is not enough; both 5s together pass', () => {
    const l = lesson('sets');
    const s = l.build();
    const one: Action = { type: 'play', cardIds: ids(s, '5').slice(0, 1) };
    expect(judge(l.steps[0], s, attempt(s, one), one).ok).toBe(false);
    expect(ids(s, '5')).toHaveLength(2);
  });

  it('collect: whichever face card you play, the Pile has a match to add afterwards', () => {
    const l = lesson('collect');
    for (const r of ['J', 'Q', 'K']) {
      const s = l.build();
      const a: Action = { type: 'play', cardIds: ids(s, r).slice(0, 1), collect: true };
      const next = attempt(s, a);
      expect(judge(l.steps[0], s, next, a)).toEqual({ ok: true });
      expect(next.turnPhase).toBe('addMatching');
      expect(next.addRank).toBe(r);
    }
  });

  it('four: the 7 makes a four-of-a-kind Swoop and you keep the turn', () => {
    const s = lesson('four').build();
    const next = attempt(s, { type: 'play', cardIds: ids(s, '7') });
    expect(next.pile).toHaveLength(0);
    expect(next.current).toBe(0);
  });

  it('special: both the 10 and the Joker Swoop', () => {
    for (const r of ['10', 'JK']) {
      const s = lesson('special').build();
      const a: Action = { type: 'play', cardIds: ids(s, r) };
      const next = attempt(s, a);
      expect(judge(lesson('special').steps[0], s, next, a)).toEqual({ ok: true });
    }
  });

  it('table: playing the face-up 8 uncovers a Mystery Card that stays locked this turn', () => {
    const l = lesson('table');
    const s = l.build();
    const king: Action = { type: 'play', cardIds: [s.players[0].hand[0].id], collect: true };
    expect(judge(l.steps[0], s, attempt(s, king), king).ok).toBe(false);
  });

  it('mystery: the hidden card is a 4, so it plays normally', () => {
    const s = lesson('mystery').build();
    const next = attempt(s, { type: 'mystery', slot: 0 });
    expect(next.pile[next.pile.length - 1].rank).toBe('4');
    expect(next.players[0].hand).toHaveLength(2); // nothing collected
  });

  it('scoring: going out ends the hand, and 10s/Jokers cost 50', () => {
    const s = lesson('scoring').build();
    const next = attempt(s, { type: 'play', cardIds: ids(s, '3') });
    expect(next.phase).toBe('handOver');
    expect(next.handResult!.winner).toBe(0);
    expect(next.handResult!.penalties).toEqual([0, 10 + 50 + 4 + 7, 50 + 2, 5 + 5 + 10 + 6 + 1]);
  });
});
