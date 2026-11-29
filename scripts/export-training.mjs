// Download the recorded human moves and hand results (for improving the Super Hard AI) to training-export.json.
//
// Usage (the "Export AI training data" GitHub Action runs this):
//   SUPABASE_ACCESS_TOKEN=... SUPABASE_PROJECT_REF=... node scripts/export-training.mjs [out.json]
// Uses the Supabase Management API's SQL endpoint. If that's not allowed for your access token, export the
// swoop_moves and swoop_hands tables as CSV from the Supabase dashboard (Table Editor → Export) instead;
// scripts/analyze-training.mjs reads either.
import { writeFileSync } from 'node:fs';

const ref = process.env.SUPABASE_PROJECT_REF;
const token = process.env.SUPABASE_ACCESS_TOKEN;
const out = process.argv[2] ?? 'training-export.json';
if (!ref || !token) { console.error('Set SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF.'); process.exit(2); }

async function query(sql) {
  const attempts = [
    [`https://api.supabase.com/v1/projects/${ref}/database/query`, { query: sql, read_only: true }],
    [`https://api.supabase.com/v1/projects/${ref}/database/query/read-only`, { query: sql }]
  ];
  const errors = [];
  for (const [url, body] of attempts) {
    const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    if (res.ok) return JSON.parse(text);
    errors.push(`${url.split('/database/')[1]}: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  throw new Error(errors.join('\n'));
}

try {
  const moves = await query('select id, at, source, room, game, hand, seat, player, name, human, ai, agreed, gap, data from public.swoop_moves order by id');
  const hands = await query('select id, at, source, room, game, hand, seat, player, name, won, points, total, place from public.swoop_hands order by id');
  writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), moves, hands }));
  console.log(`Exported ${moves.length} moves and ${hands.length} hand results to ${out}`);
} catch (e) {
  console.error(`::error::Could not query the database through the Management API.\n${e.message}\n` +
    'Give the access token database read permission, or export swoop_moves and swoop_hands as CSV from the Supabase dashboard.');
  process.exit(1);
}
