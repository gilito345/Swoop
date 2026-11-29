// Recording solo-game moves to improve the Super Hard AI (online games are recorded by the server).
// Records queue up on the phone and are uploaded in small batches; switching off "Help improve the AI" in
// Settings stops recording. See src/shared/training.ts for what a record holds.
import type { Action, GameState, PlayerView } from '../../shared/types';
import { handRecords, moveRecord, type HandRecord, type MoveRecord } from '../../shared/training';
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
  q.moves = q.moves.slice(-300);
  q.hands = q.hands.slice(-100);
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
/** Upload what's queued. Safe to call any time; does nothing offline or without a server. */
export async function flushTraining() {
  if (inFlight || !configured) return;
  const q = load();
  if (!q.moves.length && !q.hands.length) return;
  const moves = q.moves.slice(0, 100);
  const hands = q.hands.slice(0, 50);
  inFlight = true;
  try {
    const r = await callServer<{ ok: boolean }>({ op: 'log:upload', payload: { moves, hands } });
    if (r.ok) {
      const now = load();
      now.moves = now.moves.slice(moves.length);
      now.hands = now.hands.slice(hands.length);
      store(now);
    }
  } catch { /* try again later */ } finally { inFlight = false; }
}

/** Forget anything not yet uploaded (when the player switches recording off). */
export function clearTraining() {
  try { localStorage.removeItem(QUEUE); } catch { /* ignore */ }
}
