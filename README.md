# SWOOP — Online Multiplayer Card Game

A complete, deployable web version of **Swoop**: play solo against strategic AI opponents, or host a private room and play in real time with friends on their own phones, tablets or computers. No download or account needed.

- **Solo:** you against 3 AI opponents (Easy / Medium / Hard). The game saves automatically, so you can pause and pick it up later.
- **Online:** 2–4 humans in a private room. AI fills any empty seats. Friends join with a link, a six-character code or a QR code.
- **Authoritative server:** the server does all shuffling, move checking and scoring. Each browser only ever receives its own hand and public cards. Nobody can see hidden cards, not even the host or the AI.
- **Mobile-first:** works in portrait and landscape and respects screen notches. Cards are large enough to tap, and a big hand scrolls sideways. You can add it to your home screen as an app (PWA), but you don't have to install anything.

---

> **Putting this online?** Start with [HOSTING.md](HOSTING.md).

## Quick start (local)

Requires **Node.js 20+**.

```bash
npm install
npm run dev          # server on :3000 + Vite client on :5173 (hot reload)
```

Open http://localhost:5173. To try multiplayer on other devices on your Wi-Fi, open `http://<your-computer-ip>:5173` on each phone. The dev server listens on your network.

To run the production build locally:

```bash
npm run build
npm start            # serves the built client and the WebSocket server on :3000
```

## Tests

```bash
npm test                         # Vitest: 37 rule/AI tests + 14 multiplayer integration tests
npx playwright install chromium  # once
npm run test:e2e                 # Playwright: solo hand through the UI + two-device multiplayer
# or reuse an installed Chrome:  CHROME_PATH=/usr/bin/google-chrome npm run test:e2e
```

What the tests cover:

- **Rules:** deck composition and the deal (19 cards each, 32 undealt). Swoops from four of a kind built up across several turns, four played by one player, a Swoop on an empty pile, and back-to-back Swoops. Collecting a pile that contains matching cards and then Swooping. Mystery Cards that reveal higher than the pile, that trigger a Swoop, and that are played at the start of a turn only. Winning with a Mystery Card and winning with a 10 or Joker. Several players passing the end score at once. Tied final scores. All 8 combinations of the optional rules, played as complete AI-vs-AI games, with a check after every move that all 108 cards are accounted for.
- **Multiplayer:** using real Socket.IO clients against a real server. Checks that no hidden cards are leaked. Moves that are out of turn, duplicated, stale, use someone else's cards or are malformed are rejected. When moves arrive at the same moment, only one is accepted. Four humans stay in sync through a whole hand. A mixed human/AI game runs through to a rematch in the same room. Also tested: browser refresh and rejoin, a disconnect during your turn (AI takes over after the grace period, the host replaces the player with AI, then the player takes their seat back), host transfer, the turn timer, a server restart that keeps the game, several rooms running at once, and chat moderation, muting and rate limits.

## How to host it at a public web address

The app is a **single Node.js process**. It serves the website and runs the WebSocket game server on the same port. Any host that supports long-lived WebSocket connections works. Friends just visit the URL. Nothing needs configuring on their devices.

### Option A — Render (easiest)
1. Push this folder to a GitHub repository.
2. On https://render.com choose **New → Blueprint** and select the repo. `render.yaml` sets up a web service plus a free Postgres database.
3. When the deploy finishes, open the `https://swoop-xxxx.onrender.com` URL and share it.

### Option B — Fly.io
```bash
fly launch --copy-config      # uses fly.toml and the Dockerfile
fly postgres create && fly postgres attach <db-name>   # sets DATABASE_URL
fly deploy
```

### Option C — Railway / any Docker host / a VPS
- **Docker:** `docker build -t swoop . && docker run -p 3000:3000 -e DATABASE_URL=... swoop`
- **Railway:** create a project from the repo and add a PostgreSQL plugin. Railway sets `DATABASE_URL` for you. The build command is `npm run build` and the start command is `npm start`.
- **VPS:** `npm ci && npm run build && npm start` behind nginx or Caddy for HTTPS. If you use nginx, pass the WebSocket upgrade headers (`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`).

**HTTPS:** every host above gives you HTTPS automatically. Set `FORCE_HTTPS=1` to redirect any plain-HTTP requests. HTTPS also turns on secure-context browser features (clipboard, share sheet, service worker).

**Scaling note:** room state is held in the server's memory and saved to Postgres after every change, so it survives restarts. One instance comfortably handles many rooms at once. Run **one instance**. Running several would need sticky sessions plus a Socket.IO adapter, which isn't included.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP/WebSocket port (usually set by the host). |
| `DATABASE_URL` | – | PostgreSQL connection string. When set, rooms are stored in the `rooms` table, which is created automatically (see `db/schema.sql`). |
| `PGSSL` | – | Set to `1` to force SSL for Postgres when the URL has no `sslmode`. |
| `DATA_DIR` | `./data/rooms` | Where rooms are saved as JSON files when there's no database. Fine for a single VPS. |
| `STORE` | – | `memory` disables persistence (tests). |
| `FORCE_HTTPS` | – | `1` redirects `http://` to `https://` behind a TLS proxy. |
| `CORS_ORIGIN` | – | A comma-separated list of allowed origins, only if the frontend is hosted on a different domain. |
| `VITE_SERVER_URL` | same origin | Build-time setting. Points a separately hosted frontend at the server. |

See `.env.example`.

## Project structure

```
src/
  shared/            Code used by both server and browser
    types.ts         Card, settings, state, view and action types
    engine.ts        The rules engine: deal, moves, Swoops, collecting, Mystery Cards, scoring, per-player views
    ai.ts            Strategic AI that only sees what a player could legitimately see
    protocol.ts      Socket event contracts, quick messages, reactions
  server/
    index.ts         Express + Socket.IO bootstrap, health and room endpoints, static hosting
    rooms.ts         Room manager: lobby, host controls, authoritative game flow, AI turns,
                     turn timer, disconnect grace / AI cover / reclaim, host transfer, chat, rematch
    store.ts         Persistence: PostgreSQL, JSON files or memory
    security.ts      Room codes, session tokens (stored hashed), sanitising, profanity filter, rate limiting
  client/
    App.tsx          Screens and routing (menu, solo, host/join, lobby, table)
    components/      Card, Table (game UI + animations), overlays (summaries, rules), panels (settings, chat, stats)
    screens/         Menu, setup, host/join, lobby (invite link, QR code)
    lib/             Solo and remote game controllers, local storage, synthesized sound effects
    styles.css       Felt-table theme, responsive layout, animations
public/              PWA manifest, service worker, icons
tests/unit           Engine and AI tests
tests/integration    Multiplayer server tests (real sockets)
tests/e2e            Playwright browser tests
db/schema.sql        Postgres schema
```

## Rule interpretations

The specification leaves a few points open. This is how the engine handles them:

1. **"Start of a turn":** each turn has one opening play. A 10, a Joker or a Mystery Card can only be that opening play. The follow-up step (adding matching cards after a collect or a Mystery reveal) accepts only cards of the pile's rank, so a 10 or Joker can't be added there. A Swoop starts a new turn for the same player.
2. **Max-four rule (on):** a play may not push the run of matching cards on top of the pile past four. Before a collect, at most four cards may be played. **Off:** larger sets are allowed and still Swoop once the run reaches four.
3. **"Newly uncovered Mystery Card" rule:** a Mystery Card uncovered during your turn (including any bonus turns after a Swoop) can't be played until your next turn unless this option is on. If a Swoop bonus turn leaves you holding only blocked Mystery Cards, the bonus turn passes to the next player.
4. **Playing higher on purpose:** the server requires an explicit confirmation flag for any higher play, so nobody collects a pile by accident. The UI asks for confirmation.
5. **Adding after a Mystery reveal:** if the revealed card is played normally, you may add matching cards from your hand or face-up cards. This is always offered, limited by the max-four rule. After a forced collect, adding depends on the "add after collecting" option.
6. **Disconnections:** a disconnected player keeps their seat. If it's their turn, the AI plays it once the grace period runs out. The host can hand the seat to the AI at any time, and the player takes it back at the next turn change after they return. If everyone disconnects, the table freezes until someone comes back. Choosing **Leave** with confirmation is permanent: the AI takes the seat for the rest of the game.

## Security and fair play

- Shuffling uses `crypto.randomInt`. Card IDs are random for each hand, so an ID never gives away the card.
- Each player gets their own view. Other players' hands, Mystery Card values and undealt cards never reach a browser, including the host's and the AI's (the AI works only from a player's view).
- Every move is applied to a copy of the authoritative state and only committed if it's valid. Requests include an action ID and the expected state sequence number, so duplicate and stale requests are rejected.
- Session tokens are random 192-bit values. The server stores only their SHA-256 hashes, and players rejoin with the token kept in their browser.
- Rate limits apply per socket (actions), per player (chat) and per IP (room creation). Names and chat are sanitised, chat runs through a profanity filter, and the host can mute a player.
- Rooms expire after 30 minutes with nobody connected, or after 6 hours of inactivity. Rooms lock when the game starts. Security headers are set and HTTPS can be enforced.

## Statistics and saved data

Saved in the browser's local storage on each device: preferences (name, avatar, sound, animation speed, chat visibility, muted players), statistics (games, wins, multiplayer, hands won, Swoops by type, piles collected, largest pile, average penalty per hand, lowest final score), the solo game in progress, and the multiplayer session token for rejoining.
