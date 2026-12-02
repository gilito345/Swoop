// Recording solo-game moves to improve the Super Hard AI (online games are recorded by the server).
// Records queue up on the phone and are uploaded in small batches; switching off "Help improve the AI" in
// Settings stops recording. See src/shared/training.ts for what a record holds.
import type { Action, GameState, PlayerView } from '../../shared/types';
import { analyzeMove, handRecords, moveRecord, slimView, type HandRecord, type MoveRecord } from '../../shared/training';
import { loadPrefs } from './storage';
import { callServer, configured } from './supabase';

const QUEUE = 'swoop.trainq';
const DEVICE = 'swoop.device';

function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE);
    if (!id) { id = `d-${Math.random().toString(36).slice(2, 12)}`; localStorage.setItem(DEVICE, id); }
    return id;
  } catch { return 'd-unknown'; }
}

type Queue = { moves: MoveRecord[]; hands: HandRecord[] };
function load(): Queue {
  try { const q = JSON.parse(localStorage.getItem(QUEUE) ?? ''); if (q && Array.isArray(q.moves) && Array.isArray(q.hands)) return q; } catch { /* empty */ }
  return { moves: [], hands: [] };
}
function store(q: Queue) {
  // Keep the queue small if uploads keep failing (offline, or no server on this site).
  q.moves = q.moves.slice(-600);
  q.hands = q.hands.slice(-200);
  try { localStorage.setItem(QUEUE, JSON.stringify(q)); } catch { /* storage full */ }
}

const enabled = () => loadPrefs().shareMoves !== false;
const who = () => ({ source: 'solo' as const, player: deviceId(), name: loadPrefs().name.trim() || 'You' });

/** Call with the view from before the move. */
export function recordSoloMove(view: PlayerView, action: Action) {
  if (!enabled()) return;
  let rec: MoveRecord | null = null;
  try { rec = moveRecord({ ...who(), game: view.gameId }, view, action); } catch { rec = null; }
  if (!rec) return;
  const q = load();
  q.moves.push(rec);
  store(q);
  if (q.moves.length >= 25) void flushTraining();
}

/** Call when a hand has just ended (seat 0 is the human in solo games). */
export function recordSoloHand(state: GameState) {
  if (!enabled()) return;
  const { player, name } = who();
  const q = load();
  q.hands.push(...handRecords(state, [{ seat: 0, player, name }], { source: 'solo' }));
  store(q);
  void flushTraining();
}

let inFlight = false;
let retryAfter = 0;
const BATCH_BYTES = 60_000;

/** Take records from the front of the queue until the batch would pass the size budget or count (at least one). */
function batch<T>(items: T[], budget: number, max: number): T[] {
  const out: T[] = [];
  let used = 0;
  for (const it of items) {
    const n = JSON.stringify(it).length + 1;
    if (out.length >= max || (out.length && used + n > budget)) break;
    out.push(it);
    used += n;
  }
  return out;
}

/** Upload what's queued, a batch at a time. Safe to call any time; does nothing offline or without a server. */
export async function flushTraining() {
  if (inFlight || !configured || Date.now() < retryAfter) return;
  inFlight = true;
  try {
    for (let round = 0; round < 10; round++) {
      const q = load();
      if (!q.moves.length && !q.hands.length) break;
      const hands = batch(q.hands, 10_000, 50); // the server takes at most 50 hands and 100 moves per upload
      const moves = batch(q.moves, BATCH_BYTES - JSON.stringify(hands).length, 100);
      const r = await callServer<{ ok: boolean }>({ op: 'log:upload', payload: { moves, hands } });
      if (!r.ok) { retryAfter = Date.now() + 60_000; break; } // try again in a minute, not on every move
      const now = load();
      now.moves = now.moves.slice(moves.length);
      now.hands = now.hands.slice(hands.length);
      store(now);
    }
  } catch { retryAfter = Date.now() + 60_000; } finally { inFlight = false; }
}

/** Forget anything not yet uploaded (when the player switches recording off). */
export function clearTraining() {
  try { localStorage.removeItem(QUEUE); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- "why did you play that?"
/** Players asked to explain surprising moves (lower case). */
const ASK_NAMES: string[] = []; // was ['gilito']; turned off Dec 1 2026 (add a name back to turn it on)
/** Only ask when Super Hard liked its own move at least this much more (its own scale; 0 = every disagreement). */
export const ASK_GAP = 0;

export type Surprise = { view: PlayerView; action: Action; human: string; ai: string; gap: number | null; aiAction: Action };

/** If this move (made from `view`) should prompt an explanation, the details; otherwise null. */
export function surprisingMove(view: PlayerView, action: Action, name: string): Surprise | null {
  if (!enabled() || !ASK_NAMES.includes(name.trim().toLowerCase())) return null;
  const d = view.settings?.aiDifficulty;
  if (d !== 'superhard' && d !== 'lookahead') return null;
  let a;
  try { a = analyzeMove(view, action); } catch { a = null; }
  if (!a || a.agreed || (a.gap !== null && a.gap < ASK_GAP)) return null;
  // Don't ask about moves that come to the same thing: a tie (10 vs Joker), or Swooping with one 10 or
  // Joker vs several (you go again after a Swoop, so you can play the next one then).
  if (a.gap !== null && a.gap < 1) return null;
  if (a.human.startsWith('swoop') && a.ai.startsWith('swoop')) return null;
  return { view, action, human: a.human, ai: a.ai, gap: a.gap, aiAction: a.aiAction };
}

/** Send an explanation (best effort). */
export async function sendNote(s: Surprise, note: string, who2: { source: 'solo' | 'online'; player?: string; name: string }): Promise<boolean> {
  if (!configured) return false;
  try {
    const r = await callServer<{ ok: boolean }>({ op: 'log:note', payload: {
      source: who2.source, game: s.view.gameId, hand: s.view.handNumber, seat: s.view.seat, player: who2.player ?? deviceId(), name: who2.name,
      difficulty: s.view.settings?.aiDifficulty, human: s.human, ai: s.ai, gap: s.gap, note,
      data: { view: slimView(s.view), humanAction: s.action, aiAction: s.aiAction }
    } });
    return !!r?.ok;
  } catch { return false; }
}

const WORDS = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const NAMES: Record<string, string> = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King', JK: 'Joker' };
/** "collect Kx1" → "collect the Pile with a King". */
export function prettyMove(label: string): string {
  const [kind, rest = ''] = label.split(' ');
  if (kind === 'mystery') return 'flip a Mystery Card';
  if (kind === 'pass') return 'end the turn';
  if (kind === 'add') return `add ${rest} more`;
  const [rank, k] = rest.split('x');
  const n = Number(k) || 1;
  const name = NAMES[rank] ?? rank;
  const cards = n === 1 ? `${WORDS[1]}${/^[AE8]/.test(name) ? 'n' : ''} ${name}` : `${WORDS[n] ?? n} ${name}s`;
  if (kind === 'collect') return `collect the Pile with ${cards}`;
  if (kind === 'swoop') return `Swoop with ${cards}`;
  return `play ${cards}`;
}
