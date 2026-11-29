# Hosting brief — Swoop (GitHub Pages + Supabase)

**Goal:** a public HTTPS address where friends open the site on their phones, create or join a private room, and play together in real time. Nobody needs an account, an app install or any setup on their own device.

**Cost:** $0 on the free plans of GitHub and Supabase.

## How it's put together

| Piece | Where it runs | What it does |
|---|---|---|
| Website | **GitHub Pages** (`https://<user>.github.io/<repo>/`) | The game screens, solo mode and AI. Static files only. |
| Game server | **Supabase Edge Function** `swoop` | Deals the cards, checks every move, plays AI turns, scoring, chat. Sends each phone only its own hand. |
| Storage | **Supabase Postgres** (`swoop_rooms`, `swoop_presence`) | Rooms and games in progress. Tables are created automatically. Row Level Security is on with no policies, so the public key can't read them. |
| Live updates | **Supabase Realtime** (public channel `swoop:<ROOM>`) | After every change, a tiny "the room changed" signal (just a version number). Each phone then fetches its own private view. No cards ever go over Realtime. |

The **GitHub Action** (`.github/workflows/deploy.yml`) runs on every push to `main`. It runs the tests, deploys the Edge Function, builds the site and publishes it to Pages. Then it runs the smoke test against the live site.

### What changed from the original Socket.IO server
The rules engine (`src/shared/engine.ts`) and AI (`src/shared/ai.ts`) are unchanged. The room logic from `src/server/rooms.ts` was ported to `src/shared/roomcore.ts`, which runs inside a stateless function:
- **Timers → due times.** The room stores when the next automatic step is due (an AI move 1.1 s after the last change, a turn-timer expiry, a grace period ending). Phones ask the server to "tick" at that moment. The first connected player's phone ticks on time; the others are a fallback 2.5 s later.
- **Sockets → presence.** Each phone sends a heartbeat every 8 s (every 3 s if Realtime is down). A player counts as disconnected after 25 s of silence, and then the original grace period, AI cover and reclaim rules apply.
- **One request at a time per room.** Each request locks the room's row (`select … for update`), so simultaneous moves apply in order, the same way the single-threaded server did.

## One-time setup (about 10 minutes, all doable from a phone browser)

1. **Create a Supabase project** at [supabase.com/dashboard](https://supabase.com/dashboard). Any name and region work, and you won't need the database password.
   - Copy the **Project ID** (also called the project ref, e.g. `abcdefghijklmnopqrst`). You'll find it under Project Settings → General.
2. **Create a Supabase access token** at [supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens) → *Generate new token*. Copy it. GitHub uses it to deploy the game server.
3. **Create a public GitHub repo** (e.g. `swoop`) and push this folder to it. Free GitHub accounts only get Pages for **public** repos. That's fine, because there are no secrets in the code.
4. In the repo, open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `SUPABASE_ACCESS_TOKEN`: the token from step 2
   - `SUPABASE_PROJECT_REF`: the Project ID from step 1
5. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
6. **Actions tab → Deploy Swoop → Run workflow**, or push any commit. It takes about 3 minutes. When it's green, the last step ("Smoke test the live site") shows `PASS`, and the site is at `https://<user>.github.io/<repo>/`.

Optional: if the workflow says it can't find the public key, add a third secret, `SUPABASE_PUBLIC_KEY`. Its value is the **Publishable key** from Supabase → Project Settings → API Keys.

## Checking a deployment by hand

```bash
node scripts/smoke.mjs https://<ref>.supabase.co <publishable-key> https://<user>.github.io/<repo>/
```
It checks the server, the website, a full create/join/start round-trip, hidden hands, the Realtime signal, that room tables aren't readable with the public key, and rejoining. It ends with `PASS`.

## Launch checklist (real phones)

- [ ] The Action's smoke test prints `PASS`.
- [ ] On an **iPhone (Safari)**, host a room. On an **Android phone (Chrome)**, join by scanning the QR code. Play a few turns, and check both screens show the same pile.
- [ ] A third device joins by typing the six-character code.
- [ ] Refresh one phone mid-game. It should come back to the same seat with the same cards.
- [ ] Switch a phone to another app for about 30 seconds, then come back. It should reconnect by itself. Other players will briefly see it as "Offline".
- [ ] Turn a phone sideways. Landscape should be playable.
- [ ] Solo mode works, and **Pause → Save & exit → Resume Game** restores the game.

## Things to know about the free plans

- **Supabase pauses free projects after a week with no activity.** If the game won't connect after a break, open the Supabase dashboard and restore the project. Rooms older than 6 hours are cleaned up anyway.
- Usage limits are far above what a few friends will use. Each move is one function call plus one quick fetch per phone, and the free plan includes 500,000 function calls and 2 million Realtime messages a month.

## If something goes wrong

- **The Action fails at "Check the one-time setup":** the two secrets are missing or misnamed.
- **The Action fails at "Deploy the game server":** the access token or project ref is wrong, or the project is paused.
- **The Action fails at "Publish on GitHub Pages":** Pages isn't set to "GitHub Actions" (step 5), or the repo is private on a free account.
- **"Online play is not set up on this site yet":** the site was built without the Supabase settings. Re-run the Action.
- **The smoke test fails at "realtime":** in Supabase → Realtime → Settings, make sure public channels are allowed (not "private channels only"). The game still works without Realtime, because phones fall back to checking every 3 seconds, but it feels slower.
- **Players seem stuck waiting on an AI turn:** that turn runs when a phone asks for it. If every phone is in the background, the table waits until someone comes back. That's by design.
- **Function logs:** Supabase dashboard → Edge Functions → `swoop` → Logs.

## Local development

```bash
npm install
cp .env.example .env      # fill in your Supabase URL and publishable key
npm run dev               # website on http://localhost:5173, talking to your Supabase game server
npm test                  # rules, AI and multiplayer tests (no Supabase needed)
```
To deploy the function by hand: `npm run build:function && npx supabase functions deploy swoop --project-ref <ref> --no-verify-jwt`.

## Out of scope for hosting

Leave the game rules and engine alone. The rule interpretations are deliberate (README → "Rule interpretations"). If something in gameplay looks wrong, report it to the owner instead of changing the code.

## Recorded moves (improving the Super Hard AI)

The game records human moves to help improve the Super Hard AI. For each move it notes what Super Hard would have done instead and keeps the position whenever the two differ. It also records each player's hand results, so analysis can focus on players who play well. Records include the player's display name. They're stored in two private tables, `swoop_moves` and `swoop_hands`, created automatically and locked like the room tables. Players can switch recording off in Settings → Help improve the AI.

Your repository is public, so the data is never put in GitHub (Actions logs and artifacts are readable by anyone). To look at it, connect Supabase in Claude and ask Claude, or export the two tables as CSV from the Supabase Table Editor and run `node scripts/analyze-training.mjs swoop_moves.csv swoop_hands.csv`. **Actions → Check AI training data** prints only counts, which is handy for checking that records are arriving.
