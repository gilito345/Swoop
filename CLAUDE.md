# Swoop — notes for Claude

Swoop is a finished, tested web card game: a React/TypeScript client plus an authoritative game server whose decisions are final. It's hosted as a static site on **GitHub Pages**, with the game server as a **Supabase Edge Function** (Postgres storage, Realtime change signals). `HOSTING.md` explains the setup and how it works.

## Commands
- `npm install` then `npm run dev`: Vite client on :5173 (online play needs `.env` with the Supabase URL and key)
- `npm run build`: website into `dist/client` (`VITE_BASE`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY` are set by the workflow)
- `npm run build:function`: bundles `src/shared` into `supabase/functions/swoop/service.js` (generated, gitignored)
- `npm test`: Vitest (rules, AI, multiplayer against an in-memory store)
- `npm run test:e2e`: Playwright solo test. Run `npx playwright install chromium` first, or set `CHROME_PATH`
- `npm run typecheck`
- `node scripts/smoke.mjs <supabase-url> <public-key> [site-url]`: checks a live deployment end to end

## Layout
- `src/shared/`: rules engine, AI, protocol, plus `roomcore.ts` (room logic as pure functions), `service.ts` (request handling over a `Repo` interface) and `security.ts`. Used by both the function and the client
- `supabase/functions/swoop/index.ts`: the Deno entry point. Postgres repo with a row lock per room, `realtime.send` broadcast, CORS
- `src/client/lib/supabase.ts`: HTTPS calls to the function, plus a minimal Realtime (Phoenix) websocket client
- `src/client/lib/controllers.ts`: `useRemote` (heartbeat, ticks at `dueAt`, versioned views)
- `.github/workflows/deploy.yml`: test → deploy function → build → Pages → smoke test
- `src/shared/lookahead.ts`: Super Hard's move choice. Plays out the rest of the hand from guessed hidden cards (only what that seat can see, plus `memory.ts`: who publicly collected what) for Super Hard's best 3 heuristic options, 250 ms budget. `ai.ts` holds the heuristics (Easy–Hard use them directly)
- `src/shared/training.ts`: recording human moves vs Super Hard's top choice (online: roomcore/service → `swoop_moves` / `swoop_hands`; solo: `src/client/lib/training.ts` uploads batches via `log:upload`). Opt-out: Settings → Help improve the AI
- `scripts/export-training.mjs` / `scripts/analyze-training.mjs`: download the recordings and summarise where good players disagree with Super Hard. The repo is PUBLIC: never print names or positions in Actions logs or artifacts (`.github/workflows/export-training.yml` prints counts only)

## Constraints that matter
- The server is stateless. Every request loads the room under `select … for update`, applies one op plus at most one due automatic step (`runDue`), recomputes `dueAt` (`plan`), and saves only if something changed.
- No game data goes over Realtime, only `{ v: version }`. Phones fetch their own view. Keep it that way, because Realtime public channels are readable by anyone who knows the room code.
- Room tables have RLS on with no policies. Don't add policies that expose `data` (it contains every hand). The same goes for `swoop_moves` / `swoop_hands` (player names, positions).
- Recording must never break a game: it runs after the reply, and errors are logged and dropped.
- Don't change game rules or the engine as part of hosting work. The rule interpretations are deliberate (README → "Rule interpretations").
