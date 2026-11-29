# SWOOP — Online Multiplayer Card Game

A complete, deployable web version of **Swoop**: play solo against strategic AI opponents, or host a private room and play in real time with friends on their own phones, tablets or computers. No download or account needed.

- **Solo:** you against 3 AI opponents (Easy / Medium / Hard / Super Hard). The game saves automatically, so you can pause and pick it up later. Super Hard was hand-trained by Gilito: it plays Hard plus a "keep your low cards for later" strategy. It counts the turns it needs to clear its cards, plays its highest legal card, reveals Mystery Cards early, uses 10s and Jokers freely and takes "free" collects. In AI-vs-AI games it beats Hard about 99% of the time.
- **Tutorial:** nine short interactive lessons on the real table with prepared deals, from the main menu. It's also offered the first time someone deals a solo game.
- **Online:** 2–4 humans in a private room. AI fills any empty seats. Friends join with a link, a six-character code or a QR code.
- **Authoritative server:** the game server (a Supabase Edge Function) does all shuffling, move checking and scoring. Each browser only ever receives its own hand and public cards. Nobody can see hidden cards, not even the host or the AI.
- **Mobile-first:** works in portrait and landscape and respects screen notches. Cards are large enough to tap, and a big hand scrolls sideways. You can add it to your home screen as an app (PWA), but you don't have to install anything.

---

> **Putting this online?** Start with [HOSTING.md](HOSTING.md).

## Quick start (local)

Requires **Node.js 20+**.

```bash
npm install
npm run dev          # website on :5173 (hot reload); solo works right away
```

Open http://localhost:5173. Online play talks to the game server on Supabase: copy `.env.example` to `.env` and fill in your project's URL and publishable key (see [HOSTING.md](HOSTING.md)).

## Tests

```bash
npm test                         # Vitest: 37 rule/AI tests, 7 AI strategy tests, 18 tutorial tests, 17 multiplayer tests
npx playwright install chromium  # once
npm run test:e2e                 # Playwright: a solo hand and the whole tutorial through the UI at phone sizes
```

What the tests cover:

- **Rules:** deck composition and the deal (19 cards each, 32 undealt). Swoops from four of a kind built up across several turns, four played by one player, a Swoop on an empty pile, and back-to-back Swoops. Collecting a pile that contains matching cards and then Swooping. Mystery Cards that reveal higher than the pile, that trigger a Swoop, and that are played at the start of a turn only. Winning with a Mystery Card and winning with a 10 or Joker. Several players passing the end score at once. Tied final scores. All 8 combinations of the optional rules, played as complete AI-vs-AI games, with a check after every move that all 108 cards are accounted for.
- **Multiplayer:** the game server's request handler, run against an in-memory store with a controllable clock, with several simulated phones. Checks that no hidden cards or token hashes leak. Moves that are out of turn, duplicated, stale, use someone else's cards or are malformed are rejected. When moves arrive at the same moment, only one is accepted. Four humans stay in sync through a whole hand. A mixed human/AI game runs through to a rematch in the same room. AI moves wait for their pacing delay and run when a phone ticks. Also tested: refreshing and rejoining, a player going quiet (marked disconnected, then AI cover after the grace period, then the host replaces them with AI, then they take the seat back), host transfer on leaving and after the grace period, the turn timer, versioning and change signals, and chat moderation, muting and rate limits.
- **Tutorial:** every lesson's prepared deal is checked against the real rules engine. Each "Show me" move must be legal and complete its step, and the common wrong moves must be caught with an explanation.
- **After deploying:** `node scripts/smoke.mjs <supabase-url> <publishable-key> [site-url]` checks the live deployment end to end, including Realtime and that room data isn't readable with the public key. The deploy workflow runs it automatically.

## Hosting

The website is static and goes on **GitHub Pages**. The game server is a **Supabase Edge Function** with Postgres storage and Realtime change signals. A GitHub Action deploys both on every push. Setup, the reasoning behind it and troubleshooting are in **[HOSTING.md](HOSTING.md)**.

### Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `VITE_SUPABASE_URL` | website build | `https://<project-ref>.supabase.co`. Set by the deploy workflow, or in `.env` for local dev. |
| `VITE_SUPABASE_KEY` | website build | The project's public (publishable / anon) key. Safe to ship in a website. |
| `VITE_BASE` | website build | Sub-path the site is served from (`/<repo>/` on GitHub Pages). Set by the workflow. |
| `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` | GitHub repo secrets | Let the workflow deploy the function and look up the public key. |
| `SUPABASE_DB_URL` | Edge Function (automatic) | Supabase provides it. The function connects to Postgres with it. |

## Project structure

```
src/
  shared/            Code used by both the game server and the browser
    types.ts         Card, settings, state, view and action types
    engine.ts        The rules engine: deal, moves, Swoops, collecting, Mystery Cards, scoring, per-player views
    ai.ts            Strategic AI that only sees what a player could legitimately see
    protocol.ts      Request names and view types, quick messages, reactions
    roomcore.ts      Room logic: lobby, host controls, authoritative game flow, AI turns, turn timer,
                     disconnect grace / AI cover / reclaim, host transfer, chat, rematch (as pure functions)
    service.ts       Request handling: authentication by session token, one-at-a-time per room, private views
    security.ts      Room codes, session tokens (stored hashed), sanitising, profanity filter (Web Crypto)
  client/
    App.tsx          Screens and routing (menu, solo, host/join, lobby, table)
    components/      Card, Table (game UI + animations), overlays (summaries, rules), panels (settings, chat, stats)
    screens/         Menu, setup, host/join, lobby (invite link, QR code), tutorial
    lib/             Solo and online game controllers, tutorial lessons, Supabase connection, local storage, sound effects
    styles.css       Felt-table theme, responsive layout, animations
supabase/
  functions/swoop/   Edge Function: Postgres storage, row locking, Realtime signal (bundles src/shared)
  config.toml        Function settings for the Supabase CLI
.github/workflows/   deploy.yml: test, deploy function, build + publish site, smoke test
public/              PWA manifest, service worker, icons
scripts/             build-function.mjs, public-key.mjs (used by the workflow), smoke.mjs
tests/unit           Engine and AI tests
tests/integration    Multiplayer tests (game server against an in-memory store)
tests/e2e            Playwright browser test (solo)
```

## Rule interpretations

The specification leaves a few points open. This is how the engine handles them:

1. **"Start of a turn":** each turn has one opening play. A 10, a Joker or a Mystery Card can only be that opening play. The follow-up step (adding matching cards after a collect or a Mystery reveal) accepts only cards of the pile's rank, so a 10 or Joker can't be added there. A Swoop starts a new turn for the same player.
2. **Max-four rule (on):** a play may not push the run of matching cards on top of the pile past four. Before a collect, at most four cards may be played. **Off:** larger sets are allowed and still Swoop once the run reaches four.
3. **"Newly uncovered Mystery Card" rule:** a Mystery Card uncovered during your turn (including any bonus turns after a Swoop) can't be played until your next turn unless this option is on. If a Swoop bonus turn leaves you holding only blocked Mystery Cards, the bonus turn passes to the next player.
4. **Playing higher on purpose:** the server requires an explicit confirmation flag for any higher play, so nobody collects a pile by accident. The UI asks for confirmation.
5. **Adding after a Mystery reveal:** if the revealed card is played normally, you may add matching cards from your hand or face-up cards. This is always offered, limited by the max-four rule. After a forced collect, adding depends on the "add after collecting" option.
6. **Disconnections:** a player counts as disconnected when their phone stops checking in for about 25 seconds, and keeps their seat. If it's their turn, the AI plays it once the grace period runs out. The host can hand the seat to the AI at any time, and the player takes it back at the next turn change after they return. If everyone disconnects, the table freezes until someone comes back. Choosing **Leave** with confirmation is permanent: the AI takes the seat for the rest of the game.

## Security and fair play

- Shuffling uses the Web Crypto random generator (unbiased). Card IDs are random for each hand, so an ID never gives away the card.
- Each player gets their own view. Other players' hands, Mystery Card values and undealt cards never reach a browser, including the host's and the AI's (the AI works only from a player's view).
- Every move is applied to a copy of the authoritative state and only committed if it's valid. Requests include an action ID and the expected state sequence number, so duplicate and stale requests are rejected.
- Session tokens are random 192-bit values. The server stores only their SHA-256 hashes, and players rejoin with the token kept in their browser.
- Chat is rate-limited per player, and the number of open rooms is capped. Names and chat are sanitised, chat runs through a profanity filter, and the host can mute a player.
- Rooms expire after 30 minutes with nobody connected, or after 6 hours of inactivity. Rooms lock when the game starts. Room data lives in Postgres tables with Row Level Security on and no policies, so only the game server can read it. GitHub Pages and Supabase both serve HTTPS only.

## Statistics and saved data

Saved in the browser's local storage on each device: preferences (name, avatar, sound, animation speed, chat visibility, muted players), statistics (games, wins, multiplayer, hands won, Swoops by type, piles collected, largest pile, average penalty per hand, lowest final score), the solo game in progress, and the multiplayer session token for rejoining.
