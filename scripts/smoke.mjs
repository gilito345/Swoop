// Post-deploy smoke test: checks the live game server (Supabase Edge Function) end to end, and optionally
// that the website is up.
//
// Usage: node scripts/smoke.mjs <supabase-url> <public-key> [website-url]
//   e.g. node scripts/smoke.mjs https://abcdefgh.supabase.co sb_publishable_xxx https://you.github.io/swoop/
// The public key is the project's anon / publishable key (Supabase: Project Settings -> API Keys).
const [base, key, site] = process.argv.slice(2);
if (!base || !key) { console.error('Usage: node scripts/smoke.mjs <supabase-url> <public-key> [website-url]'); process.exit(2); }
const region = process.env.SUPABASE_REGION?.trim();
const fn = `${base.replace(/\/$/, '')}/functions/v1/swoop${region ? `?forceFunctionRegion=${region}` : ''}`;
const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exit(1); };
const step = (msg) => console.log(`ok   ${msg}`);
const headers = { 'Content-Type': 'application/json', apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
const call = async (body) => {
  const res = await fetch(fn, { method: 'POST', headers, body: JSON.stringify(body) }).catch((e) => fail(`request failed: ${e.message}`));
  const data = await res.json().catch(() => fail(`server returned HTTP ${res.status} without JSON - is the function deployed (with --no-verify-jwt)?`));
  return data;
};

// A just-deployed function or site can take a little while to answer, so retry for up to a minute.
async function retry(what, fn) {
  let last;
  for (let i = 0; i < 12; i++) {
    try { const r = await fn(); if (r) return r; } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 5000));
  }
  fail(`${what}${last ? `: ${last.message}` : ''}`);
}

const health = await retry('game server health check', async () => {
  const h = await fetch(fn, { headers }).then((r) => r.json());
  return h?.ok ? h : null;
});
step(`game server is up (${health.rooms} rooms open)`);

if (site) {
  await retry('website did not serve the app', async () => (await fetch(site).then((r) => r.text())).includes('<div id="root">'));
  step('website serves the app');
}

const created = await call({ op: 'room:create', payload: { name: 'SmokeHost', avatar: '🦊' } });
if (!created.ok) fail(`create room: ${created.error}`);
const code = created.data.code;
const host = { code, token: created.data.token };
step(`room ${code} created`);

const joined = await call({ op: 'room:join', payload: { code, name: 'SmokeGuest', avatar: '🐼' } });
if (!joined.ok) fail(`join room: ${joined.error}`);
const guest = { code, token: joined.data.token };
step('second player joined by code');

// Realtime: phones must get a signal when the room changes.
if (typeof WebSocket === 'undefined') {
  console.log('skip realtime check (needs Node 22+)');
  if (!(await call({ op: 'lobby:ready', ...guest, payload: { ready: true } })).ok) fail('ready');
} else {
  const topic = `realtime:swoop:${code}`;
  const ws = new WebSocket(`${base.replace(/\/$/, '').replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(key)}&vsn=1.0.0`);
  let joinedChannel = false;
  let readyCall = null; // the guest's 'ready' request; start the game only after it has completed
  const signal = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no realtime signal within 20 seconds')), 20000);
    ws.onmessage = async (e) => {
      const m = JSON.parse(e.data);
      if (process.env.SMOKE_VERBOSE) console.log('     ws <-', String(e.data).slice(0, 300));
      if (m.topic !== topic) return;
      if (m.event === 'phx_reply' && m.payload?.status === 'error') { clearTimeout(t); reject(new Error(`channel join refused: ${JSON.stringify(m.payload)}`)); }
      if (m.event === 'phx_reply' && m.payload?.status === 'ok' && !joinedChannel) {
        joinedChannel = true;
        readyCall = call({ op: 'lobby:ready', ...guest, payload: { ready: true } });
        const r = await readyCall;
        if (!r.ok) { clearTimeout(t); reject(new Error('ready failed')); }
      }
      if (m.event === 'broadcast' && m.payload?.event === 'v') { clearTimeout(t); resolve(m.payload.payload); }
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error('websocket error')); };
  });
  ws.onopen = () => ws.send(JSON.stringify({
    topic, event: 'phx_join', ref: '1', join_ref: '1',
    payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [], private: false }, ...(key.startsWith('eyJ') ? { access_token: key } : {}) }
  }));
  await signal.then(async (p) => {
    step(`realtime change signal received (version ${p?.v})`);
    // Signals are sent after replying, so this one may be from the join; make sure 'ready' went through.
    if (!(await readyCall)?.ok) fail('ready');
  }, async (e) => {
    console.error(`     channel joined: ${joinedChannel}`);
    const d = await call({ op: 'debug:realtime', code }).catch((x) => ({ error: x.message }));
    console.error(`     server-side signal test: ${JSON.stringify(d)}`);
    fail(`realtime: ${e.message}`);
  });
  ws.close();
}
const started = await call({ op: 'lobby:start', ...host });
if (!started.ok) fail(`start game: ${started.error}`);
const gv = (await call({ op: 'room:sync', ...guest })).view;
const hv = started.view;
if (hv?.phase !== 'playing' || gv?.phase !== 'playing') fail('game did not start for both players');
step('game started for both players');

if (hv.game.players[0].hand?.length !== 11) fail('host did not receive 11 cards');
if (hv.game.players[1].hand !== undefined) fail("SECURITY: host can see the guest's hand");
if (gv.game.players[0].hand !== undefined) fail("SECURITY: guest can see the host's hand");
step('each player sees only their own hand');

// The room tables must not be readable with the public key.
const leak = await fetch(`${base.replace(/\/$/, '')}/rest/v1/swoop_rooms?select=data&limit=1`, { headers }).then((r) => r.json()).catch(() => []);
if (Array.isArray(leak) && leak.length) fail('SECURITY: room data is readable through the public API');
step('room data is not readable through the public API');

const resumed = await call({ op: 'room:resume', ...guest });
if (!resumed.ok || resumed.view?.you.seat !== 1) fail(`rejoin with session token: ${resumed.error}`);
step('rejoin with session token works');

const forged = await call({ op: 'room:resume', code, token: 'forged-token' });
if (forged.ok) fail('SECURITY: a forged token was accepted');
step('forged token rejected');

// Move recording (for improving the AI): an upload of one test record must be saved.
const up = await call({ op: 'log:upload', payload: {
  moves: [{ game: 'smoke', hand: 1, seat: 0, player: 'smoke', name: 'smoke-test', human: 'pass', ai: 'pass', agreed: true, gap: 0 }],
  hands: [{ game: 'smoke', hand: 1, seat: 0, player: 'smoke', name: 'smoke-test', won: true, points: 0, total: 0 }]
} });
if (!up.ok || up.data?.saved !== 2) fail(`move recording: ${up.error ?? JSON.stringify(up.data)}`);
step('move recording saves to the database');
// A full-size batch (phones send up to ~60 KB) must be accepted too.
const filler = 'x'.repeat(9000);
const bigUp = await call({ op: 'log:upload', payload: { moves: Array.from({ length: 6 }, () => ({ game: 'smoke', hand: 1, seat: 0, player: 'smoke', name: 'smoke-test', human: 'pass', ai: 'play 2x1', agreed: false, gap: 1, data: { note: filler } })) } });
if (!bigUp.ok || bigUp.data?.saved !== 6) fail(`large move upload: ${bigUp.error ?? JSON.stringify(bigUp.data)}`);
step('a large batch of recorded moves is accepted');

// Timing (informational): how long requests take, and how much of that is database time. If the function
// runs far from the database, "db" is hundreds of ms.
const times = [];
for (let i = 0; i < 5; i++) {
  const t0 = performance.now();
  const r = await call({ op: 'room:sync', ...guest });
  times.push(`${Math.round(performance.now() - t0)}ms (server ${r.t?.s ?? '?'} / db ${r.t?.db ?? '?'}${r.t?.r ? ` in ${r.t.r}` : ''})`);
}
console.log(`info timing, region ${region || 'nearest'}: ${times.join(', ')}`);

await call({ op: 'room:leave', ...guest });
await call({ op: 'room:leave', ...host });
console.log('\nPASS: the deployment looks healthy.');
