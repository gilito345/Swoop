import { describe, expect, it } from 'vitest';
import {
  applyAction, cardAccounting, createGame, EngineError, nextHand, rankOrder, topRun, viewFor, cardPoints
} from '../../src/shared/engine';
import { chooseAction } from '../../src/shared/ai';
import { card, cards, ids, scenario } from './helpers';

function expectErr(fn: () => void, code: string) {
  try { fn(); } catch (e) { expect((e as EngineError).code).toBe(code); return; }
  throw new Error(`expected error ${code}`);
}

describe('deck and setup', () => {
  it('deals 108 cards: 19 per player (4 mystery, 4 face-up, 11 hand) and 32 undealt', () => {
    const s = createGame();
    expect(cardAccounting(s)).toEqual({ total: 108, unique: 108 });
    for (const p of s.players) {
      expect(p.hand).toHaveLength(11);
      expect(p.table.filter((t) => t.faceUp && t.mystery)).toHaveLength(4);
    }
    expect(s.undealt).toHaveLength(32);
    expect(s.pile).toHaveLength(0);
    const all = [...s.undealt, ...s.players.flatMap((p) => [...p.hand, ...p.table.flatMap((t) => [t.faceUp!, t.mystery!])])];
    expect(all.filter((c) => c.rank === 'JK')).toHaveLength(4);
    expect(all.filter((c) => c.rank === '10')).toHaveLength(8);
    expect(all.filter((c) => c.rank === 'K')).toHaveLength(8);
  });

  it('player to the left of the dealer plays first; dealer rotates each hand', () => {
    const s = createGame({}, undefined, 2);
    expect(s.dealer).toBe(2);
    expect(s.current).toBe(3);
    s.phase = 'handOver';
    nextHand(s);
    expect(s.dealer).toBe(3);
    expect(s.current).toBe(0);
  });

  it('penalty values and ordering', () => {
    expect(cardPoints('A')).toBe(1);
    expect(cardPoints('7')).toBe(7);
    expect(cardPoints('Q')).toBe(10);
    expect(cardPoints('10')).toBe(50);
    expect(cardPoints('JK')).toBe(50);
    expect(rankOrder('A')).toBeLessThan(rankOrder('9'));
    expect(rankOrder('9')).toBeLessThan(rankOrder('J'));
    expect(rankOrder('Q')).toBeLessThan(rankOrder('K'));
  });
});

describe('standard play', () => {
  it('any card on an empty pile; equal or lower continues; play passes left', () => {
    const [a, b] = [card('8'), card('8')];
    const s = scenario({ players: [{ hand: [a, card('2')] }, { hand: [b, card('3')] }, { hand: [card('3'), card('K')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [a.id] });
    expect(s.current).toBe(1);
    applyAction(s, 1, { type: 'play', cardIds: [b.id] });
    expect(topRun(s.pile)).toBe(2);
    expect(s.current).toBe(2);
    const low = s.players[2].hand[0];
    applyAction(s, 2, { type: 'play', cardIds: [low.id] });
    expect(topRun(s.pile)).toBe(1);
    expect(s.pile).toHaveLength(3);
  });

  it('rejects out-of-turn, mixed ranks and foreign cards', () => {
    const mine = cards('4', '5');
    const s = scenario({ players: [{ hand: mine }, { hand: cards('4') }] });
    expectErr(() => applyAction(s, 1, { type: 'play', cardIds: [s.players[1].hand[0].id] }), 'not_your_turn');
    expectErr(() => applyAction(s, 0, { type: 'play', cardIds: ids(mine) }), 'mixed_ranks');
    expectErr(() => applyAction(s, 0, { type: 'play', cardIds: [s.players[1].hand[0].id] }), 'not_your_card');
    expectErr(() => applyAction(s, 0, { type: 'play', cardIds: [mine[0].id, mine[0].id] }), 'duplicate_card');
  });

  it('combines hand and face-up cards of the same rank and uncovers mysteries', () => {
    const h = card('6'); const f = card('6');
    const s = scenario({ players: [{ hand: [h, card('2')], faceUp: [f], mystery: [card('3')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [h.id, f.id] });
    expect(s.pile).toHaveLength(2);
    expect(s.players[0].table[0].faceUp).toBeNull();
    expect(s.players[0].table[0].mystery).not.toBeNull();
  });
});

describe('swoops', () => {
  it('four matching cards accumulated across multiple turns', () => {
    const s = scenario({
      players: [{ hand: cards('7', '7', '2') }, { hand: cards('7', '3') }, { hand: cards('7', '4') }]
    });
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].hand[0].id, s.players[0].hand[1].id] });
    applyAction(s, 1, { type: 'play', cardIds: [s.players[1].hand[0].id] });
    expect(topRun(s.pile)).toBe(3);
    applyAction(s, 2, { type: 'play', cardIds: [s.players[2].hand[0].id] });
    expect(s.pile).toHaveLength(0);
    expect(s.removed).toHaveLength(4);
    expect(s.current).toBe(2); // same player goes again
    expect(s.stats[2].fourSwoops).toBe(1);
    expect(s.lastEvents.some((e) => e.type === 'swoop')).toBe(true);
  });

  it('four matching cards played by one player', () => {
    const four = cards('Q', 'Q', 'Q', 'Q');
    const s = scenario({ pile: cards('K'), players: [{ hand: [...four, card('2')] }] });
    applyAction(s, 0, { type: 'play', cardIds: ids(four) });
    expect(s.pile).toHaveLength(0);
    expect(s.removed).toHaveLength(5);
    expect(s.current).toBe(0);
    expect(s.turnPhase).toBe('start');
  });

  it('swoop card on an empty pile, and consecutive swoops', () => {
    const t = card('10'); const j = card('JK');
    const s = scenario({ players: [{ hand: [t, j, card('3')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [t.id] });
    expect(s.current).toBe(0);
    expect(s.removed).toEqual([t]);
    applyAction(s, 0, { type: 'play', cardIds: [j.id] });
    expect(s.current).toBe(0);
    expect(s.stats[0].specialSwoops).toBe(2);
    expect(s.removed).toHaveLength(2);
  });

  it('10 / Joker clears any pile regardless of contents', () => {
    const t = card('10');
    const s = scenario({ pile: cards('K', 'K', '2'), players: [{ hand: [t, card('3')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [t.id] });
    expect(s.pile).toHaveLength(0);
    expect(s.removed).toHaveLength(4);
  });

  it('max-four rule: cannot exceed four; disabled allows more but still swoops at four', () => {
    const five = cards('9', '9', '9', '9', '9');
    const s = scenario({ players: [{ hand: [...five, card('2')] }] });
    expectErr(() => applyAction(s, 0, { type: 'play', cardIds: ids(five) }), 'max_four');
    const three = cards('9', '9', '9');
    const s1 = scenario({ pile: cards('9', '9'), players: [{ hand: [...three, card('2')] }] });
    expectErr(() => applyAction(s1, 0, { type: 'play', cardIds: ids(three) }), 'max_four');

    const five2 = cards('9', '9', '9', '9', '9');
    const s2 = scenario({ settings: { maxFourMatching: false }, players: [{ hand: [...five2, card('2')] }] });
    applyAction(s2, 0, { type: 'play', cardIds: ids(five2) });
    expect(s2.removed).toHaveLength(5);
    expect(s2.current).toBe(0);
  });
});

describe('collecting the pile', () => {
  it('requires confirmation, transfers pile, higher card starts new pile', () => {
    const k = card('K');
    const s = scenario({ pile: cards('3', '5'), players: [{ hand: [k, card('2')] }] });
    expectErr(() => applyAction(s, 0, { type: 'play', cardIds: [k.id] }), 'confirm_collect');
    applyAction(s, 0, { type: 'play', cardIds: [k.id], collect: true });
    expect(s.pile).toEqual([k]);
    expect(s.players[0].hand.map((c) => c.rank).sort()).toEqual(['2', '3', '5']);
    expect(s.current).toBe(1); // no matching Ks to add
    expect(s.stats[0].collections).toBe(1);
  });

  it('collecting a pile containing matching cards that can trigger a swoop', () => {
    const k = card('K');
    const s = scenario({ pile: cards('J', 'J', 'J'), players: [{ hand: [card('Q'), card('2')] }] });
    const q = s.players[0].hand[0];
    s.pile = cards('J', 'J', 'Q'); // top is Q
    s.players[0].hand = [k, card('K'), card('4')];
    // play K higher than Q: collect J,J,Q; add the second K
    applyAction(s, 0, { type: 'play', cardIds: [k.id], collect: true });
    expect(s.turnPhase).toBe('addMatching');
    expect(s.addRank).toBe('K');
    void q;
    // Scenario with collected cards completing four
    const j = card('J');
    const s2 = scenario({ pile: cards('J', 'J', '5'), players: [{ hand: [j, card('J'), card('3')] }] });
    applyAction(s2, 0, { type: 'play', cardIds: [j.id], collect: true });
    expect(s2.turnPhase).toBe('addMatching');
    const jacks = s2.players[0].hand.filter((c) => c.rank === 'J');
    expect(jacks).toHaveLength(3); // 1 from hand + 2 collected
    applyAction(s2, 0, { type: 'add', cardIds: ids(jacks) });
    expect(s2.pile).toHaveLength(0);
    expect(s2.current).toBe(0); // swoop -> another turn
    expect(s2.stats[0].fourSwoops).toBe(1);
  });

  it('pass ends the add-matching phase; add disabled by setting', () => {
    const j = card('J');
    const s = scenario({ pile: cards('J', '5'), players: [{ hand: [j, card('3')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [j.id], collect: true });
    expect(s.turnPhase).toBe('addMatching');
    applyAction(s, 0, { type: 'pass' });
    expect(s.current).toBe(1);

    const j2 = card('J');
    const s2 = scenario({ settings: { allowAddAfterCollect: false }, pile: cards('J', '5'), players: [{ hand: [j2, card('3')] }] });
    applyAction(s2, 0, { type: 'play', cardIds: [j2.id], collect: true });
    expect(s2.turnPhase).toBe('start');
    expect(s2.current).toBe(1);
  });

  it('swoop cards cannot be added in the add phase', () => {
    const j = card('J'); const t = card('10');
    const s = scenario({ pile: cards('J', '5'), players: [{ hand: [j, t, card('3')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [j.id], collect: true });
    expectErr(() => applyAction(s, 0, { type: 'add', cardIds: [t.id] }), 'wrong_rank');
    expectErr(() => applyAction(s, 0, { type: 'play', cardIds: [t.id] }), 'wrong_phase');
  });
});

describe('mystery cards', () => {
  it('unavailable while covered, and hidden from views', () => {
    const s = scenario({ players: [{ hand: [card('2')], faceUp: [card('5')], mystery: [card('K')] }] });
    expectErr(() => applyAction(s, 0, { type: 'mystery', slot: 0 }), 'mystery_unavailable');
    const v = viewFor(s, 1);
    expect(JSON.stringify(v)).not.toContain(s.players[0].table[0].mystery!.id);
    expect(v.players[0].hand).toBeUndefined();
  });

  it('revealing a mystery card higher than the pile forces a collect', () => {
    const s = scenario({ pile: cards('3', '4'), players: [{ hand: [card('2')], mystery: [card('Q')] }] });
    applyAction(s, 0, { type: 'mystery', slot: 0 });
    expect(s.pile.map((c) => c.rank)).toEqual(['Q']);
    expect(s.players[0].hand).toHaveLength(3);
    expect(s.current).toBe(1);
  });

  it('revealing a mystery equal/lower plays normally; can add matching after', () => {
    const s = scenario({ pile: cards('9'), players: [{ hand: [card('6'), card('2')], mystery: [card('6')] }] });
    applyAction(s, 0, { type: 'mystery', slot: 0 });
    expect(s.turnPhase).toBe('addMatching');
    applyAction(s, 0, { type: 'add', cardIds: [s.players[0].hand[0].id] });
    expect(s.pile.map((c) => c.rank)).toEqual(['9', '6', '6']);
    expect(s.current).toBe(1);
  });

  it('revealing a mystery that triggers a swoop (10/Joker and four-of-a-kind)', () => {
    const s = scenario({ pile: cards('K', 'K'), players: [{ hand: [card('2')], mystery: [card('JK')] }] });
    applyAction(s, 0, { type: 'mystery', slot: 0 });
    expect(s.pile).toHaveLength(0);
    expect(s.current).toBe(0);
    const s2 = scenario({ pile: cards('8', '8', '8'), players: [{ hand: [card('2')], mystery: [card('8')] }] });
    applyAction(s2, 0, { type: 'mystery', slot: 0 });
    expect(s2.pile).toHaveLength(0);
    expect(s2.current).toBe(0);
  });

  it('mystery cards only at the start of a turn; newly uncovered rule', () => {
    const f = card('5');
    const s = scenario({ players: [{ hand: [card('2')], faceUp: [f], mystery: [card('3')] }] });
    // play face-up 10? use: play face-up, then swoop gives another turn — mystery uncovered this turn blocked by default
    const t = card('10');
    s.players[0].hand.push(t);
    s.players[0].table[0].faceUp = card('10');
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].table[0].faceUp!.id] });
    expect(s.current).toBe(0);
    expectErr(() => applyAction(s, 0, { type: 'mystery', slot: 0 }), 'mystery_unavailable');

    const s2 = scenario({ settings: { allowNewMysterySameTurn: true }, players: [{ hand: [card('2')], faceUp: [card('10')], mystery: [card('3')] }] });
    applyAction(s2, 0, { type: 'play', cardIds: [s2.players[0].table[0].faceUp!.id] });
    applyAction(s2, 0, { type: 'mystery', slot: 0 });
    expect(s2.pile.map((c) => c.rank)).toEqual(['3']);
    void f;
  });
});

describe('winning hands and games', () => {
  it('winning with a mystery card', () => {
    const s = scenario({ players: [{ hand: [], mystery: [card('4')] }, { hand: cards('K', '10') }, { hand: cards('2') }, { hand: cards('JK', 'A') }] });
    applyAction(s, 0, { type: 'mystery', slot: 0 });
    expect(s.phase).toBe('handOver');
    expect(s.handResult!.winner).toBe(0);
    expect(s.handResult!.penalties).toEqual([0, 60, 2, 51]);
    expect(s.scores).toEqual([0, 60, 2, 51]);
  });

  it('winning with a swoop card', () => {
    const t = card('10');
    const s = scenario({ pile: cards('K'), players: [{ hand: [t] }] });
    applyAction(s, 0, { type: 'play', cardIds: [t.id] });
    expect(s.phase).toBe('handOver');
    expect(s.handResult!.winner).toBe(0);
  });

  it('scoring includes hand, face-up and mystery cards', () => {
    const s = scenario({
      players: [{ hand: [card('3')] }, { hand: cards('2'), faceUp: [card('K')], mystery: [card('JK'), card('A')] }]
    });
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].hand[0].id] });
    expect(s.handResult!.penalties[1]).toBe(2 + 10 + 50 + 1);
  });

  it('multiple players exceeding the game-ending score simultaneously; lowest wins', () => {
    const s = scenario({ players: [{ hand: [card('3')] }, { hand: cards('JK', 'JK') }, { hand: cards('10', 'JK') }, { hand: cards('2') }] });
    s.scores = [50, 250, 260, 100];
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].hand[0].id] });
    expect(s.phase).toBe('gameOver');
    expect(s.scores).toEqual([50, 350, 360, 102]);
    expect(s.gameResult!.winner).toBe(0);
    expect(s.gameResult!.rankings.map((r) => r.seat)).toEqual([0, 3, 1, 2]);
  });

  it('tied lowest final score declares a tie with no winner', () => {
    const s = scenario({ players: [{ hand: [card('3')] }, { hand: cards('JK', 'JK', 'JK', 'JK', 'JK', 'JK') }, { hand: cards('5') }, { hand: cards('2') }] });
    s.scores = [105, 10, 100, 200];
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].hand[0].id] });
    expect(s.phase).toBe('gameOver');
    expect(s.scores[0]).toBe(105);
    expect(s.scores[2]).toBe(105);
    expect(s.gameResult!.tie).toBe(true);
    expect(s.gameResult!.winner).toBeNull();
  });

  it('respects custom end score', () => {
    const s = scenario({ settings: { endScore: 100 }, players: [{ hand: [card('3')] }, { hand: cards('JK', 'JK') }] });
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].hand[0].id] });
    expect(s.phase).toBe('gameOver');
  });
});

describe('full simulated games (all rule combinations) keep 108 cards accounted for', () => {
  const combos: [boolean, boolean, boolean][] = [];
  for (const a of [true, false]) for (const b of [true, false]) for (const c of [true, false]) combos.push([a, b, c]);
  for (const [maxFourMatching, allowAddAfterCollect, allowNewMysterySameTurn] of combos) {
    it(`max4=${maxFourMatching} add=${allowAddAfterCollect} newMystery=${allowNewMysterySameTurn}`, () => {
      const s = createGame({ maxFourMatching, allowAddAfterCollect, allowNewMysterySameTurn, endScore: 200 });
      let steps = 0;
      const diffs = ['easy', 'medium', 'hard'] as const;
      while (s.phase !== 'gameOver' && steps < 20000) {
        if (s.phase === 'handOver') { nextHand(s); continue; }
        const seat = s.current;
        const action = chooseAction(viewFor(s, seat), diffs[seat % 3]);
        applyAction(s, seat, action);
        const acc = cardAccounting(s);
        expect(acc).toEqual({ total: 108, unique: 108 });
        steps++;
      }
      expect(s.phase).toBe('gameOver');
      expect(s.gameResult).not.toBeNull();
    });
  }
});

describe('edge cases', () => {
  it('bonus turn with only blocked mystery cards passes to the next player', () => {
    const s = scenario({ players: [{ hand: [], faceUp: [card('10')], mystery: [card('3')] }] });
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].table[0].faceUp!.id] });
    expect(s.current).toBe(1);
    expect(s.phase).toBe('playing');
  });
});

describe('AI', () => {
  it('only ever receives a view with no hidden information and returns legal actions', () => {
    const s = createGame();
    for (let seat = 0; seat < 4; seat++) {
      const v = viewFor(s, seat);
      const json = JSON.stringify(v);
      for (const c of s.undealt) expect(json).not.toContain(`"${c.id}"`);
      for (let o = 0; o < 4; o++) {
        for (const t of s.players[o].table) expect(json).not.toContain(`"${t.mystery!.id}"`);
        if (o !== seat) for (const c of s.players[o].hand) expect(json).not.toContain(`"${c.id}"`);
      }
    }
  });

  it('hard AI outperforms easy AI over many games', () => {
    // Seeded so the result is the same every run (an unseeded version could fail by chance and block a deploy).
    let seed = 2024;
    const r = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
    const rint = (n: number) => Math.floor(r() * n);
    let hardTotal = 0, easyTotal = 0;
    for (let g = 0; g < 12; g++) {
      const s = createGame({ endScore: 300 }, rint, g % 4);
      while (s.phase !== 'gameOver') {
        if (s.phase === 'handOver') { nextHand(s, rint); continue; }
        const seat = s.current;
        applyAction(s, seat, chooseAction(viewFor(s, seat), seat % 2 === 0 ? 'hard' : 'easy', r));
      }
      hardTotal += s.scores[0] + s.scores[2];
      easyTotal += s.scores[1] + s.scores[3];
    }
    expect(hardTotal).toBeLessThan(easyTotal);
  });
});

describe('log wording', () => {
  it('says when cards come from the table, and uses singular / "an" correctly', async () => {
    const { applyAction } = await import('../../src/shared/engine');
    const { scenario, cards } = await import('./helpers');
    const up = cards('8');
    const s = scenario({ pile: cards('9'), players: [{ hand: cards('4', '8'), faceUp: up, mystery: cards('3') }, {}, {}, {}] });
    applyAction(s, 0, { type: 'play', cardIds: [s.players[0].hand[1].id, up[0].id] });
    expect(s.log.at(-1)!.text).toBe('played 2 8s (1 from the table)');
    const t = scenario({ pile: cards('9'), players: [{ hand: cards('4'), faceUp: cards('8'), mystery: cards('3') }, {}, {}, {}] });
    applyAction(t, 0, { type: 'play', cardIds: [t.players[0].table[0].faceUp!.id] });
    expect(t.log.at(-1)!.text).toBe('played an 8 from the table');
    const c = scenario({ pile: cards('3'), players: [{ hand: cards('K', '4'), faceUp: [], mystery: [] }, {}, {}, {}] });
    applyAction(c, 0, { type: 'play', cardIds: [c.players[0].hand[0].id], collect: true });
    expect(c.log.find((e) => e.type === 'collect')!.text).toBe('played a King and collected 1 card');
  });
});
