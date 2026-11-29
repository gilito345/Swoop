// Summarise recorded human moves against the Super Hard AI, focusing on players who play well.
//
// Usage:
//   node scripts/analyze-training.mjs training-export.json            (from scripts/export-training.mjs)
//   node scripts/analyze-training.mjs swoop_moves.csv swoop_hands.csv  (CSV exports from the Supabase dashboard)
// Options: --min-hands 3 --max-avg 20   A "good player" has at least min-hands recorded hands and averages at
//          most max-avg points per hand. A move also counts as good if the player went on to win that hand.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? Number(args.splice(i, 2)[1]) : def; };
const MIN_HANDS = opt('min-hands', 3);
const MAX_AVG = opt('max-avg', 20);
// --json <dir>: also write the tables as JSON files ({rows, meta}) for the tracking dashboard.
const jsonDir = (() => { const i = args.indexOf('--json'); return i >= 0 ? args.splice(i, 2)[1] : null; })();
if (!args.length) { console.error('Usage: node scripts/analyze-training.mjs <export.json> | <moves.csv> <hands.csv>'); process.exit(2); }

// ---------------------------------------------------------------- load
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = ''; if (row.some((c) => c !== '')) rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const bool = (v) => v === true || v === 'true' || v === 't';
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

let moves, hands;
if (args[0].endsWith('.json')) ({ moves, hands } = JSON.parse(readFileSync(args[0], 'utf8')));
else { moves = parseCsv(readFileSync(args[0], 'utf8')); hands = args[1] ? parseCsv(readFileSync(args[1], 'utf8')) : []; }
moves = moves.map((m) => ({ ...m, hand: num(m.hand), seat: num(m.seat), agreed: bool(m.agreed), gap: num(m.gap), data: typeof m.data === 'string' && m.data ? JSON.parse(m.data) : m.data ?? null }))
  .filter((m) => m.name !== 'smoke-test');
hands = hands.map((h) => ({ ...h, hand: num(h.hand), seat: num(h.seat), won: bool(h.won), points: num(h.points), total: num(h.total), place: num(h.place) }))
  .filter((h) => h.name !== 'smoke-test');

// ---------------------------------------------------------------- who plays well
const key = (x) => `${x.source}|${x.room ?? ''}|${x.game}|${x.hand}|${x.seat}`;
const handByKey = new Map(hands.map((h) => [key(h), h]));
const players = new Map(); // by name (names are what people recognise; the same person on two phones merges)
for (const h of hands) {
  const p = players.get(h.name) ?? { name: h.name, hands: 0, wins: 0, points: 0, moves: 0, agreed: 0 };
  p.hands++; p.points += h.points; if (h.won) p.wins++;
  players.set(h.name, p);
}
for (const m of moves) {
  const p = players.get(m.name) ?? { name: m.name, hands: 0, wins: 0, points: 0, moves: 0, agreed: 0 };
  p.moves++; if (m.agreed) p.agreed++;
  players.set(m.name, p);
}
const goodPlayer = (name) => { const p = players.get(name); return !!p && p.hands >= MIN_HANDS && p.points / p.hands <= MAX_AVG; };
const goodMove = (m) => goodPlayer(m.name) || handByKey.get(key(m))?.won === true;

// ---------------------------------------------------------------- categorise disagreements
const parse = (label) => {
  const [kind, rest] = label.split(' ');
  const [rank, k] = (rest ?? '').split('x');
  return { kind, rank, k: Number(k) || 0 };
};
const ORDER = { A: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, J: 11, Q: 12, K: 13, JK: 14 };
function category(m) {
  const h = parse(m.human); const a = parse(m.ai);
  if (h.kind === 'swoop' && a.kind !== 'swoop') return 'human used a 10/Joker, AI held it';
  if (a.kind === 'swoop' && h.kind !== 'swoop') return 'AI used a 10/Joker, human held it';
  if (h.kind === 'collect' && a.kind !== 'collect') return 'human chose to collect the Pile, AI did not';
  if (a.kind === 'collect' && h.kind !== 'collect') return 'AI collected, human found another way';
  if (h.kind === 'mystery' || a.kind === 'mystery') return h.kind === 'mystery' ? 'human revealed a Mystery Card, AI did not' : 'AI revealed a Mystery Card, human did not';
  if (h.kind === 'pass' || a.kind === 'pass') return h.kind === 'pass' ? 'human ended the turn instead of adding' : 'human added more than the AI would';
  if (h.kind === 'add' && a.kind === 'add') return h.k > a.k ? 'human added more cards' : 'human added fewer cards';
  if (h.rank === a.rank) return h.k > a.k ? 'same rank, human played more' : 'same rank, human played fewer';
  return (ORDER[h.rank] ?? 0) > (ORDER[a.rank] ?? 0) ? 'human played a higher rank' : 'human played a lower rank';
}
function situation(m) {
  const v = m.data?.view;
  if (!v) return '';
  const me = v.players[m.seat];
  const top = v.pile.at(-1);
  const opp = Math.min(...v.players.filter((_, i) => i !== m.seat).map((p) => p.totalCards));
  return `pile ${v.pile.length}${top ? ` (top ${top.rank}, run ${v.run})` : ' (empty)'}, hand ${me.hand?.map((c) => c.rank).join(' ') ?? '?'}, ` +
    `table ${me.table.map((t) => t.faceUp?.rank ?? (t.hasMystery ? '?' : '-')).join(' ')}, fewest opp cards ${opp}`;
}

// ---------------------------------------------------------------- report
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
console.log(`# Swoop: human moves vs Super Hard\n`);
console.log(`${moves.length} moves and ${hands.length} hand results. Good player = at least ${MIN_HANDS} hands averaging ≤ ${MAX_AVG} points; a move also counts as good if that player won the hand.\n`);
console.log('## Players\n');
console.log('| Player | Hands | Wins | Avg points | Moves | Agrees with Super Hard | Good? |');
console.log('|---|---|---|---|---|---|---|');
for (const p of [...players.values()].sort((a, b) => b.hands - a.hands)) {
  console.log(`| ${p.name} | ${p.hands} | ${p.wins} | ${p.hands ? (p.points / p.hands).toFixed(1) : '–'} | ${p.moves} | ${pct(p.agreed, p.moves)} | ${goodPlayer(p.name) ? 'yes' : ''} |`);
}
const good = moves.filter(goodMove);
const goodDis = good.filter((m) => !m.agreed);
console.log(`\n## Good players' moves\n\n${good.length} moves, ${pct(good.length - goodDis.length, good.length)} agree with Super Hard.\n`);
const cats = new Map();
for (const m of goodDis) { const c = category(m); const e = cats.get(c) ?? { n: 0, gap: 0 }; e.n++; e.gap += m.gap ?? 0; cats.set(c, e); }
console.log('| When good players disagree | Times | Avg gap |');
console.log('|---|---|---|');
for (const [c, e] of [...cats].sort((a, b) => b[1].n - a[1].n)) console.log(`| ${c} | ${e.n} | ${(e.gap / e.n).toFixed(1)} |`);
console.log(`\n## Biggest disagreements (good players)\n\nThe AI thought the human's move was worst in these. Worth checking whether the human saw something it missed.\n`);
for (const m of [...goodDis].sort((a, b) => (b.gap ?? 0) - (a.gap ?? 0)).slice(0, 15)) {
  console.log(`- **${m.name}** (hand ${m.hand}${handByKey.get(key(m))?.won ? ', won it' : ''}): played \`${m.human}\`, Super Hard wanted \`${m.ai}\` (gap ${m.gap ?? '?'}). ${situation(m)}`);
}

// ---------------------------------------------------------------- JSON tables for the dashboard
if (jsonDir) {
  mkdirSync(jsonDir, { recursive: true });
  const code = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const meta = (what) => [
    { label: 'What', value: what },
    { label: 'Good player', value: `at least ${MIN_HANDS} hands averaging at most ${MAX_AVG} points a hand, or a move in a hand they won` },
    { label: 'Input', value: 'swoop_moves and swoop_hands tables (Supabase), test records left out' },
    { label: 'analyze-training.mjs', value: code, type: 'code', lang: 'javascript' }
  ];
  const write = (name, rows, what) => writeFileSync(`${jsonDir}/${name}.json`, JSON.stringify({ rows, meta: meta(what) }));
  const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
  const latest = [...moves, ...hands].map((x) => x.at).filter(Boolean).sort().at(-1) ?? null;
  write('summary', [{
    moves: moves.length, hands: hands.length, players: players.size,
    good_moves: good.length, good_agreed: good.length - goodDis.length,
    good_agree_pct: good.length ? round(((good.length - goodDis.length) / good.length) * 100, 0) : null,
    latest_record: latest
  }], 'Totals across all recorded moves and hands');
  write('players', [...players.values()].sort((a, b) => b.hands - a.hands || b.moves - a.moves).map((p) => ({
    player: p.name, hands: p.hands, wins: p.wins, avg_points: p.hands ? round(p.points / p.hands) : null,
    moves: p.moves, agree_pct: p.moves ? round((p.agreed / p.moves) * 100, 0) : null, good: goodPlayer(p.name) ? 'yes' : 'no'
  })), 'One row per player name');
  write('categories', [...cats].sort((a, b) => b[1].n - a[1].n).map(([c, e]) => ({ category: c, times: e.n, avg_gap: round(e.gap / e.n) })),
    "How good players' moves differ from Super Hard's choice");
  write('top', [...goodDis].sort((a, b) => (b.gap ?? 0) - (a.gap ?? 0)).slice(0, 25).map((m, i) => ({
    rank: i + 1, player: m.name, hand: m.hand, won_hand: handByKey.get(key(m))?.won ? 'yes' : 'no', played: m.human, super_hard: m.ai,
    gap: m.gap, situation: situation(m), at: m.at ?? null
  })), "Good players' moves Super Hard disliked most (largest score gap)");
}
