import crypto from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

export function roomCode(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}

export function isRoomCode(s: unknown): s is string {
  return typeof s === 'string' && /^[A-Z0-9]{6}$/.test(s);
}

export function newToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function hashToken(t: string): string {
  return crypto.createHash('sha256').update(t).digest('hex');
}

export function newId(prefix = ''): string {
  return prefix + crypto.randomBytes(6).toString('base64url');
}

export const cryptoRand = (n: number) => crypto.randomInt(n);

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

/** Simple token bucket. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private capacity: number, private perSecond: number) {}
  take(key: string, cost = 1): boolean {
    const now = Date.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: now };
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.at) / 1000) * this.perSecond);
    b.at = now;
    if (b.tokens < cost) { this.buckets.set(key, b); return false; }
    b.tokens -= cost;
    this.buckets.set(key, b);
    if (this.buckets.size > 10000) this.buckets.clear();
    return true;
  }
}
