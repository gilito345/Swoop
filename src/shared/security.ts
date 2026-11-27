// Room codes, session tokens, sanitising and moderation. Uses only Web Crypto so the same code runs in
// Supabase Edge Functions (Deno), Node 20+ (tests) and browsers.

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

/** Unbiased random integer in [0, n). */
export const cryptoRand = (n: number): number => {
  const limit = Math.floor(0x100000000 / n) * n;
  const a = new Uint32Array(1);
  do { crypto.getRandomValues(a); } while (a[0] >= limit);
  return a[0] % n;
};

function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBytes(n: number): Uint8Array {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return a;
}

export function roomCode(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[cryptoRand(CODE_ALPHABET.length)];
  return s;
}

export function isRoomCode(s: unknown): s is string {
  return typeof s === 'string' && /^[A-Z0-9]{6}$/.test(s);
}

export function newToken(): string {
  return base64url(randomBytes(24));
}

export async function hashToken(t: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function newId(prefix = ''): string {
  return prefix + base64url(randomBytes(6));
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮]/g;

export function sanitizeName(s: unknown): string {
  if (typeof s !== 'string') return '';
  return s.replace(CONTROL, '').replace(/[<>]/g, '').trim().slice(0, 16);
}

const BLOCKED = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'fag', 'retard', 'whore', 'slut', 'dick', 'pussy', 'asshole'];

export function moderate(text: string): string {
  let out = text;
  for (const w of BLOCKED) {
    out = out.replace(new RegExp(w.split('').join('[\\W_]*'), 'gi'), (m) => m[0] + '*'.repeat(Math.max(1, m.length - 1)));
  }
  return out;
}

export function sanitizeChat(s: unknown): string {
  if (typeof s !== 'string') return '';
  return moderate(s.replace(CONTROL, '').trim().slice(0, 200));
}
