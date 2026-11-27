import type { Action, Difficulty, GameSettings, PlayerView } from './types.js';

export type RoomPhase = 'lobby' | 'playing' | 'handOver' | 'gameOver';

export interface SeatView {
  kind: 'human' | 'ai' | 'empty';
  name: string;
  avatar: string;
  /** Public player id (not the secret session token). */
  playerId?: string;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
  /** Human seat currently played by the AI (host replaced a disconnected player, or grace expired). */
  aiControlled: boolean;
  difficulty?: Difficulty;
  chatMuted: boolean;
}

export interface RoomView {
  code: string;
  phase: RoomPhase;
  seats: SeatView[];
  settings: GameSettings;
  you: { playerId: string; seat: number; isHost: boolean };
  game: PlayerView | null;
  turnDeadline: number | null;
  readyNext: boolean[];
  rematchVotes: boolean[];
  serverTime: number;
  /** Room version; increases with every saved change. */
  version?: number;
  /** Server time when the next automatic step (AI move, timer) is due; clients ask the server to tick then. */
  dueAt?: number | null;
}

export interface ChatMessage {
  id: string;
  seat: number;
  name: string;
  kind: 'text' | 'quick' | 'reaction' | 'system';
  text: string;
  ts: number;
}

export const QUICK_MESSAGES = ['Nice Swoop!', 'Your turn!', 'Well played!', 'That was lucky!', 'Oh no!', 'Good game!'];
export const REACTIONS = ['👏', '😂', '😮', '😭', '🔥', '🎉'];
export const AVATARS = ['🦊', '🐼', '🦉', '🐯', '🐸', '🐙', '🦁', '🐨', '🐵', '🦄', '🐺', '🐧'];

export interface Ack<T = unknown> {
  ok: boolean;
  error?: string;
  code?: string;
  data?: T;
}

export interface JoinResult {
  code: string;
  token: string;
  playerId: string;
}

/** Client -> server events. */
export interface ClientEvents {
  'room:create': (p: { name: string; avatar: string }, ack: (r: Ack<JoinResult>) => void) => void;
  'room:join': (p: { code: string; name: string; avatar: string }, ack: (r: Ack<JoinResult>) => void) => void;
  'room:resume': (p: { code: string; token: string }, ack: (r: Ack<JoinResult>) => void) => void;
  'room:leave': (ack?: (r: Ack) => void) => void;
  'lobby:ready': (p: { ready: boolean }, ack?: (r: Ack) => void) => void;
  'lobby:settings': (p: { settings: Partial<GameSettings> }, ack?: (r: Ack) => void) => void;
  'lobby:addAI': (p: { seat: number }, ack?: (r: Ack) => void) => void;
  'lobby:removeAI': (p: { seat: number }, ack?: (r: Ack) => void) => void;
  'lobby:kick': (p: { playerId: string }, ack?: (r: Ack) => void) => void;
  'lobby:start': (ack?: (r: Ack) => void) => void;
  'game:action': (p: { actionId: string; seq: number; action: Action }, ack?: (r: Ack) => void) => void;
  'game:readyNext': (ack?: (r: Ack) => void) => void;
  'game:replaceWithAI': (p: { seat: number }, ack?: (r: Ack) => void) => void;
  'game:rematchVote': (p: { vote: boolean }, ack?: (r: Ack) => void) => void;
  'game:rematch': (ack?: (r: Ack) => void) => void;
  'game:toLobby': (ack?: (r: Ack) => void) => void;
  'chat:send': (p: { kind: 'text' | 'quick' | 'reaction'; text: string }, ack?: (r: Ack) => void) => void;
  'chat:mute': (p: { playerId: string; muted: boolean }, ack?: (r: Ack) => void) => void;
}

export interface ServerEvents {
  'room:state': (v: RoomView) => void;
  'chat:message': (m: ChatMessage) => void;
  'chat:history': (m: ChatMessage[]) => void;
  'room:kicked': (p: { reason: string }) => void;
}
