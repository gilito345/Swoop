// Recording human moves to improve the Super Hard AI.
//
// For every move a human makes, we ask Super Hard what it would have done in the same position (its top choice,
// without the small random wobble it plays with) and note whether the human agreed. Disagreements also keep the
// position, so it can be replayed against future versions of the AI. Hand results are recorded separately, so
// "who is a good player" can be decided when analysing (won the hand, low points over several hands, ...).
import { candidates } from './ai';
import { classifyForView } from './engine';
import type { Action, GameState, PlayerView } from './types';

export interface MoveRecord {
  source: 'online' | 'solo';
  room?: string;
  game: string;
  hand: number;
  seat: number;
  /** Stable for the room (online) or the device (solo). */
  player: string;
  name: string;
  /** e.g. "play 7x2", "collect Kx1", "swoop 10x1", "mystery", "add 1", "pass". */
  human: string;
  ai: string;
  agreed: boolean;
  /** How much better Super Hard scored its own choice than the human's (0 when they agree; null if unknown). */
  gap: number | null;
  /** AI level of the game (easy / medium / hard / superhard / lookahead). */
  difficulty?: string;
  /** Disagreements only: the position as the player saw it, plus both actions, for replaying later. */
  data?: { view: PlayerView; humanAction: Action; aiAction: Action };
}

export interface HandRecord {
  source: 'online' | 'solo';
  room?: string;
  game: string;
  hand: number;
  seat: number;
  player: string;
  name: string;
  won: boolean;
  points: number;
  total: number;
  /** AI level of the game (easy / medium / hard / superhard / lookahead). */
  difficulty?: string;
  /** Set on the last hand of a game: final place (1-4). */
  place?: number;
  /** Set on the last hand of a game: the best opponent's final score minus this player's (positive = beat everyone by that much). */
  margin?: number;
}

/** A short description of an action from the player's point of view, matching the AI's candidate labels. */
export function describeAction(view: PlayerView, action: Action): string {
  if (action.type === 'pass') return 'pass';
  if (action.type === 'mystery') return 'mystery';
  const me = view.players[view.seat!];
  const mine = [...(me.hand ?? []), ...me.table.flatMap((t) => (t.faceUp ? [t.faceUp] : []))];
  const cards = action.cardIds.map((id) => mine.find((c) => c.id === id)).filter(Boolean);
  const rank = cards[0]?.rank ?? '?';
  const k = action.cardIds.length;
  if (action.type === 'add') return `add ${k}`;
  const kind = cards[0] ? classifyForView(view, cards[0].rank) : 'normal';
  return `${kind === 'collect' ? 'collect' : kind === 'swoopCard' ? 'swoop' : 'play'} ${rank}x${k}`;
}

const norm = (label: string) => label.replace(/^mystery \d+$/, 'mystery');

/** Compare a human's move with Super Hard's top choice in the same position (the view before the move). */
export function analyzeMove(view: PlayerView, action: Action): Pick<MoveRecord, 'human' | 'ai' | 'agreed' | 'gap'> & { aiAction: Action } | null {
  if (view.seat == null || view.phase !== 'playing' || view.current !== view.seat) return null;
  let cands;
  try { cands = candidates(view, 'superhard'); } catch { return null; }
  if (!cands.length) return null;
  const best = cands.reduce((a, b) => (b.score > a.score ? b : a));
  const human = describeAction(view, action);
  const ai = norm(best.label);
  const match = cands.find((c) => norm(c.label) === human);
  const agreed = ai === human;
  const gap = agreed ? 0 : match ? Math.round((best.score - match.score) * 10) / 10 : null;
  return { human, ai, agreed, gap, aiAction: best.action };
}

/** A view slimmed down for storage: the activity log, history and stats aren't needed to replay a decision. */
export function slimView(view: PlayerView): PlayerView {
  return { ...view, log: [], history: [], stats: [], handResult: null, gameResult: null } as PlayerView;
}

/** Build the move record (or null if this wasn't a decision Super Hard can be compared on). */
export function moveRecord(base: Pick<MoveRecord, 'source' | 'room' | 'game' | 'player' | 'name'>, view: PlayerView, action: Action): MoveRecord | null {
  const a = analyzeMove(view, action);
  if (!a) return null;
  return {
    ...base, hand: view.handNumber, seat: view.seat!, difficulty: view.settings?.aiDifficulty, human: a.human, ai: a.ai, agreed: a.agreed, gap: a.gap,
    ...(a.agreed ? {} : { data: { view: slimView(view), humanAction: action, aiAction: a.aiAction } })
  };
}

/** Hand results for the given seats, once a hand has just finished. */
export function handRecords(state: GameState, seats: { seat: number; player: string; name: string }[], base: Pick<HandRecord, 'source' | 'room'>): HandRecord[] {
  const r = state.handResult;
  if (!r) return [];
  return seats.map(({ seat, player, name }) => ({
    ...base, game: state.gameId, hand: r.handNumber, seat, player, name, difficulty: state.settings?.aiDifficulty,
    won: r.winner === seat, points: r.penalties[seat], total: r.totals[seat],
    ...(state.gameResult ? {
      place: state.gameResult.rankings.find((x) => x.seat === seat)?.place,
      margin: Math.min(...r.totals.filter((_, s) => s !== seat)) - r.totals[seat]
    } : {})
  }));
}

// ---------------------------------------------------------------- checking uploads (solo games)
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: unknown) => (Number.isFinite(v) ? Math.trunc(v as number) : 0);
const level = (v: unknown) => (['easy', 'medium', 'hard', 'superhard', 'lookahead'].includes(v as string) ? { difficulty: v as string } : {});

/** Validate and trim records sent by a phone. Anything malformed is dropped. */
export function cleanUpload(body: { moves?: unknown; hands?: unknown }): { moves: MoveRecord[]; hands: HandRecord[] } {
  const moves: MoveRecord[] = [];
  const hands: HandRecord[] = [];
  for (const m of (Array.isArray(body.moves) ? body.moves : []).slice(0, 100)) {
    if (!m || typeof m !== 'object') continue;
    const x = m as Record<string, unknown>;
    const data = x.data && JSON.stringify(x.data).length <= 12_000 ? x.data as MoveRecord['data'] : undefined;
    moves.push({
      source: 'solo', game: str(x.game, 40), hand: int(x.hand), seat: int(x.seat), player: str(x.player, 40), name: str(x.name, 24),
      ...level(x.difficulty), human: str(x.human, 40), ai: str(x.ai, 40), agreed: x.agreed === true, gap: Number.isFinite(x.gap) ? Number(x.gap) : null,
      ...(data ? { data } : {})
    });
  }
  for (const h of (Array.isArray(body.hands) ? body.hands : []).slice(0, 50)) {
    if (!h || typeof h !== 'object') continue;
    const x = h as Record<string, unknown>;
    hands.push({
      source: 'solo', game: str(x.game, 40), hand: int(x.hand), seat: int(x.seat), player: str(x.player, 40), name: str(x.name, 24),
      ...level(x.difficulty), won: x.won === true, points: int(x.points), total: int(x.total), ...(Number.isFinite(x.place) ? { place: int(x.place) } : {}), ...(Number.isFinite(x.margin) ? { margin: int(x.margin) } : {})
    });
  }
  return { moves, hands };
}

// ---------------------------------------------------------------- explanations ("why did you play that?")
/** A player's own explanation of a move Super Hard wouldn't have made. */
export interface NoteRecord {
  source: 'solo' | 'online';
  room?: string;
  game: string;
  hand: number;
  seat: number;
  player: string;
  name: string;
  difficulty?: string;
  human: string;
  ai: string;
  gap: number | null;
  note: string;
  data?: { view: PlayerView; humanAction: Action; aiAction: Action };
}

/** Validate and trim an explanation sent by a phone. Returns null if it's malformed or empty. */
export function cleanNote(x: unknown): NoteRecord | null {
  if (!x || typeof x !== 'object') return null;
  const n = x as Record<string, unknown>;
  const note = str(n.note, 1000).trim();
  if (!note) return null;
  const data = n.data && JSON.stringify(n.data).length <= 12_000 ? n.data as NoteRecord['data'] : undefined;
  return {
    source: n.source === 'online' ? 'online' : 'solo', ...(typeof n.room === 'string' ? { room: str(n.room, 12) } : {}),
    game: str(n.game, 40), hand: int(n.hand), seat: int(n.seat), player: str(n.player, 40), name: str(n.name, 24),
    ...level(n.difficulty), human: str(n.human, 40), ai: str(n.ai, 40), gap: Number.isFinite(n.gap) ? Number(n.gap) : null, note,
    ...(data ? { data } : {})
  };
}
