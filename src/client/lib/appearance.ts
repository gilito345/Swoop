import { FELTS, type Prefs } from './storage';

/** Applies felt colour, colour-blind mode and card dimming as attributes on <html>, which styles.css keys off. */
const darkQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function applyAppearance(p: Pick<Prefs, 'felt' | 'colorBlind' | 'dimCards'>) {
  const root = document.documentElement;
  const f = FELTS.find((x) => x.id === p.felt) ?? FELTS[0];
  if (f.id === 'classic') root.removeAttribute('data-felt'); else root.setAttribute('data-felt', f.id);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', f.theme);
  root.toggleAttribute('data-cb', !!p.colorBlind);
  const dim = p.dimCards === 'on' || (p.dimCards === 'auto' && !!darkQuery?.matches);
  root.toggleAttribute('data-dim', dim);
}

/** Calls back when the phone switches between light and dark mode (for "Match my phone"). */
export function onSystemDarkChange(cb: () => void): () => void {
  if (!darkQuery) return () => {};
  darkQuery.addEventListener('change', cb);
  return () => darkQuery.removeEventListener('change', cb);
}
