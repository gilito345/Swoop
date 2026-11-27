// Post-deploy smoke test: verifies a live Swoop server end to end over real WebSockets.
// Usage: node scripts/smoke.mjs https://your-swoop-url
import { io } from 'socket.io-client';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exit(1); };
const step = (msg) => console.log(`ok   ${msg}`);

const health = await fetch(`${base}/api/health`).then((r) => r.json()).catch((e) => fail(`health check: ${e.message}`));
if (!health.ok) fail('health endpoint did not return ok');
step(`health endpoint (${health.rooms} rooms open)`);

const page = await fetch(base).then((r) => r.text()).catch((e) => fail(`homepage: ${e.message}`));
if (!page.includes('<div id="root">')) fail('homepage did not serve the app');
step('homepage serves the app');

const client = () => io(base, { transports: ['websocket'], forceNew: true, timeout: 8000 });
const call = (s, ev, payload) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error(`${ev} timed out`)), 8000);
  const cb = (r) => { clearTimeout(t); res(r); };
  payload === undefined ? s.emit(ev, cb) : s.emit(ev, payload, cb);
});
const nextState = (s, pred) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('state timed out')), 8000);
  const h = (v) => { if (pred(v)) { clearTimeout(t); s.off('room:state', h); res(v); } };
  s.on('room:state', h);
});

const host = client();
const guest = client();
try {
  const created = await call(host, 'room:create', { name: 'SmokeHost', avatar: '🦊' });
  if (!created.ok) fail(`create room: ${created.error}`);
  const code = created.data.code;
  step(`WebSocket connected, room ${code} created`);

  const joined = await call(guest, 'room:join', { code, name: 'SmokeGuest', avatar: '🐼' });
  if (!joined.ok) fail(`join room: ${joined.error}`);
  step('second client joined by code');

  await call(guest, 'lobby:ready', { ready: true });
  const hostPlaying = nextState(host, (v) => v.phase === 'playing');
  const guestPlaying = nextState(guest, (v) => v.phase === 'playing');
  const started = await call(host, 'lobby:start');
  if (!started.ok) fail(`start game: ${started.error}`);
  const [hv, gv] = await Promise.all([hostPlaying, guestPlaying]);
  step('game started on both clients');

  if (hv.game.players[0].hand?.length !== 11) fail('host did not receive 11 cards');
  if (hv.game.players[1].hand !== undefined) fail('SECURITY: host can see the guest\'s hand');
  if (gv.game.players[0].hand !== undefined) fail('SECURITY: guest can see the host\'s hand');
  step('each player sees only their own hand');

  const resumed = await call(client(), 'room:resume', { code, token: joined.data.token });
  if (!resumed.ok) fail(`rejoin with session token: ${resumed.error}`);
  step('rejoin with session token works');

  await call(host, 'room:leave');
  console.log('\nPASS: the deployment looks healthy.');
  process.exit(0);
} catch (e) {
  fail(e.message);
}
