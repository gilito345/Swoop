// Swoop rules engine. Pure functions over GameState; the server is the only authority in multiplayer.
import {
  Action, Card, DEFAULT_SETTINGS, GameEvent, GameSettings, GameState, PlayerState, PlayerView, Rank, SeatStats, Suit
} from './types.js';

export const RANKS: Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const TOTAL_CARDS = 108;
export const HAND_SIZE = 11;
export const TABLE_SLOTS = 4;

export class EngineError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export type RandInt = (maxExclusive: number) => number;

export const mathRand: RandInt = (n) => Math.floor(Math.random() * n);

export function isSwoopCard(rank: Rank): boolean {
  return rank === '10' || rank === 'JK';
}

/** Ordering for "higher / lower" comparisons. Aces low, Kings high; 10s and Jokers are special. */
export function rankOrder(rank: Rank): number {
  switch (rank) {
    case 'A': return 1;
    case 'J': return 11;
    case 'Q': return 12;
    case 'K': return 13;
    case '10': case 'JK': return 100;
    default: return Number(rank);
  }
}

export function cardPoints(rank: Rank): number {
  if (rank === '10' || rank === 'JK') return 50;
  if (rank === 'J' || rank === 'Q' || rank === 'K') return 10;
  if (rank === 'A') return 1;
  return Number(rank);
}

export function sumPoints(cards: Card[]): number {
  return cards.reduce((s, c) => s + cardPoints(c.rank), 0);
}

export function buildDeck(): Omit<Card, 'id'>[] {
  const suits: Suit[] = ['S', 'H', 'D', 'C'];
  const cards: Omit<Card, 'id'>[] = [];
  for (let d = 0; d < 2; d++) {
    for (const suit of suits) for (const rank of RANKS) cards.push({ rank, suit });
    cards.push({ rank: 'JK', suit: 'X' }, { rank: 'JK', suit: 'X' });
  }
  return cards;
}

export function shuffle<T>(arr: T[], rand: RandInt): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Shuffle and assign opaque ids (random per hand) so ids never leak card values. */
export function shuffledDeck(rand: RandInt): Card[] {
  const shuffled = shuffle(buildDeck(), rand);
  const idOrder = shuffle(shuffled.map((_, i) => i), rand);
  const tag = rand(46656).toString(36).padStart(3, '0'); // per-hand tag keeps ids unique across hands
  return shuffled.map((c, i) => ({ ...c, id: `c${tag}${idOrder[i].toString(36).padStart(2, '0')}` }));
}

function emptyStats(): SeatStats {
  return { swoops: 0, fourSwoops: 0, specialSwoops: 0, collections: 0, largestCollect: 0, handsWon: 0 };
}

export function createGame(settings: Partial<GameSettings> = {}, rand: RandInt = mathRand, dealer = 0): GameState {
  const state: GameState = {
    gameId: Array.from({ length: 8 }, () => rand(36).toString(36)).join(''),
    settings: { ...DEFAULT_SETTINGS, ...settings },
    handNumber: 0,
    dealer: (dealer + 3) % 4, // startHand rotates first
    current: 0,
    phase: 'playing',
    turnPhase: 'start',
    addRank: null,
    pile: [],
    removed: [],
    undealt: [],
    players: [],
    scores: [0, 0, 0, 0],
    uncoveredThisTurn: [],
    seq: 0,
    eventSeq: 0,
    log: [],
    lastEvents: [],
    handResult: null,
    history: [],
    gameResult: null,
    stats: [0, 1, 2, 3].map(emptyStats)
  };
  startHand(state, rand);
  return state;
}

/** Begin a new hand: rotate dealer, shuffle, deal 19 cards per player (4 mystery, 4 face-up, 11 hand). */
export function startHand(state: GameState, rand: RandInt = mathRand): void {
  if (state.phase === 'gameOver') throw new EngineError('game_over', 'The game is over.');
  state.dealer = (state.dealer + 1) % 4;
  state.handNumber += 1;
  const deck = shuffledDeck(rand);
  state.players = [];
  for (let p = 0; p < 4; p++) {
    const dealt = deck.splice(0, 19);
    const table = [0, 1, 2, 3].map((i) => ({ mystery: dealt[i], faceUp: dealt[4 + i] }));
    state.players.push({ hand: dealt.slice(8), table });
  }
  state.undealt = deck; // 32 cards
  state.pile = [];
  state.removed = [];
  state.current = (state.dealer + 1) % 4;
  state.turnPhase = 'start';
  state.addRank = null;
  state.uncoveredThisTurn = [];
  state.phase = 'playing';
  state.handResult = null;
  state.lastEvents = [];
  state.seq += 1;
  emit(state, { type: 'deal', seat: state.dealer, text: `Hand ${state.handNumber}: dealt by seat ${state.dealer + 1}` });
}

function emit(state: GameState, e: Omit<GameEvent, 'id'>): GameEvent {
  const ev: GameEvent = { ...e, id: ++state.eventSeq };
  state.log.push(ev);
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
  state.lastEvents.push(ev);
  return ev;
}

/** Number of consecutive cards of the same rank at the top of the pile. */
export function topRun(pile: Card[]): number {
  if (!pile.length) return 0;
  const r = pile[pile.length - 1].rank;
  let n = 0;
  for (let i = pile.length - 1; i >= 0 && pile[i].rank === r; i--) n++;
  return n;
}

export function cardsOwned(p: PlayerState): number {
  return p.hand.length + p.table.reduce((s, t) => s + (t.faceUp ? 1 : 0) + (t.mystery ? 1 : 0), 0);
}

export function mysteryAvailable(state: GameState, seat: number, slot: number): boolean {
  const t = state.players[seat].table[slot];
  if (!t || t.faceUp || !t.mystery) return false;
  if (seat === state.current && !state.settings.allowNewMysterySameTurn && state.uncoveredThisTurn.includes(slot)) return false;
  return true;
}

/** Locate the given card ids in the player's hand / face-up table cards. Throws if any are not playable. */
function takeCards(state: GameState, seat: number, ids: string[], dryRun: boolean): Card[] {
  if (!Array.isArray(ids) || ids.length === 0) throw new EngineError('no_cards', 'Select at least one card.');
  if (new Set(ids).size !== ids.length) throw new EngineError('duplicate_card', 'Duplicate card selected.');
  const p = state.players[seat];
  const found: { card: Card; where: 'hand' | number }[] = [];
  for (const id of ids) {
    const hi = p.hand.findIndex((c) => c.id === id);
    if (hi >= 0) { found.push({ card: p.hand[hi], where: 'hand' }); continue; }
    const ti = p.table.findIndex((t) => t.faceUp?.id === id);
    if (ti >= 0) { found.push({ card: p.table[ti].faceUp!, where: ti }); continue; }
    throw new EngineError('not_your_card', 'That card is not available to you.');
  }
  const rank = found[0].card.rank;
  if (!found.every((f) => f.card.rank === rank)) throw new EngineError('mixed_ranks', 'All selected cards must share a rank.');
  if (!dryRun) {
    const idSet = new Set(ids);
    p.hand = p.hand.filter((c) => !idSet.has(c.id));
    for (const f of found) {
      if (f.where !== 'hand') {
        p.table[f.where].faceUp = null;
        if (p.table[f.where].mystery && !state.uncoveredThisTurn.includes(f.where)) state.uncoveredThisTurn.push(f.where);
      }
    }
  }
  return found.map((f) => f.card);
}

function hasRankAvailable(state: GameState, seat: number, rank: Rank): boolean {
  const p = state.players[seat];
  return p.hand.some((c) => c.rank === rank) || p.table.some((t) => t.faceUp?.rank === rank);
}

function doSwoop(state: GameState, seat: number, kind: 'four' | 'special', trigger: Card[]): void {
  const cleared = state.pile.length;
  state.removed.push(...state.pile);
  state.pile = [];
  const st = state.stats[seat];
  st.swoops++;
  if (kind === 'four') st.fourSwoops++; else st.specialSwoops++;
  emit(state, {
    type: 'swoop', seat, swoopKind: kind, cards: trigger, collectedCount: cleared,
    text: (kind === 'four' ? `SWOOP! Four ${rankName(trigger[0].rank)}s` : `SWOOP! ${rankName(trigger[0].rank)}`)
      + (cleared ? ` cleared ${plural(cleared, 'card')}` : ' on an empty pile')
  });
  // Same player gets another turn and may start the new pile with anything.
  state.turnPhase = 'start';
  state.addRank = null;
}

function collectPile(state: GameState, seat: number): number {
  const n = state.pile.length;
  state.players[seat].hand.push(...state.pile);
  state.pile = [];
  const st = state.stats[seat];
  st.collections++;
  st.largestCollect = Math.max(st.largestCollect, n);
  return n;
}

export function rankName(r: Rank): string {
  return ({ A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King', JK: 'Joker' } as Record<string, string>)[r] ?? r;
}

function advance(state: GameState): void {
  state.current = (state.current + 1) % 4;
  state.turnPhase = 'start';
  state.addRank = null;
  state.uncoveredThisTurn = [];
}

/** After resolving a play: check for the hand ending, otherwise continue. Returns true if hand ended. */
function checkHandEnd(state: GameState, seat: number): boolean {
  if (cardsOwned(state.players[seat]) > 0) return false;
  endHand(state, seat);
  return true;
}

function endHand(state: GameState, winner: number): void {
  const penalties = state.players.map((p, i) => {
    if (i === winner) return 0;
    return sumPoints(p.hand) + p.table.reduce((s, t) => s + (t.faceUp ? cardPoints(t.faceUp.rank) : 0) + (t.mystery ? cardPoints(t.mystery.rank) : 0), 0);
  });
  const remaining = state.players.map((p) => [
    ...p.hand,
    ...p.table.flatMap((t) => [t.faceUp, t.mystery].filter(Boolean) as Card[])
  ]);
  state.scores = state.scores.map((s, i) => s + penalties[i]);
  state.stats[winner].handsWon++;
  state.handResult = { handNumber: state.handNumber, winner, penalties, remaining, totals: state.scores.slice() };
  state.history.push(state.handResult);
  emit(state, { type: 'handEnd', seat: winner, text: `Seat ${winner + 1} wins hand ${state.handNumber}` });
  if (state.scores.some((s) => s >= state.settings.endScore)) {
    const sorted = [0, 1, 2, 3].map((seat) => ({ seat, score: state.scores[seat] })).sort((a, b) => a.score - b.score);
    const rankings = sorted.map((r) => ({ ...r, place: sorted.findIndex((x) => x.score === r.score) + 1 }));
    const tie = sorted[0].score === sorted[1].score;
    state.gameResult = { rankings, tie, winner: tie ? null : sorted[0].seat };
    state.phase = 'gameOver';
    emit(state, { type: 'gameEnd', seat: sorted[0].seat, text: tie ? 'Game over - tied for lowest score!' : `Game over - seat ${sorted[0].seat + 1} wins` });
  } else {
    state.phase = 'handOver';
  }
}

/** Placing cards on the pile (non-swoop-card plays). Handles four-of-a-kind and max-four rule. */
function placeOnPile(state: GameState, seat: number, cards: Card[]): 'swoop' | 'placed' {
  state.pile.push(...cards);
  if (topRun(state.pile) >= 4) {
    doSwoop(state, seat, 'four', cards);
    return 'swoop';
  }
  return 'placed';
}

function checkMaxFour(state: GameState, cards: Card[]): void {
  if (!state.settings.maxFourMatching) return;
  const top = state.pile[state.pile.length - 1];
  const run = top && top.rank === cards[0].rank ? topRun(state.pile) : 0;
  if (run + cards.length > 4) throw new EngineError('max_four', 'No more than four matching cards may be played together.');
}

export type PlayKind = 'normal' | 'collect' | 'swoopCard';

/** Classify a set of cards for the current pile without mutating anything. */
export function classifyPlay(state: GameState, rank: Rank): PlayKind {
  if (isSwoopCard(rank)) return 'swoopCard';
  const top = state.pile[state.pile.length - 1];
  if (!top || rankOrder(rank) <= rankOrder(top.rank)) return 'normal';
  return 'collect';
}

export function validateAction(state: GameState, seat: number, action: Action): void {
  const clone = structuredClone(state);
  applyAction(clone, seat, action);
}

/** Apply an action for a seat. Mutates state. Throws EngineError on invalid moves. */
export function applyAction(state: GameState, seat: number, action: Action): void {
  if (state.phase !== 'playing') throw new EngineError('not_playing', 'The hand is not in progress.');
  if (seat !== state.current) throw new EngineError('not_your_turn', 'It is not your turn.');
  if (!action || typeof action !== 'object') throw new EngineError('bad_action', 'Invalid action.');
  state.lastEvents = [];

  switch (action.type) {
    case 'play': {
      if (state.turnPhase !== 'start') throw new EngineError('wrong_phase', 'Add matching cards or end your turn.');
      const preview = takeCards(state, seat, action.cardIds, true);
      const rank = preview[0].rank;
      const kind = classifyPlay(state, rank);
      const fromTable = countFromTable(state, seat, action.cardIds);
      if (kind === 'swoopCard') {
        const cards = takeCards(state, seat, action.cardIds, false);
        state.removed.push(...cards);
        emit(state, { type: 'play', seat, cards, fromTable, text: `played ${describe(cards, fromTable)}` });
        doSwoop(state, seat, 'special', cards);
        checkHandEnd(state, seat);
        break;
      }
      if (kind === 'normal') {
        checkMaxFour(state, preview);
        const cards = takeCards(state, seat, action.cardIds, false);
        emit(state, { type: 'play', seat, cards, fromTable, text: `played ${describe(cards, fromTable)}` });
        const r = placeOnPile(state, seat, cards);
        if (checkHandEnd(state, seat)) break;
        if (r === 'placed') advance(state);
        break;
      }
      // Higher card: must explicitly confirm collecting the pile.
      if (!action.collect) throw new EngineError('confirm_collect', 'This play is higher than the pile - confirm collecting the pile.');
      if (state.settings.maxFourMatching && preview.length > 4) throw new EngineError('max_four', 'No more than four matching cards may be played together.');
      const cards = takeCards(state, seat, action.cardIds, false);
      const n = collectPile(state, seat);
      emit(state, { type: 'collect', seat, cards, collectedCount: n, fromTable, text: `played ${describe(cards, fromTable)} and collected ${plural(n, 'card')}` });
      afterNewPileStart(state, seat, cards, true);
      break;
    }
    case 'mystery': {
      if (state.turnPhase !== 'start') throw new EngineError('wrong_phase', 'Mystery Cards may only be played at the start of a turn.');
      const slot = action.slot;
      if (!Number.isInteger(slot) || slot < 0 || slot >= TABLE_SLOTS) throw new EngineError('bad_slot', 'Invalid slot.');
      if (!mysteryAvailable(state, seat, slot)) throw new EngineError('mystery_unavailable', 'That Mystery Card is not available.');
      const card = state.players[seat].table[slot].mystery!;
      state.players[seat].table[slot].mystery = null;
      emit(state, { type: 'reveal', seat, cards: [card], text: `revealed a Mystery ${rankName(card.rank)}` });
      if (isSwoopCard(card.rank)) {
        state.removed.push(card);
        doSwoop(state, seat, 'special', [card]);
        checkHandEnd(state, seat);
        break;
      }
      const top = state.pile[state.pile.length - 1];
      if (!top || rankOrder(card.rank) <= rankOrder(top.rank)) {
        const r = placeOnPile(state, seat, [card]);
        if (checkHandEnd(state, seat)) break;
        if (r === 'swoop') break;
        enterAddOrAdvance(state, seat, card.rank);
      } else {
        const n = collectPile(state, seat);
        emit(state, { type: 'collect', seat, cards: [card], collectedCount: n, text: `Mystery card was higher - collected ${plural(n, 'card')}` });
        afterNewPileStart(state, seat, [card], false);
      }
      break;
    }
    case 'add': {
      if (state.turnPhase !== 'addMatching' || !state.addRank) throw new EngineError('wrong_phase', 'You cannot add cards now.');
      const preview = takeCards(state, seat, action.cardIds, true);
      if (preview[0].rank !== state.addRank) throw new EngineError('wrong_rank', `Only ${rankName(state.addRank)}s can be added.`);
      checkMaxFour(state, preview);
      const fromTable = countFromTable(state, seat, action.cardIds);
      const cards = takeCards(state, seat, action.cardIds, false);
      emit(state, { type: 'add', seat, cards, fromTable, text: `added ${describe(cards, fromTable)}` });
      const r = placeOnPile(state, seat, cards);
      if (checkHandEnd(state, seat)) break;
      if (r === 'placed') advance(state);
      break;
    }
    case 'pass': {
      if (state.turnPhase !== 'addMatching') throw new EngineError('wrong_phase', 'You must play a card.');
      emit(state, { type: 'pass', seat, text: 'ended their turn' });
      advance(state);
      break;
    }
    default:
      throw new EngineError('bad_action', 'Unknown action.');
  }
  // A bonus turn (after a Swoop) where the only remaining cards are Mystery Cards uncovered this
  // turn (blocked by the default rule) cannot be played: the bonus turn passes.
  if (state.phase === 'playing' && state.current === seat && state.turnPhase === 'start' && !hasLegalStart(state, seat)) {
    emit(state, { type: 'pass', seat, text: 'has no playable cards this turn' });
    advance(state);
  }
  state.seq += 1;
}

export function hasLegalStart(state: GameState, seat: number): boolean {
  const p = state.players[seat];
  if (p.hand.length || p.table.some((t) => t.faceUp)) return true;
  return p.table.some((_, i) => mysteryAvailable(state, seat, i));
}

/** After a collect: the played card(s) start the new pile; maybe a swoop, maybe add-matching phase. */
function afterNewPileStart(state: GameState, seat: number, cards: Card[], fromCollectPlay: boolean): void {
  state.pile = [...cards];
  if (topRun(state.pile) >= 4) {
    doSwoop(state, seat, 'four', cards);
    checkHandEnd(state, seat);
    return;
  }
  if (checkHandEnd(state, seat)) return;
  if (state.settings.allowAddAfterCollect) enterAddOrAdvance(state, seat, cards[0].rank);
  else advance(state);
  void fromCollectPlay;
}

function enterAddOrAdvance(state: GameState, seat: number, rank: Rank): void {
  const room = state.settings.maxFourMatching ? 4 - topRun(state.pile) : Infinity;
  if (room > 0 && hasRankAvailable(state, seat, rank)) {
    state.turnPhase = 'addMatching';
    state.addRank = rank;
  } else {
    advance(state);
  }
}

function describe(cards: Card[], fromTable = 0): string {
  const name = rankName(cards[0].rank);
  const what = cards.length === 1 ? `${/^[A8]/.test(name) ? 'an' : 'a'} ${name}` : `${cards.length} ${name}s`;
  if (!fromTable) return what;
  if (fromTable === cards.length) return `${what} from the table`;
  return `${what} (${fromTable} from the table)`;
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** How many of these card ids are this seat's face-up table cards (checked before the cards are taken). */
function countFromTable(state: GameState, seat: number, ids: string[]): number {
  const p = state.players[seat];
  return ids.filter((id) => p.table.some((t) => t.faceUp?.id === id)).length;
}

/** Continue to the next hand (after handOver). */
export function nextHand(state: GameState, rand: RandInt = mathRand): void {
  if (state.phase !== 'handOver') throw new EngineError('not_hand_over', 'The hand is still in progress.');
  startHand(state, rand);
}

/** Every one of the 108 cards must be in exactly one place. */
export function cardAccounting(state: GameState): { total: number; unique: number } {
  const all: Card[] = [...state.pile, ...state.removed, ...state.undealt];
  for (const p of state.players) {
    all.push(...p.hand);
    for (const t of p.table) { if (t.faceUp) all.push(t.faceUp); if (t.mystery) all.push(t.mystery); }
  }
  return { total: all.length, unique: new Set(all.map((c) => c.id)).size };
}

/** Build the view for one seat. Never includes other players' hands, mystery values or undealt cards. */
export function viewFor(state: GameState, seat: number | null): PlayerView {
  const handOver = state.phase !== 'playing';
  return {
    gameId: state.gameId,
    seat,
    settings: state.settings,
    handNumber: state.handNumber,
    dealer: state.dealer,
    current: state.current,
    phase: state.phase,
    turnPhase: state.turnPhase,
    addRank: state.addRank,
    pile: state.pile.slice(),
    run: topRun(state.pile),
    removedCount: state.removed.length,
    undealtCount: state.undealt.length,
    removedRanks: state.removed.map((c) => c.rank),
    players: state.players.map((p, i) => ({
      handCount: p.hand.length,
      hand: i === seat ? p.hand.slice() : undefined,
      table: p.table.map((t, slot) => ({
        faceUp: t.faceUp,
        hasMystery: !!t.mystery,
        mysteryAvailable: !handOver && mysteryAvailable(state, i, slot)
      })),
      totalCards: cardsOwned(p)
    })),
    scores: state.scores.slice(),
    seq: state.seq,
    log: state.log.slice(-60),
    lastEvents: state.lastEvents.slice(),
    handResult: state.handResult,
    history: state.history,
    gameResult: state.gameResult,
    stats: state.stats
  };
}

/** Classify for a view (client / AI side). */
export function classifyForView(view: PlayerView, rank: Rank): PlayKind {
  if (isSwoopCard(rank)) return 'swoopCard';
  const top = view.pile[view.pile.length - 1];
  if (!top || rankOrder(rank) <= rankOrder(top.rank)) return 'normal';
  return 'collect';
}
