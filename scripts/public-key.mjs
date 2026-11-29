// Prints `key=<public API key>` (and `region=`) for the GitHub Action. The public key (publishable, or the legacy anon key)
// is meant to be shipped in websites; Row Level Security keeps the room tables private.
// Uses the SUPABASE_PUBLIC_KEY secret if set, otherwise asks the Supabase Management API (then the CLI).
import { execFileSync } from 'node:child_process';

const ref = process.env.SUPABASE_PROJECT_REF;
const token = process.env.SUPABASE_ACCESS_TOKEN;

// Also print `region=<database region>` (e.g. us-east-1). The website asks Supabase to run the game server in
// that region, next to the database: each move makes several database round trips, so this matters a lot.
// Override with the SUPABASE_REGION secret; empty means "nearest region" (the old behaviour).
let region = process.env.SUPABASE_REGION?.trim() ?? '';
if (!region) {
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) region = String((await res.json()).region ?? '');
    else console.error(`Could not look up the project region (HTTP ${res.status}); the game server will run in the nearest region.`);
  } catch (e) { console.error('Region lookup failed:', e.message); }
}
if (!/^[a-z]{2}-[a-z]+-\d$/.test(region)) region = '';
console.error(`Database region: ${region || 'unknown'}`);
console.log(`region=${region}`);

const fromSecret = process.env.SUPABASE_PUBLIC_KEY?.trim();
if (fromSecret) { console.log(`key=${fromSecret}`); process.exit(0); }
const val = (k) => k?.api_key ?? k?.key ?? k?.apiKey ?? '';
const choose = (keys) => {
  const ok = keys.filter((k) => val(k));
  return val(ok.find((k) => k.type === 'publishable') ?? ok.find((k) => k.name === 'anon' || k.id === 'anon'));
};

let key = '';
try {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.ok) key = choose(await res.json());
  else console.error(`Management API answered HTTP ${res.status}; trying the CLI.`);
} catch (e) {
  console.error('Management API request failed; trying the CLI.', e.message);
}
for (const args of [['--project-ref', ref], [`--remote=${ref}`]]) {
  if (key) break;
  try {
    const out = execFileSync('npx', ['supabase', 'projects', 'api-keys', ...args, '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    try { const list = JSON.parse(out); key = choose(Array.isArray(list) ? list : list.keys ?? []); }
    catch { key = out.match(/sb_publishable_[A-Za-z0-9_-]+/)?.[0] ?? ''; }
  } catch { /* try the next form */ }
}
if (!key) {
  console.error('::error::Could not find the project\'s public key. Add it as the SUPABASE_PUBLIC_KEY repository secret (Supabase > Project Settings > API Keys > Publishable key).');
  process.exit(1);
}
console.log(`key=${key}`);
