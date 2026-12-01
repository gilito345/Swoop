// Tiny translation layer. English text is the key: t('Play Solo') returns the Spanish text when Spanish is on,
// and falls back to the English if a line has no translation. Use {name} placeholders for values.
// The whole app re-renders when the language preference changes (App sets the language before rendering).
import type { Card, Difficulty, GameEvent, Rank } from '../../shared/types';
import { ES } from './i18n-es';

export type Lang = 'en' | 'es';
export const LANGS: { id: Lang; label: string }[] = [{ id: 'en', label: 'English' }, { id: 'es', label: 'Español' }];

let lang: Lang = 'en';
export const getLang = () => lang;
export function setLang(l: Lang) {
  lang = l === 'es' ? 'es' : 'en';
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

/** The phone's language, for the first visit. */
export function detectLang(): Lang {
  try { return /^es\b/i.test(navigator.language) ? 'es' : 'en'; } catch { return 'en'; }
}

type Vars = Record<string, string | number>;
const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);

export function t(s: string, vars?: Vars): string {
  return fill(lang === 'es' ? ES[s] ?? s : s, vars);
}

/** Pick singular / plural, then translate: tn(n, '{n} card', '{n} cards'). */
export function tn(n: number, one: string, many: string, vars?: Vars): string {
  return t(n === 1 ? one : many, { n, ...vars });
}

// ---------------------------------------------------------------- messages from the server
// Server and rules-engine messages arrive in English. Fixed ones are dictionary keys; these patterns cover the rest.
const PATTERNS: [RegExp, string][] = [
  [/^Only (.+)s can be added\.$/, 'Only {0}s can be added.'],
  [/^Only (.+)s can be added now\.$/, 'Only {0}s can be added now.'],
  [/^Waiting for (.+) to be ready\.$/, 'Waiting for {0} to be ready.'],
  [/^(.+) joined\.$/, '{0} joined.'],
  [/^(.+) left - the AI takes over their seat\.$/, '{0} left - the AI takes over their seat.'],
  [/^(.+) left\.$/, '{0} left.'],
  [/^(.+) is now the host\.$/, '{0} is now the host.'],
  [/^(.+) disconnected\.$/, '{0} disconnected.'],
  [/^(.+) reconnected\.$/, '{0} reconnected.'],
  [/^(.+) is now played by the AI until they return\.$/, '{0} is now played by the AI until they return.'],
  [/^(.+) ran out of time - auto-play\.$/, '{0} ran out of time - auto-play.']
];
const RANK_FROM_NAME: Record<string, Rank> = { Ace: 'A', Jack: 'J', Queen: 'Q', King: 'K', Joker: 'JK' };

export function tServer(msg: string | undefined | null): string {
  if (!msg) return '';
  if (lang === 'en' || ES[msg]) return t(msg);
  for (const [re, key] of PATTERNS) {
    const m = msg.match(re);
    if (!m) continue;
    let v = m[1];
    if (key.startsWith('Only')) { // "Only Kings can be added." → rank name in Spanish, plural
      const r = (RANK_FROM_NAME[v] ?? v) as Rank;
      return t(key.replace('{0}s', '{0}'), { 0: rankWord(r, 2) });
    }
    return t(key, { 0: v });
  }
  return msg;
}

// ---------------------------------------------------------------- card names
const EN_RANK: Record<string, string> = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King', JK: 'Joker' };
const ES_RANK: Record<string, [string, string, 'm' | 'f']> = {
  A: ['As', 'Ases', 'm'], J: ['Jota', 'Jotas', 'f'], Q: ['Reina', 'Reinas', 'f'], K: ['Rey', 'Reyes', 'm'], JK: ['Comodín', 'Comodines', 'm'],
  2: ['2', 'doses', 'm'], 3: ['3', 'treses', 'm'], 4: ['4', 'cuatros', 'm'], 5: ['5', 'cincos', 'm'], 6: ['6', 'seises', 'm'],
  7: ['7', 'sietes', 'm'], 8: ['8', 'ochos', 'm'], 9: ['9', 'nueves', 'm'], 10: ['10', 'dieces', 'm']
};

/** "King" / "Kings", "Rey" / "Reyes", "8" / "8s" / "ochos". */
export function rankWord(r: Rank, count = 1): string {
  if (lang === 'es') { const e = ES_RANK[r]; return count === 1 ? e[0] : e[1]; }
  const n = EN_RANK[r] ?? r;
  return count === 1 ? n : `${n}s`;
}

/** "a King", "an 8", "3 Queens", "una Reina", "3 Reinas", plus "from the table". */
export function describeCards(cards: Card[], fromTable = 0): string {
  const r = cards[0].rank;
  const n = cards.length;
  let what: string;
  if (lang === 'es') {
    const e = ES_RANK[r];
    what = n === 1 ? `${e[2] === 'f' ? 'una' : 'un'} ${e[0]}` : `${n} ${e[1]}`;
  } else {
    const name = rankWord(r);
    what = n === 1 ? `${/^[A8]/.test(name) ? 'an' : 'a'} ${name}` : `${n} ${rankWord(r, 2)}`;
  }
  if (!fromTable) return what;
  if (fromTable === n) return t('{what} from the table', { what });
  return t('{what} ({k} from the table)', { what, k: fromTable });
}

export function difficultyName(d: Difficulty): string {
  return t(({ easy: 'Easy', medium: 'Medium', hard: 'Hard', superhard: 'Super Hard', lookahead: 'Look Ahead' } as const)[d]);
}

// ---------------------------------------------------------------- activity log lines
/** One line of the activity log, built from the event's details so it can be shown in either language. */
export function eventLine(e: GameEvent, name: string): string {
  if (lang === 'en') return `${name} ${e.text}`;
  const cards = e.cards ?? [];
  switch (e.type) {
    case 'play': return t('{name} played {cards}', { name, cards: describeCards(cards, e.fromTable) });
    case 'add': return t('{name} added {cards}', { name, cards: describeCards(cards, e.fromTable) });
    case 'reveal': return t('{name} revealed a Mystery {rank}', { name, rank: rankWord(cards[0].rank) });
    case 'collect': {
      const n = e.collectedCount ?? 0;
      if (e.text.startsWith('Mystery')) return tn(n, '{name}: Mystery card was higher - collected {n} card', '{name}: Mystery card was higher - collected {n} cards', { name });
      return tn(n, '{name} played {cards} and collected {n} card', '{name} played {cards} and collected {n} cards', { name, cards: describeCards(cards, e.fromTable) });
    }
    case 'swoop': {
      const r = cards[0]?.rank;
      const what = e.swoopKind === 'four' ? t('SWOOP! Four {rank}', { rank: rankWord(r, 2) }) : t('SWOOP! {rank}', { rank: rankWord(r) });
      const n = e.collectedCount ?? 0;
      return `${name} ${what} ${n ? tn(n, 'cleared {n} card', 'cleared {n} cards') : t('on an empty pile')}`;
    }
    case 'pass': return `${name} ${t(e.text)}`;
    default: return `${name} ${t(e.text)}`;
  }
}
