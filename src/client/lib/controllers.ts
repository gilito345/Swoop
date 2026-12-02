import { useCallback, useEffect, useRef, useState } from 'react';
import { applyAction, createGame, EngineError, nextHand, viewFor } from '../../shared/engine';
import { chooseAction } from '../../shared/ai';
import { CardMemory } from '../../shared/memory';
import { lookaheadAction, usesLookahead } from '../../shared/lookahead';
import type { Ack, ChatMessage, JoinResult, RoomView } from '../../shared/protocol';
import type { Action, GameSettings, GameState, PlayerView } from '../../shared/types';
import { clearSession, loadPrefs, loadSession, saveSession, saveSolo, type AnimSpeed, type SoloSave } from './storage';
import { recordNet } from './netstats';
import { recordSoloHand, recordSoloMove } from './training';
import { callServer, configured, RoomSignals } from './supabase';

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
    recordSoloMove(viewFor(st, 0), a);
    if (st.phase === 'playing' && next.phase !== 'playing') recordSoloHand(next);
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
      const view = viewFor(next, seat);
      const mem = CardMemory.fromLog(next.log, view);
      const d = next.settings.aiDifficulty;
      applyAction(next, seat, usesLookahead(d) ? lookaheadAction(view, mem) : chooseAction(view, d, Math.random, mem));
      if (next.phase !== 'playing') recordSoloHand(next);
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
// The game server is a Supabase Edge Function. Every request is a plain HTTPS call; a Realtime channel
// tells us when the room changed so we fetch our own private view. A regular heartbeat keeps our seat
// marked as connected, and also catches up if a change signal was missed.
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

interface Reply<T = unknown> extends Ack<T> { view?: RoomView; chat?: ChatMessage[]; same?: boolean }

const HEARTBEAT_MS = 8000;
const HEARTBEAT_OFFLINE_MS = 3000;

export function useRemote(enabled: boolean): RemoteApi {
  const [connected, setConnected] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [kicked, setKicked] = useState<string | null>(null);
  const [clockOffset, setClockOffset] = useState(0);

  const sessRef = useRef<{ code: string; token: string } | null>(null);
  const roomRef = useRef<RoomView | null>(null);
  const signalsRef = useRef<RoomSignals | null>(null);
  const liveRef = useRef(false);
  const lastSyncRef = useRef(0);
  const syncingRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const tickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dropRoom = useCallback((reason?: string) => {
    sessRef.current = null;
    roomRef.current = null;
    clearSession();
    if (tickTimerRef.current) clearTimeout(tickTimerRef.current);
    tickTimerRef.current = null;
    setRoom(null);
    setChat([]);
    if (reason) setKicked(reason);
  }, []);

  const syncRef = useRef<(op?: string) => Promise<void>>(async () => {});

  // Ask the server to run whatever is due (an AI move, a turn timer) at the right moment. The first
  // connected player's phone does it on time; the others are a fallback a little later.
  const offsetRef = useRef(0);
  const scheduleTick = useCallback((v: RoomView) => {
    if (tickTimerRef.current) clearTimeout(tickTimerRef.current);
    tickTimerRef.current = null;
    if (v.dueAt == null) return;
    const first = v.seats.findIndex((s) => s.kind === 'human' && s.connected);
    const serverNow = Date.now() + offsetRef.current;
    const wait = Math.max(0, v.dueAt - serverNow) + (first === v.you.seat ? 60 : 2500);
    tickTimerRef.current = setTimeout(() => { tickTimerRef.current = null; void syncRef.current('room:tick'); }, wait);
  }, []);

  const absorb = useCallback((r: Reply) => {
    if (r.view) {
      const cur = roomRef.current;
      if (!cur || cur.code !== r.view.code || (r.view.version ?? 0) >= (cur.version ?? 0)) {
        roomRef.current = r.view;
        setRoom(r.view);
        offsetRef.current = r.view.serverTime - Date.now();
        setClockOffset(offsetRef.current);
        scheduleTick(r.view);
      }
    } else if (r.same && roomRef.current && !tickTimerRef.current) {
      // Nothing changed. Re-arm only for a step still in the future; the heartbeat covers anything else.
      const due = roomRef.current.dueAt;
      if (due != null && due > Date.now() + offsetRef.current) scheduleTick(roomRef.current);
    }
    if (r.chat) {
      const next = r.chat;
      setChat((prev) => (prev.length === next.length && prev[prev.length - 1]?.id === next[next.length - 1]?.id ? prev : next));
    }
  }, [scheduleTick]);

  const request = useCallback(async <T,>(body: Record<string, unknown>): Promise<Reply<T>> => {
    let r: Reply<T>;
    try {
      const t0 = performance.now();
      r = await callServer<Reply<T>>(body);
      const t = (r as { t?: { s: number; db: number; cold: boolean; r?: string } }).t;
      recordNet({ op: String(body.op), at: Date.now(), rtt: Math.round(performance.now() - t0), s: t?.s, db: t?.db, cold: t?.cold, region: t?.r });
      setConnected(true);
    } catch {
      setConnected(false);
      return { ok: false, error: 'Not connected - reconnecting…', code: 'offline' };
    }
    absorb(r);
    return r;
  }, [absorb]);

  /** A request on behalf of our seat in the current room. */
  const authed = useCallback(async <T,>(op: string, payload?: unknown): Promise<Reply<T>> => {
    const s = sessRef.current;
    if (!s) return { ok: false, error: 'You are not in a room.', code: 'no_room' };
    lastSyncRef.current = Date.now();
    const r = await request<T>({ op, payload, code: s.code, token: s.token, v: roomRef.current?.code === s.code ? roomRef.current.version : undefined });
    if (!r.ok && sessRef.current === s) {
      if (r.code === 'kicked') dropRoom(r.error ?? 'You were removed from the room.');
      else if (r.code === 'no_room' || r.code === 'bad_session') dropRoom(op === 'room:resume' ? undefined : 'That room has closed.');
    }
    return r;
  }, [request, dropRoom]);

  const sync = useCallback(async (op = 'room:sync') => {
    if (!sessRef.current) return;
    if (syncingRef.current) { pendingSyncRef.current = true; return; }
    syncingRef.current = true;
    try { await authed(op); } finally {
      syncingRef.current = false;
      if (pendingSyncRef.current) { pendingSyncRef.current = false; void sync(); }
    }
  }, [authed]);
  syncRef.current = sync;

  // Rejoin a saved session when multiplayer is first switched on (e.g. after a refresh).
  useEffect(() => {
    if (!enabled || !configured || sessRef.current) return;
    const sess = loadSession();
    if (!sess) return;
    sessRef.current = { code: sess.code, token: sess.token };
    void authed('room:resume');
  }, [enabled, authed]);

  // Realtime change signals for the current room.
  const code = room?.code;
  useEffect(() => {
    if (!code) return;
    const sig = new RoomSignals(code, (v) => { if (v > (roomRef.current?.version ?? 0)) void syncRef.current(); }, (live) => {
      liveRef.current = live;
      if (live) void syncRef.current(); // catch up on anything missed while the channel was down
    });
    signalsRef.current = sig;
    return () => { sig.close(); signalsRef.current = null; liveRef.current = false; };
  }, [code]);

  // Heartbeat (keeps our seat connected), and catching up when the phone comes back to the app.
  useEffect(() => {
    if (!code) return;
    const beat = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const every = liveRef.current ? HEARTBEAT_MS : HEARTBEAT_OFFLINE_MS;
      if (Date.now() - lastSyncRef.current >= every - 200) void syncRef.current();
    }, 1000);
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      signalsRef.current?.wake();
      void syncRef.current();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onVis);
    window.addEventListener('pageshow', onVis);
    return () => {
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onVis);
      window.removeEventListener('pageshow', onVis);
    };
  }, [code]);

  useEffect(() => () => { if (tickTimerRef.current) clearTimeout(tickTimerRef.current); }, []);

  const emit = useCallback(async <T,>(ev: string, payload?: unknown): Promise<Ack<T>> => {
    const { view: _v, chat: _c, same: _s, ...ack } = await authed<T>(ev, payload);
    return ack;
  }, [authed]);

  const enter = async (r: Reply<JoinResult>): Promise<Ack<JoinResult>> => {
    if (r.ok && r.data) {
      sessRef.current = { code: r.data.code, token: r.data.token };
      saveSession({ code: r.data.code, token: r.data.token, at: Date.now() });
    }
    const { view: _v, chat: _c, same: _s, ...ack } = r;
    return ack;
  };
  const notConfigured: Ack<JoinResult> = { ok: false, error: 'Online play is not set up on this site yet.', code: 'not_configured' };
  const leaveCurrent = async () => {
    // Like the original server: starting or joining another room leaves the current one.
    if (sessRef.current) { await authed('room:leave'); dropRoom(); }
  };

  return {
    connected, room, chat, kicked, clockOffset, emit,
    create: async (name, avatar) => {
      if (!configured) return notConfigured;
      await leaveCurrent();
      setChat([]);
      return enter(await request<JoinResult>({ op: 'room:create', payload: { name, avatar } }));
    },
    join: async (joinCode, name, avatar) => {
      if (!configured) return notConfigured;
      await leaveCurrent();
      setChat([]);
      return enter(await request<JoinResult>({ op: 'room:join', payload: { code: joinCode, name, avatar } }));
    },
    resume: async (resumeCode, token) => {
      if (!configured) return notConfigured;
      if (sessRef.current?.code !== resumeCode || sessRef.current.token !== token) sessRef.current = { code: resumeCode, token };
      const r = await authed<JoinResult>('room:resume');
      if (r.ok) saveSession({ code: resumeCode, token, at: Date.now() });
      const { view: _v, chat: _c, same: _s, ...ack } = r;
      return ack;
    },
    leave: async () => { await authed('room:leave'); dropRoom(); },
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
    act: (action) => remote.emit('game:action', { actionId: crypto.randomUUID?.() ?? Math.random().toString(36).slice(2), seq: room.game!.seq, action, ...(loadPrefs().shareMoves === false ? { log: false } : {}) }),
    turnDeadline: room.turnDeadline ? room.turnDeadline - remote.clockOffset : null,
    multiplayer: true
  };
}
