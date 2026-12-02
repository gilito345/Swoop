import type { GameSettings, GameState, PlayerView } from '../../shared/types';
import { DEFAULT_SETTINGS } from '../../shared/types';
import { detectLang, type Lang } from './i18n';

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...fallback, ...JSON.parse(v) } : fallback;
  } catch { return fallback; }
}
function readRaw<T>(key: string): T | null {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : null; } catch { return null; }
}
function write(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage full / private mode */ }
}

export type FeltColor = 'classic' | 'soft' | 'blue' | 'slate' | 'wine' | 'midnight';
export const FELTS: { id: FeltColor; name: string; swatch: string; theme: string }[] = [
  { id: 'classic', name: 'Classic', swatch: '#0f4d33', theme: '#0a3824' },
  { id: 'soft', name: 'Sage', swatch: '#2a4436', theme: '#21362b' },
  { id: 'blue', name: 'Navy', swatch: '#1a3a59', theme: '#132c45' },
  { id: 'slate', name: 'Slate', swatch: '#30353c', theme: '#25292f' },
  { id: 'wine', name: 'Wine', swatch: '#4a1f2a', theme: '#391820' },
  { id: 'midnight', name: 'Midnight', swatch: '#15171a', theme: '#0e1012' }
];
export type AnimSpeed = 'off' | 'fast' | 'normal' | 'slow';
export interface Prefs {
  name: string;
  avatar: string;
  sound: boolean;
  animSpeed: AnimSpeed;
  showChat: boolean;
  mutedPlayers: string[];
  soloSettings: GameSettings;
  sortMode: 'rank' | 'points' | 'none';
  /** The tutorial has been offered before the first solo game (offered only once). */
  tutorialOffered: boolean;
  /** Colour-blind mode: adds shape cues (dashed / star / double ring) to the colour hints. */
  colorBlind: boolean;
  felt: FeltColor;
  /** Tone card faces down to a soft grey. 'auto' follows the phone's dark mode. */
  dimCards: 'off' | 'on' | 'auto';
  /** App language. Defaults to the phone's language on the first visit. */
  lang: Lang;
  /** Record my moves (with my name) to help improve the Super Hard AI. Settings → Help improve the AI. */
  shareMoves: boolean;
}
export const DEFAULT_PREFS: Prefs = {
  name: '', avatar: '🦊', sound: true, animSpeed: 'normal', showChat: true, mutedPlayers: [],
  soloSettings: DEFAULT_SETTINGS, sortMode: 'rank', tutorialOffered: false, colorBlind: false, felt: 'classic', dimCards: 'off', lang: detectLang(), shareMoves: true
};
export const loadPrefs = () => {
  const p = read<Prefs>('swoop.prefs', DEFAULT_PREFS);
  p.soloSettings = { ...DEFAULT_SETTINGS, ...p.soloSettings };
  if (p.soloSettings.aiDifficulty === 'lookahead') p.soloSettings.aiDifficulty = 'superhard'; // retired secret level
  return p;
};
export const savePrefs = (p: Prefs) => write('swoop.prefs', p);

export interface Stats {
  gamesPlayed: number; gamesWon: number; mpGamesPlayed: number; mpGamesWon: number;
  handsPlayed: number; handsWon: number; totalSwoops: number; fourSwoops: number; specialSwoops: number;
  pileCollections: number; largestPile: number; totalPenalty: number; lowestFinal: number | null;
}
export const EMPTY_STATS: Stats = {
  gamesPlayed: 0, gamesWon: 0, mpGamesPlayed: 0, mpGamesWon: 0, handsPlayed: 0, handsWon: 0, totalSwoops: 0,
  fourSwoops: 0, specialSwoops: 0, pileCollections: 0, largestPile: 0, totalPenalty: 0, lowestFinal: null
};
export const loadStats = () => read<Stats>('swoop.stats', EMPTY_STATS);
export const saveStats = (s: Stats) => write('swoop.stats', s);

/** Record finished hands / games for the local player exactly once each. */
export function recordProgress(view: PlayerView, key: string, multiplayer: boolean) {
  const seat = view.seat;
  if (seat == null) return;
  const done = readRaw<string[]>('swoop.recorded') ?? [];
  const stats = loadStats();
  let changed = false;
  for (const h of view.history) {
    const k = `${key}:h${h.handNumber}`;
    if (done.includes(k)) continue;
    done.push(k); changed = true;
    stats.handsPlayed++;
    if (h.winner === seat) stats.handsWon++;
    stats.totalPenalty += h.penalties[seat];
  }
  if (view.gameResult) {
    const k = `${key}:game`;
    if (!done.includes(k)) {
      done.push(k); changed = true;
      const st = view.stats[seat];
      const won = view.gameResult.winner === seat;
      stats.gamesPlayed++; if (won) stats.gamesWon++;
      if (multiplayer) { stats.mpGamesPlayed++; if (won) stats.mpGamesWon++; }
      stats.totalSwoops += st.swoops; stats.fourSwoops += st.fourSwoops; stats.specialSwoops += st.specialSwoops;
      stats.pileCollections += st.collections; stats.largestPile = Math.max(stats.largestPile, st.largestCollect);
      const final = view.scores[seat];
      stats.lowestFinal = stats.lowestFinal == null ? final : Math.min(stats.lowestFinal, final);
    }
  }
  if (changed) { saveStats(stats); write('swoop.recorded', done.slice(-400)); }
}

export interface SoloSave { id: string; state: GameState; names: string[]; savedAt: number }
export const loadSolo = () => {
  const s = readRaw<SoloSave>('swoop.solo');
  if (s?.state?.settings?.aiDifficulty === 'lookahead') s.state.settings.aiDifficulty = 'superhard'; // retired secret level
  return s;
};
export const saveSolo = (s: SoloSave) => write('swoop.solo', s);
export const clearSolo = () => { try { localStorage.removeItem('swoop.solo'); } catch { /* ignore */ } };

export interface MpSession { code: string; token: string; at: number }
export const loadSession = () => readRaw<MpSession>('swoop.session');
export const saveSession = (s: MpSession) => write('swoop.session', s);
export const clearSession = () => { try { localStorage.removeItem('swoop.session'); } catch { /* ignore */ } };
