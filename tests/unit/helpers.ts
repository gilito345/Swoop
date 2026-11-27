import { createGame } from '../../src/shared/engine';
import type { Card, GameSettings, GameState, Rank } from '../../src/shared/types';

let n = 0;
export function card(rank: Rank): Card {
  return { id: `t${++n}`, rank, suit: rank === 'JK' ? 'X' : 'S' };
}
export function cards(...ranks: Rank[]): Card[] {
  return ranks.map(card);
}

/**
 * Build a deterministic state. Each player spec sets hand, face-up and mystery cards.
 * Unspecified table slots are empty. Undealt is irrelevant to rules, so it is cleared
 * (card-accounting tests use real deals instead).
 */
export function scenario(opts: {
  settings?: Partial<GameSettings>;
  current?: number;
  pile?: Card[];
  players: { hand?: Card[]; faceUp?: (Card | null)[]; mystery?: (Card | null)[] }[];
}): GameState {
  const s = createGame(opts.settings ?? {});
  s.players = [0, 1, 2, 3].map((i) => {
    const p = opts.players[i] ?? {};
    return {
      hand: p.hand ?? [card('5')],
      table: [0, 1, 2, 3].map((t) => ({ faceUp: p.faceUp?.[t] ?? null, mystery: p.mystery?.[t] ?? null }))
    };
  });
  s.pile = opts.pile ?? [];
  s.removed = [];
  s.undealt = [];
  s.current = opts.current ?? 0;
  s.turnPhase = 'start';
  s.addRank = null;
  s.uncoveredThisTurn = [];
  return s;
}

export const ids = (cs: Card[]) => cs.map((c) => c.id);
