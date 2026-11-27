# Hosting brief — Swoop

**For:** whoever is putting Swoop online (and their Claude).
**Goal:** a public HTTPS address where friends open the site on their phones, create or join a private room, and play together in real time. Nobody should need an account, an app install or any setup on their own device.

## Where things stand

The app is built and tested. **Hosting is the only remaining job.**

- 51 automated tests pass (`npm test`): game rules, AI, and multiplayer over real sockets.
- Browser tests pass at phone screen sizes (`npm run test:e2e`): a solo hand, and two separate browsers hosting, joining, playing, refreshing and rejoining.
- Postgres storage has been tested against a real PostgreSQL 16 database. Rooms are saved, and a game in progress survives a server restart with players' cards intact.
- `node scripts/smoke.mjs <url>` checks a running deployment end to end. It passes against a local production build.
- **Not yet tested:** real iPhones and Android phones on a live HTTPS host. That's part of this job (see the checklist below).

## What the app needs from a host

| Need | Why |
|---|---|
| Node.js 20+ (22 recommended) | Runs the server |
| **Long-lived WebSocket connections** | Live gameplay (Socket.IO) |
| **Exactly one always-on instance** | Rooms live in the server's memory. Sleeping or scaling to zero drops live games, and multiple instances split rooms between them |
| PostgreSQL (recommended) | Saves rooms so a restart or redeploy doesn't end games. Without it, rooms are saved as files, which most hosts wipe on redeploy |
| HTTPS | Phone browsers need it for sharing, copy-to-clipboard and add-to-home-screen. Every option below provides it automatically |

The app is a **single process**: it serves the website and the game server on one port (`$PORT`). There's no separate frontend to deploy.

- **Build:** `npm ci && npm run build`
- **Start:** `npm start` (runs `node dist/server/server/index.js`)
- **Health check:** `GET /api/health` returns `{"ok":true,"rooms":N}`

## Recommended path: Render

The repo includes `render.yaml`, which describes a web service plus a Postgres database.

1. Push this folder to a GitHub repo. It can be private.
2. In Render: **New → Blueprint**, then select the repo. Render reads `render.yaml`, creates the service and the database, and connects them by setting `DATABASE_URL`.
3. Wait for the deploy, then open the `https://….onrender.com` address.
4. Run `node scripts/smoke.mjs https://….onrender.com`. It should end with `PASS`.

**Check before you commit to a plan.** Plans and pricing change, so confirm these on Render's site:
- `render.yaml` uses the paid **starter** web plan on purpose. Free web services sleep when idle, and a sleeping server drops live games.
- The database is set to the **free** plan. Confirm how long Render keeps free databases before relying on it. If there's a time limit, upgrade the database or switch to another Postgres provider (Neon, Supabase, etc.) by setting `DATABASE_URL` yourself.

## Other options

These all work the same way: one instance, WebSockets on, `DATABASE_URL` set.

- **Fly.io:** `fly launch --copy-config` (uses `fly.toml` and the `Dockerfile`), then `fly postgres create` and `fly postgres attach <db>`, then `fly deploy`. `fly.toml` already turns off auto-stop and keeps one machine running.
- **Railway:** create a project from the repo and add the PostgreSQL plugin. Railway sets `DATABASE_URL`. Build command: `npm run build`. Start command: `npm start`.
- **Any Docker host:** `docker build -t swoop .` then `docker run -p 3000:3000 -e DATABASE_URL=… -e FORCE_HTTPS=1 swoop`.
- **VPS:** `npm ci && npm run build && npm start` under a process manager (systemd or pm2), behind Caddy or nginx for HTTPS. nginx must forward WebSocket upgrades:
  ```nginx
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
  }
  ```
- **Won't work:** static or serverless-only hosts such as Vercel, Netlify or GitHub Pages. They can't keep a game server running.

## Environment variables

| Variable | Set it? | Notes |
|---|---|---|
| `DATABASE_URL` | **Yes** | Postgres connection string. The `rooms` table is created automatically on boot (`db/schema.sql` shows it) |
| `PGSSL` | If needed | Set to `1` if the database requires SSL but the URL has no `sslmode=require` |
| `FORCE_HTTPS` | **Yes (`1`)** | Redirects plain HTTP to HTTPS behind the platform's proxy |
| `PORT` | Usually no | Most platforms set it |
| `DATA_DIR` | Only without Postgres | Folder for JSON room files. Must be on a persistent disk |
| `CORS_ORIGIN`, `VITE_SERVER_URL` | No | Only for hosting the website and the server on different domains, which this setup doesn't do |

## Custom domain (optional)

Add the domain in the platform's dashboard and create the DNS record it shows you. The platform issues the certificate. Nothing in the app changes: invite links and QR codes use whatever address the site was opened from.

## Launch checklist

Work through these after deploying:

- [ ] `node scripts/smoke.mjs https://<live-url>` prints `PASS`.
- [ ] On an **iPhone (Safari)**, host a room. On an **Android phone (Chrome)**, join by scanning the QR code. Play a few turns, and check both screens show the same pile.
- [ ] A third device joins by typing the six-character code.
- [ ] Refresh one phone mid-game. It should come back to the same seat with the same cards.
- [ ] Switch a phone to another app for about 30 seconds, then come back. It should reconnect by itself.
- [ ] Redeploy or restart the service mid-game. Players should be able to rejoin the same game (this confirms Postgres is connected).
- [ ] Turn a phone sideways. Landscape should be playable.
- [ ] Solo mode works, and **Pause → Save & exit → Resume Game** restores the game.

## If something goes wrong

- **"Connecting to the server…" never finishes, or the smoke test fails at "WebSocket connected":** WebSockets are blocked somewhere. Check the platform's WebSocket setting or the proxy's upgrade headers.
- **Rooms vanish after a restart or redeploy:** `DATABASE_URL` isn't set, or the app can't reach the database. Check the startup logs.
- **Players get randomly kicked, or rooms sometimes "don't exist":** more than one instance is running. Scale down to exactly one.
- **Games drop after people stop playing for a while:** the service is sleeping. Use an always-on plan or setting.
- **Postgres SSL errors on boot:** add `?sslmode=require` to the URL, or set `PGSSL=1`.

## Out of scope for hosting

Leave the game rules and engine alone. The rule interpretations are deliberate (README → "Rule interpretations"). If something in gameplay looks wrong, report it to the owner instead of changing the code.
