import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { applyAction, createGame, EngineError, nextHand, viewFor } from '../../shared/engine';
import { chooseAction } from '../../shared/ai';
import type { Ack, ChatMessage, JoinResult, RoomView } from '../../shared/protocol';
import type { Action, GameSettings, GameState, PlayerView } from '../../shared/types';
import { clearSession, loadSession, saveSession, saveSolo, type AnimSpeed, type SoloSave } from './storage';

export interface SeatMeta {
  name: string;
  avatar: string;
  kind: 'human' | 'ai' | 'empty';
  connected: boolean;
  aiControlled: boolean;
  isHost: boolean;
  playerId?: string;
}

export type ActResult = { ok: boolean; error?: string; code?: string };

export interface GameController {
  view: PlayerView;
  seats: SeatMeta[];
  mySeat: number;
  act: (a: Action) => Promise<ActResult>;
  turnDeadline: number | null;
  multiplayer: boolean;
}

const cryptoRand = (n: number) => {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
};

export const SPEED_FACTOR: Record<AnimSpeed, number> = { off: 0.15, fast: 0.55, normal: 1, slow: 1.6 };

const BOTS = [['Ava', '🦉'], ['Milo', '🐯'], ['Zara', '🐙']];

// ------------------------------------------------------------------ single player
export function newSoloGame(settings: GameSettings, name: string): SoloSave {
  return {
    id: Math.random().toString(36).slice(2),
    state: createGame(settings, cryptoRand, cryptoRand(4)),
    names: [name || 'You', ...BOTS.map((b) => b[0])],
    savedAt: Date.now()
  };
}

export function useSoloGame(save: SoloSave | null, speed: AnimSpeed, paused: boolean, avatar: string) {
  const stateRef = useRef<GameState | null>(save?.state ?? null);
  const [version, setVersion] = useState(0);
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => { stateRef.current = save?.state ?? null; setVersion((v) => v + 1); }, [save?.id]);

  const commit = useCallback(() => {
    const s = saveRef.current;
    if (s && stateRef.current) saveSolo({ ...s, state: stateRef.current, savedAt: Date.now() });
    setVersion((v) => v + 1);
  }, []);

  const act = useCallback(async (a: Action): Promise<ActResult> => {
    const st = stateRef.current;
    if (!st) return { ok: false, error: 'No game' };
    const next = structuredClone(st);
    try { applyAction(next, 0, a); } catch (e) {
      if (e instanceof EngineError) return { ok: false, error: e.message, code: e.code };
      throw e;
    }
    stateRef.current = next;
    commit();
    return { ok: true };
  }, [commit]);

  const continueHand = useCallback(() => {
    const st = stateRef.current;
    if (!st || st.phase !== 'handOver') return;
    const next = structuredClone(st);
    nextHand(next, cryptoRand);
    stateRef.current = next;
    commit();
  }, [commit]);

  // AI turns
  useEffect(() => {
    const st = stateRef.current;
    if (!st || paused || st.phase !== 'playing' || st.current === 0) return;
    const delay = 950 * SPEED_FACTOR[speed] + (st.lastEvents.some((e) => e.type === 'swoop' || e.type === 'collect') ? 600 * SPEED_FACTOR[speed] : 0);
    const t = setTimeout(() => {
      const cur = stateRef.current!;
      if (cur.phase !== 'playing' || cur.current === 0) return;
      const seat = cur.current;
      const next = structuredClone(cur);
      applyAction(next, seat, chooseAction(viewFor(next, seat), next.settings.aiDifficulty));
      stateRef.current = next;
      commit();
    }, delay);
    return () => clearTimeout(t);
  }, [version, paused, speed, commit]);

  const st = stateRef.current;
  const controller: GameController | null = st ? {
    view: viewFor(st, 0),
    seats: (save?.names ?? []).map((name, i) => ({
      name, avatar: i === 0 ? avatar : BOTS[i - 1][1], kind: i === 0 ? 'human' : 'ai', connected: true, aiControlled: false, isHost: i === 0
    })),
    mySeat: 0,
    act,
    turnDeadline: null,
    multiplayer: false
  } : null;
  return { controller, continueHand, version };
}

// ------------------------------------------------------------------ multiplayer
export interface RemoteApi {
  connected: boolean;
  room: RoomView | null;
  chat: ChatMessage[];
  kicked: string | null;
  clockOffset: number;
  emit: <T = unknown>(ev: string, payload?: unknown) => Promise<Ack<T>>;
  create: (name: string, avatar: string) => Promise<Ack<JoinResult>>;
  join: (code: string, name: string, avatar: string) => Promise<Ack<JoinResult>>;
  resume: (code: string, token: string) => Promise<Ack<JoinResult>>;
  leave: () => Promise<void>;
  clearKicked: () => void;
}

export function useRemote(enabled: boolean): RemoteApi {
  const sockRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [kicked, setKicked] = useState<string | null>(null);
  const [clockOffset, setClockOffset] = useState(0);

  useEffect(() => {
    if (!enabled || sockRef.current) return;
    const url = import.meta.env.VITE_SERVER_URL || undefined;
    const s = io(url, { transports: ['websocket', 'polling'], reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 4000 });
    sockRef.current = s;
    s.on('connect', () => {
      setConnected(true);
      const sess = loadSession();
      if (sess) {
        s.emit('room:resume', { code: sess.code, token: sess.token }, (r: Ack) => {
          if (!r.ok && (r.code === 'no_room' || r.code === 'bad_session')) { clearSession(); setRoom(null); }
        });
      }
    });
    s.on('disconnect', () => setConnected(false));
    s.on('room:state', (v: RoomView) => { setRoom(v); setClockOffset(v.serverTime - Date.now()); });
    s.on('chat:history', (m: ChatMessage[]) => setChat(m));
    s.on('chat:message', (m: ChatMessage) => setChat((c) => [...c.slice(-79), m]));
    s.on('room:kicked', (p: { reason: string }) => { setKicked(p.reason); setRoom(null); clearSession(); });
    const onVis = () => { if (document.visibilityState === 'visible' && !s.connected) s.connect(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('online', onVis); };
  }, [enabled]);

  const emit = useCallback(<T,>(ev: string, payload?: unknown) => new Promise<Ack<T>>((res) => {
    const s = sockRef.current;
    if (!s || !s.connected) return res({ ok: false, error: 'Not connected - reconnecting…', code: 'offline' });
    const timer = setTimeout(() => res({ ok: false, error: 'The server did not respond.', code: 'timeout' }), 8000);
    const cb = (r: Ack<T>) => { clearTimeout(timer); res(r); };
    if (payload === undefined) s.emit(ev, cb); else s.emit(ev, payload, cb);
  }), []);

  const remember = (r: Ack<JoinResult>) => {
    if (r.ok && r.data) saveSession({ code: r.data.code, token: r.data.token, at: Date.now() });
    return r;
  };
  const waitConnected = async () => {
    for (let i = 0; i < 60 && !sockRef.current?.connected; i++) await new Promise((r) => setTimeout(r, 100));
  };

  return {
    connected, room, chat, kicked, clockOffset, emit,
    create: async (name, avatar) => { await waitConnected(); setChat([]); return remember(await emit<JoinResult>('room:create', { name, avatar })); },
    join: async (code, name, avatar) => { await waitConnected(); setChat([]); return remember(await emit<JoinResult>('room:join', { code, name, avatar })); },
    resume: async (code, token) => { await waitConnected(); return remember(await emit<JoinResult>('room:resume', { code, token })); },
    leave: async () => { await emit('room:leave'); clearSession(); setRoom(null); setChat([]); },
    clearKicked: () => setKicked(null)
  };
}

export function remoteController(remote: RemoteApi): GameController | null {
  const room = remote.room;
  if (!room?.game) return null;
  return {
    view: room.game,
    seats: room.seats.map((s) => ({ name: s.name, avatar: s.avatar, kind: s.kind, connected: s.connected, aiControlled: s.aiControlled, isHost: s.isHost, playerId: s.playerId })),
    mySeat: room.you.seat,
    act: (action) => remote.emit('game:action', { actionId: crypto.randomUUID?.() ?? Math.random().toString(36).slice(2), seq: room.game!.seq, action }),
    turnDeadline: room.turnDeadline ? room.turnDeadline - remote.clockOffset : null,
    multiplayer: true
  };
}
