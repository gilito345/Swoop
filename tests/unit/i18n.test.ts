import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ES } from '../../src/client/lib/i18n-es';
import { describeCards, eventLine, setLang, t, tServer } from '../../src/client/lib/i18n';
import { LESSONS } from '../../src/client/lib/tutorial';
import { QUICK_MESSAGES } from '../../src/shared/protocol';
import { cards } from './helpers';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
});
const STR = String.raw`('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")`;
const unq = (s: string) => s.slice(1, -1).replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, '\n');
/** Strings that read the same in both languages. */
const SAME = new Set(['', '–', 'Avatar', 'Chat', 'Error', 'Tutorial', 'Normal', '30s', '60s', '120s', '1m', '2m', '5m', '100', '200', '300', '500']);
const missing = (keys: string[]) => keys.filter((k) => !SAME.has(k) && !(k in ES));

describe('Spanish translations', () => {
  it('cover every t() / tn() string in the app', () => {
    const keys: string[] = [];
    for (const f of files(join(SRC, 'client'))) {
      if (f.endsWith('i18n-es.ts')) continue;
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(new RegExp(String.raw`\bt\(\s*` + STR, 'g'))) keys.push(unq(m[1]));
      for (const m of s.matchAll(new RegExp(String.raw`\btn\([^,]+,\s*` + STR + String.raw`\s*,\s*` + STR, 'g'))) keys.push(unq(m[1]), unq(m[2]));
    }
    expect(keys.length).toBeGreaterThan(150);
    expect(missing(keys)).toEqual([]);
  });

  it('cover the tutorial, rules, quick chat and server messages', () => {
    const keys: string[] = [...QUICK_MESSAGES, 'Easy', 'Medium', 'Hard', 'Super Hard', 'Off', 'On', 'Fast', 'Slow', 'Match phone'];
    for (const l of LESSONS) {
      keys.push(l.title, l.intro);
      for (const st of l.steps) { if (st.task) keys.push(st.task); keys.push(st.done); }
    }
    const tut = readFileSync(join(SRC, 'client/lib/tutorial.ts'), 'utf8');
    for (const m of tut.matchAll(new RegExp(String.raw`\bno\(\s*` + STR, 'g'))) keys.push(unq(m[1]));
    const rules = readFileSync(join(SRC, 'client/components/Overlays.tsx'), 'utf8');
    const block = rules.slice(rules.indexOf('const RULES'), rules.indexOf('export function RulesContent'));
    for (const m of block.matchAll(new RegExp(String.raw`\['(?:p|h|li)', ` + STR, 'g'))) keys.push(unq(m[1]));
    for (const f of ['shared/engine.ts', 'shared/roomcore.ts', 'shared/service.ts']) {
      const s = readFileSync(join(SRC, f), 'utf8');
      for (const m of s.matchAll(new RegExp(String.raw`(?:EngineError\('[a-z_]+',|fail\('[a-z_]+',)\s*` + STR, 'g'))) keys.push(unq(m[1]));
    }
    expect(keys.length).toBeGreaterThan(100);
    expect(missing(keys)).toEqual([]);
  });

  it('keep the same {placeholders} as the English', () => {
    const bad = Object.entries(ES).filter(([en, es]) => {
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      return ph(en) !== ph(es);
    });
    expect(bad).toEqual([]);
  });
});

describe('Spanish wording', () => {
  it('builds activity log lines from the event details', () => {
    setLang('es');
    try {
      expect(describeCards(cards('Q'))).toBe('una Reina');
      expect(describeCards(cards('8'))).toBe('un 8');
      expect(describeCards(cards('K', 'K', 'K'), 1)).toBe('3 Reyes (1 de la mesa)');
      expect(eventLine({ id: 1, type: 'play', seat: 1, cards: cards('A'), fromTable: 1, text: '' }, 'Ava')).toBe('Ava jugó un As de la mesa');
      expect(eventLine({ id: 2, type: 'collect', seat: 1, cards: cards('J'), collectedCount: 1, text: 'played a Jack and collected 1 card' }, 'Milo'))
        .toBe('Milo jugó una Jota y recogió 1 carta');
      expect(eventLine({ id: 3, type: 'swoop', seat: 0, swoopKind: 'special', cards: cards('10'), collectedCount: 0, text: '' }, 'Zara'))
        .toBe('Zara ¡SWOOP! Un 10 en una Pila vacía');
      expect(eventLine({ id: 4, type: 'pass', seat: 0, text: 'ended their turn' }, 'Zara')).toBe('Zara terminó su turno');
      expect(tServer('Only Kings can be added.')).toBe('Solo puedes agregar Reyes.');
      expect(tServer('Ava joined.')).toBe('Ava se unió.');
      expect(t('{n} pts', { n: 5 })).toBe('5 pts');
    } finally { setLang('en'); }
  });

  it('leaves English untouched', () => {
    setLang('en');
    expect(t('Play Solo')).toBe('Play Solo');
    expect(eventLine({ id: 1, type: 'play', seat: 1, cards: cards('A'), text: 'played an Ace' }, 'Ava')).toBe('Ava played an Ace');
    expect(tServer('Ava joined.')).toBe('Ava joined.');
  });
});
