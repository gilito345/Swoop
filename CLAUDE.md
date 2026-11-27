# Swoop — notes for Claude

Swoop is a finished, tested web card game: a React/TypeScript client and a Node.js + Socket.IO server whose decisions are final. The current job is **hosting it at a public URL**. Read `HOSTING.md` first: it is the brief for that work.

## Commands
- `npm install` then `npm run dev`: server on :3000 and Vite client on :5173
- `npm run build` then `npm start`: production build, a single process on `$PORT`
- `npm test`: 51 Vitest tests (rules, AI, multiplayer over real sockets)
- `npm run test:e2e`: Playwright tests. Run `npx playwright install chromium` first, or set `CHROME_PATH`
- `npm run typecheck`
- `node scripts/smoke.mjs <url>`: checks a running deployment end to end

## Layout
- `src/shared/`: rules engine, AI and socket protocol, used by both server and client
- `src/server/`: `index.ts` (HTTP + sockets), `rooms.ts` (all multiplayer logic), `store.ts` (Postgres / file / memory), `security.ts`
- `src/client/`: React app. Built output goes to `dist/client`, which the server serves
- Built server entry: `dist/server/server/index.js`

## Constraints that matter for hosting
- Room state lives in the process's memory and is saved to the store after every change. **Run exactly one instance.** Don't enable autoscaling or several replicas, and don't let the platform put the app to sleep while rooms are active.
- WebSockets must be allowed through the platform and any proxy. The client falls back to long-polling, but WebSockets are expected.
- `DATABASE_URL` switches persistence to Postgres; the table is created on boot. Without it, rooms are saved as JSON under `DATA_DIR`, which is lost on hosts with temporary disks.
- Don't change game rules or the engine as part of hosting work. The rule interpretations are deliberate (README → "Rule interpretations").
