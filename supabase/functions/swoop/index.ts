// Swoop game server as a Supabase Edge Function (Deno).
//
// The game logic lives in src/shared/ and is bundled into ./service.js by `npm run build:function`
// (the GitHub Action does this before deploying). This file only adds the Supabase pieces:
//  - Postgres storage, with a row lock per room so simultaneous requests apply one at a time
//  - a Realtime broadcast after every change, so phones know to fetch their (private) view
//
// Tables are created automatically on first use. Row Level Security is switched on with no policies,
// so the public API keys can't read room data (which includes everyone's hand). Only this function,
// connecting as the database owner, can.
import postgres from 'npm:postgres@3.4.5';
// deno-lint-ignore-file no-explicit-any
import { handleRequest } from './service.js';

const SCHEMA = `
create table if not exists public.swoop_rooms (
  code text primary key,
  data jsonb not null,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
create table if not exists public.swoop_presence (
  code text not null references public.swoop_rooms(code) on delete cascade,
  player_id text not null,
  last_seen timestamptz not null default now(),
  primary key (code, player_id)
);
create index if not exists swoop_rooms_updated_at_idx on public.swoop_rooms (updated_at);
alter table public.swoop_rooms enable row level security;
alter table public.swoop_presence enable row level security;
-- Recorded human moves and hand results, for improving the Super Hard AI (see src/shared/training.ts).
create table if not exists public.swoop_moves (
  id bigserial primary key,
  at timestamptz not null default now(),
  source text not null, room text, game text not null, hand integer not null, seat integer not null,
  player text not null, name text not null,
  human text not null, ai text not null, agreed boolean not null, gap real,
  data text
);
create table if not exists public.swoop_hands (
  id bigserial primary key,
  at timestamptz not null default now(),
  source text not null, room text, game text not null, hand integer not null, seat integer not null,
  player text not null, name text not null,
  won boolean not null, points integer not null, total integer not null, place integer
);
create index if not exists swoop_moves_game_idx on public.swoop_moves (game, hand, seat);
create index if not exists swoop_hands_game_idx on public.swoop_hands (game, hand, seat);
alter table public.swoop_moves enable row level security;
alter table public.swoop_moves add column if not exists difficulty text;
alter table public.swoop_hands add column if not exists difficulty text;
alter table public.swoop_hands add column if not exists margin integer;
alter table public.swoop_hands enable row level security;
-- Players' explanations of moves Super Hard wouldn't have made (asked of selected players only).
create table if not exists public.swoop_notes (
  id bigserial primary key,
  at timestamptz not null default now(),
  source text not null, room text, game text not null, hand integer not null, seat integer not null,
  player text not null, name text not null, difficulty text,
  human text not null, ai text not null, gap real, note text not null, data text
);
alter table public.swoop_notes enable row level security;
`;

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 3, idle_timeout: 20, connect_timeout: 10 });

let schemaReady: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  schemaReady ??= sql.unsafe(SCHEMA).then(() => undefined).catch((e: unknown) => {
    // Two cold starts racing to create the tables can collide; the tables exist either way.
    console.error('schema setup', e);
    schemaReady = null;
  });
  return schemaReady;
}

const ms = (t: unknown) => new Date(t as string).getTime();
const parse = (d: unknown) => (typeof d === 'string' ? JSON.parse(d) : d);


/** Find a server-side key for the Realtime REST API (new-style secret keys, or the legacy service_role key). */
function serverKey(): string | undefined {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) { try { const k = JSON.parse(keys); const v = k.default ?? Object.values(k)[0]; if (typeof v === 'string') return v; } catch { /* ignore */ } }
  return Deno.env.get('SUPABASE_SECRET_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? undefined;
}

/**
 * Send the "room changed" signal on the public Realtime channel. Tries the Realtime REST API first (goes
 * straight to Realtime), then broadcast-from-database (realtime.send). Returns what happened, for diagnostics.
 */
async function sendSignal(code: string, payload: Record<string, unknown>) {
  const topic = `swoop:${code}`;
  const out: { ok: boolean; rest?: string; sql?: string } = { ok: false };
  const key = serverKey();
  const url = Deno.env.get('SUPABASE_URL');
  if (key && url) {
    try {
      const res = await fetch(`${url}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ topic, event: 'v', payload, private: false }] })
      });
      out.rest = `${res.status} ${(await res.text()).slice(0, 200)}`;
      if (res.ok) { out.ok = true; return out; }
    } catch (e) { out.rest = `error ${(e as Error).message}`; }
  } else {
    out.rest = `no server key (url ${url ? 'set' : 'missing'})`;
  }
  try {
    await sql`select realtime.send(${JSON.stringify(payload)}::jsonb, 'v', ${topic}, false)`;
    out.sql = 'ok';
    out.ok = true;
  } catch (e) { out.sql = `error ${(e as Error).message}`; }
  return out;
}

// Timing for the request being handled (Deno.serve handles one request per call; isolates may run a few
// concurrently, so this is approximate, and only used for the in-app timing readout).
let dbMs = 0;
let requestsServed = 0;

/** Run a background job after the reply has gone out (keeps the function alive until it finishes). */
function inBackground(p: Promise<unknown>) {
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p); else p.catch(() => {});
}

const repo = {
  async withRoom(code: string, fn: (row: any, presence: Record<string, number>, touch: (pid: string, at: number) => void) => Promise<any>) {
    const t0 = performance.now();
    try { return await this.withRoomTx(code, fn); } finally { dbMs += performance.now() - t0; }
  },

  async withRoomTx(code: string, fn: (row: any, presence: Record<string, number>, touch: (pid: string, at: number) => void) => Promise<any>) {
    return await sql.begin(async (tx: any) => {
      const rows = await tx`select data, version from public.swoop_rooms where code = ${code} for update`;
      const row = rows.length ? { data: parse(rows[0].data), version: Number(rows[0].version) } : null;
      const presence: Record<string, number> = {};
      if (row) {
        for (const p of await tx`select player_id, last_seen from public.swoop_presence where code = ${code}`) presence[p.player_id] = ms(p.last_seen);
      }
      const touches: [string, number][] = [];
      const out = await fn(row, presence, (pid, at) => touches.push([pid, at]));
      if (out.write === 'delete') {
        await tx`delete from public.swoop_rooms where code = ${code}`;
      } else if (row) {
        if (out.write === 'save') {
          await tx`update public.swoop_rooms set data = ${JSON.stringify(out.data)}::jsonb, version = ${out.version}, updated_at = now() where code = ${code}`;
        }
        for (const [pid, at] of touches) {
          await tx`insert into public.swoop_presence (code, player_id, last_seen) values (${code}, ${pid}, to_timestamp(${at / 1000}))
                   on conflict (code, player_id) do update set last_seen = excluded.last_seen`;
        }
      }
      return out.result;
    });
  },

  async insertRoom(code: string, data: unknown, playerId: string, at: number) {
    return await sql.begin(async (tx: any) => {
      const r = await tx`insert into public.swoop_rooms (code, data, version) values (${code}, ${JSON.stringify(data)}::jsonb, 1)
                         on conflict (code) do nothing returning code`;
      if (!r.length) return false;
      await tx`insert into public.swoop_presence (code, player_id, last_seen) values (${code}, ${playerId}, to_timestamp(${at / 1000}))`;
      return true;
    });
  },

  // Tell the other phones after replying, so the player who moved doesn't wait for it.
  async broadcast(code: string, version: number) {
    inBackground(sendSignal(code, { v: version }).then((r) => { if (!r.ok) console.error('broadcast failed', JSON.stringify(r)); }));
  },

  // Recorded moves for improving the AI. Never allowed to break a game: errors are logged and dropped.
  async logTraining(moves: any[], hands: any[], wait?: boolean) {
    const job = (async () => {
      if (moves.length) {
        const rows = moves.map((m) => ({
          source: m.source, room: m.room ?? null, game: m.game, hand: m.hand, seat: m.seat, player: m.player, name: m.name,
          human: m.human, ai: m.ai, agreed: m.agreed, gap: m.gap ?? null, data: m.data ? JSON.stringify(m.data) : null,
          // Moves queued by an older app version have no difficulty; a saved position still says what it was.
          difficulty: m.difficulty ?? m.data?.view?.settings?.aiDifficulty ?? null
        }));
        await sql`insert into public.swoop_moves ${sql(rows, 'source', 'room', 'game', 'hand', 'seat', 'player', 'name', 'human', 'ai', 'agreed', 'gap', 'data', 'difficulty')}`;
      }
      if (hands.length) {
        const rows = hands.map((h) => ({
          source: h.source, room: h.room ?? null, game: h.game, hand: h.hand, seat: h.seat, player: h.player, name: h.name,
          won: h.won, points: h.points, total: h.total, place: h.place ?? null, margin: h.margin ?? null, difficulty: h.difficulty ?? null
        }));
        await sql`insert into public.swoop_hands ${sql(rows, 'source', 'room', 'game', 'hand', 'seat', 'player', 'name', 'won', 'points', 'total', 'place', 'margin', 'difficulty')}`;
      }
      // Fill in a missing difficulty from any saved position in the same game (uploads from older app versions).
      const games = [...new Set([...moves, ...hands].filter((r) => !r.difficulty).map((r) => String(r.game)))];
      if (games.length) {
        await sql`with g as (select source, coalesce(room,'') as room, game, min((data::jsonb)->'view'->'settings'->>'aiDifficulty') as d
                             from public.swoop_moves where data is not null and game = any(${games}) group by 1, 2, 3)
                  update public.swoop_moves m set difficulty = g.d from g
                  where m.difficulty is null and g.d is not null and m.source = g.source and coalesce(m.room,'') = g.room and m.game = g.game`;
        await sql`with g as (select source, coalesce(room,'') as room, game, min(difficulty) as d
                             from public.swoop_moves where difficulty is not null and game = any(${games}) group by 1, 2, 3)
                  update public.swoop_hands h set difficulty = g.d from g
                  where h.difficulty is null and h.source = g.source and coalesce(h.room,'') = g.room and h.game = g.game`;
      }
    })().catch((e) => { console.error('logTraining', e); if (wait) throw e; });
    if (wait) await job; else inBackground(job);
  },

  async logNote(n: any) {
    await sql`insert into public.swoop_notes (source, room, game, hand, seat, player, name, difficulty, human, ai, gap, note, data)
              values (${n.source}, ${n.room ?? null}, ${n.game}, ${n.hand}, ${n.seat}, ${n.player}, ${n.name}, ${n.difficulty ?? null},
                      ${n.human}, ${n.ai}, ${n.gap ?? null}, ${n.note}, ${n.data ? JSON.stringify(n.data) : null})`;
  },

  async sweep() {
    // Rooms idle for 6 hours, or with nobody around for 30 minutes, are closed (like the original server).
    await sql`delete from public.swoop_rooms r
              where r.updated_at < now() - interval '6 hours'
                 or (r.updated_at < now() - interval '30 minutes'
                     and not exists (select 1 from public.swoop_presence p where p.code = r.code and p.last_seen > now() - interval '30 minutes'))`;
  },

  async countRooms() {
    const r = await sql`select count(*)::int as n from public.swoop_rooms`;
    return Number(r[0].n);
  }
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    await ensureSchema();
    if (req.method === 'GET') return json({ ok: true, rooms: await repo.countRooms() });
    if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed', code: 'bad_request' }, 405);
    const text = await req.text();
    // Game requests are small. Uploads of recorded solo moves (log:upload) carry positions, so they may be
    // bigger; phones send them in batches of at most ~60 KB.
    if (text.length > 400_000) return json({ ok: false, error: 'Request too large', code: 'bad_request' }, 413);
    let body: any;
    try { body = JSON.parse(text); } catch { return json({ ok: false, error: 'Invalid request', code: 'bad_request' }, 400); }
    if (text.length > 16_000 && body?.op !== 'log:upload' && body?.op !== 'log:note') return json({ ok: false, error: 'Request too large', code: 'bad_request' }, 413);
    // Diagnostics for the smoke test: send a test signal (no game data) and report how it went.
    if (body?.op === 'debug:realtime' && typeof body.code === 'string' && /^[A-Z0-9]{6}$/.test(body.code)) {
      return json({ ok: true, data: await sendSignal(body.code, { test: true }) });
    }
    const t0 = performance.now();
    const cold = requestsServed++ === 0;
    dbMs = 0;
    const reply = await handleRequest(body, { repo, now: Date.now });
    // Timings for the in-app readout: total time in the function, time inside the database, first request
    // after the function started up ("cold").
    return json({ ...reply, t: { s: Math.round(performance.now() - t0), db: Math.round(dbMs), cold, r: Deno.env.get('SB_REGION') ?? undefined } });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: 'Server error', code: 'server_error' }, 500);
  }
});
