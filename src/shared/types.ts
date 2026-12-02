// Shared types for the Swoop engine, server and client.

export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'JK';
export type Suit = 'S' | 'H' | 'D' | 'C' | 'X';

export interface Card {
  /** Opaque per-hand identifier. Assigned after shuffling so it never reveals the card's value. */
  id: string;
  rank: Rank;
  suit: Suit;
}

/**
 * 'superhard' plays out the rest of the hand before each move (src/shared/lookahead.ts), starting from
 * the "keep your low cards for later" heuristics in src/shared/ai.ts.
 * 'lookahead' is a retired name for the same thing (it was a secret level for a day); treat it as 'superhard'.
 */
export type Difficulty = 'easy' | 'medium' | 'hard' | 'superhard' | 'lookahead';

export interface GameSettings {
  /** Original rule: a single play may not push the matching run above four cards. */
  maxFourMatching: boolean;
  /** Original rule: after collecting the Pile, matching cards may be added. */
  allowAddAfterCollect: boolean;
  /** Original rule: a Mystery Card uncovered this turn may be played in the same turn. */
  allowNewMysterySameTurn: boolean;
  aiDifficulty: Difficulty;
  endScore: 100 | 200 | 300 | 500;
  /** Seconds, 0 = off. */
  turnTimer: 0 | 30 | 60 | 120;
  /** Seconds a disconnected player keeps their seat before the AI covers their turns. */
  graceSeconds: number;
  chatEnabled: boolean;
}

export const DEFAULT_SETTINGS: GameSettings = {
  maxFourMatching: true,
  allowAddAfterCollect: true,
  allowNewMysterySameTurn: false,
  aiDifficulty: 'medium',
  endScore: 300,
  turnTimer: 0,
  graceSeconds: 60,
  chatEnabled: true
};

export interface TableSlot {
  faceUp: Card | null;
  mystery: Card | null;
}

export interface PlayerState {
  hand: Card[];
  table: TableSlot[];
}

export type GameEventType = 'deal' | 'play' | 'swoop' | 'collect' | 'reveal' | 'add' | 'pass' | 'handEnd' | 'gameEnd';

export interface GameEvent {
  id: number;
  type: GameEventType;
  seat: number;
  cards?: Card[];
  /** For swoops: 'four' (four of a kind) or 'special' (10 / Joker). */
  swoopKind?: 'four' | 'special';
  collectedCount?: number;
  /** How many of the played cards came from the player's face-up table cards. */
  fromTable?: number;
  text: string;
}

export interface SeatStats {
  swoops: number;
  fourSwoops: number;
  specialSwoops: number;
  collections: number;
  largestCollect: number;
  handsWon: number;
}

export interface HandResult {
  handNumber: number;
  winner: number;
  penalties: number[];
  remaining: Card[][];
  totals: number[];
}

export interface GameResult {
  rankings: { seat: number; score: number; place: number }[];
  winner: number | null; // null = tie
  tie: boolean;
}

export interface GameState {
  gameId: string;
  settings: GameSettings;
  handNumber: number;
  dealer: number;
  current: number;
  phase: 'playing' | 'handOver' | 'gameOver';
  /** 'start' = opening action of a turn; 'addMatching' = optional follow-up after a collect / mystery reveal. */
  turnPhase: 'start' | 'addMatching';
  addRank: Rank | null;
  pile: Card[];
  removed: Card[];
  undealt: Card[];
  players: PlayerState[];
  scores: number[];
  /** Table slots (index) of the current player uncovered during this turn. */
  uncoveredThisTurn: number[];
  seq: number;
  eventSeq: number;
  log: GameEvent[];
  lastEvents: GameEvent[];
  handResult: HandResult | null;
  history: HandResult[];
  gameResult: GameResult | null;
  stats: SeatStats[];
}

export type Action =
  | { type: 'play'; cardIds: string[]; collect?: boolean }
  | { type: 'mystery'; slot: number }
  | { type: 'add'; cardIds: string[] }
  | { type: 'pass' };

/** What a single player (or spectator / AI) is allowed to see. */
export interface PlayerView {
  gameId: string;
  seat: number | null;
  settings: GameSettings;
  handNumber: number;
  dealer: number;
  current: number;
  phase: GameState['phase'];
  turnPhase: GameState['turnPhase'];
  addRank: Rank | null;
  pile: Card[];
  run: number;
  removedCount: number;
  undealtCount: number;
  /** Ranks of cards publicly removed by Swoops this hand (public knowledge for card tracking). */
  removedRanks: Rank[];
  players: {
    handCount: number;
    hand?: Card[];
    table: { faceUp: Card | null; hasMystery: boolean; mysteryAvailable: boolean }[];
    totalCards: number;
  }[];
  scores: number[];
  seq: number;
  log: GameEvent[];
  lastEvents: GameEvent[];
  handResult: HandResult | null;
  history: HandResult[];
  gameResult: GameResult | null;
  stats: SeatStats[];
}
