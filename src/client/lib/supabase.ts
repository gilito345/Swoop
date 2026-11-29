// Talking to the game server on Supabase: one HTTPS endpoint (the Edge Function) for every request, and a
// Realtime channel that only says "the room changed - fetch your view". No game data travels over Realtime.
// Kept dependency-free: the Realtime part is a small client for Supabase's Phoenix websocket protocol.

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '');
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY ?? '';
export const configured = !!SUPABASE_URL && !!SUPABASE_KEY;
/** Run the game server next to the database (set by the deploy workflow). A query parameter, not the x-region
 *  header, so browsers don't need an extra CORS preflight. */
const REGION = (import.meta.env.VITE_SUPABASE_REGION ?? '').trim();
const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/swoop${REGION ? `?forceFunctionRegion=${encodeURIComponent(REGION)}` : ''}`;

const isJwt = (k: string) => k.startsWith('eyJ');

export async function callServer<T>(body: unknown, timeoutMs = 10000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
    if (isJwt(SUPABASE_KEY)) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
    const res = await fetch(FUNCTION_URL, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await res.json().catch(() => null);
    if (!data) throw new Error(`HTTP ${res.status}`);
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Subscribes to one room's change signals. Reconnects by itself; `onStatus` reports whether it is live. */
export class RoomSignals {
  private ws: WebSocket | null = null;
  private ref = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private closed = false;
  private topic: string;

  constructor(code: string, private onChange: (version: number) => void, private onStatus: (live: boolean) => void) {
    this.topic = `realtime:swoop:${code}`;
    this.open();
  }

  private send(topic: string, event: string, payload: unknown) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const ref = String(++this.ref);
    this.ws.send(JSON.stringify({ topic, event, payload, ref, join_ref: topic === this.topic ? '1' : undefined }));
  }

  private open() {
    if (this.closed) return;
    const url = `${SUPABASE_URL.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(SUPABASE_KEY)}&vsn=1.0.0`;
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.scheduleRetry(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.attempts = 0;
      const payload: Record<string, unknown> = { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [], private: false } };
      if (isJwt(SUPABASE_KEY)) payload.access_token = SUPABASE_KEY;
      this.send(this.topic, 'phx_join', payload);
      this.heartbeat = setInterval(() => this.send('phoenix', 'heartbeat', {}), 25000);
    };
    ws.onmessage = (e) => {
      let m: { topic?: string; event?: string; payload?: any };
      try { m = JSON.parse(e.data as string); } catch { return; }
      if (m.topic !== this.topic) return;
      if (m.event === 'phx_reply' && m.payload?.status === 'ok') this.onStatus(true);
      if (m.event === 'phx_reply' && m.payload?.status === 'error') console.warn('Realtime join failed', m.payload);
      if (m.event === 'broadcast' && m.payload?.event === 'v') {
        const v = Number(m.payload?.payload?.v);
        if (Number.isFinite(v)) this.onChange(v);
      }
    };
    ws.onclose = () => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      this.ws = null;
      this.onStatus(false);
      this.scheduleRetry();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  private scheduleRetry() {
    if (this.closed || this.retry) return;
    const delay = Math.min(10000, 500 * 2 ** this.attempts++);
    this.retry = setTimeout(() => { this.retry = null; this.open(); }, delay);
  }

  /** Reconnect right away if the socket is down (e.g. the phone just came back to the app). */
  wake() {
    if (this.closed || this.ws) return;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    this.attempts = 0;
    this.open();
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.heartbeat) clearInterval(this.heartbeat);
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* ignore */ } }
  }
}
