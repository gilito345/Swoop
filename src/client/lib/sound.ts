// Tiny synthesized sound effects (no audio files needed).
//
// Phones pause web audio when you switch apps. iOS in particular leaves the AudioContext "interrupted" or
// "suspended", and sometimes "running" but frozen (its clock stops). A context only restarts reliably from a
// tap, so we try to wake it when the app comes back, again on every tap, and rebuild it if it's stuck.
let ctx: AudioContext | null = null;
let enabled = true;
let lastCheck = { ctxTime: 0, wall: 0 };

export function setSoundEnabled(v: boolean) { enabled = v; }

function make(): AudioContext | null {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    return new AC();
  } catch { return null; }
}

function rebuild() {
  try { void ctx?.close(); } catch { /* already closed */ }
  ctx = make();
  lastCheck = { ctxTime: 0, wall: 0 };
}

/** Running, but the audio clock hasn't moved for a while: the iOS "frozen after interruption" state. */
function frozen(a: AudioContext): boolean {
  const now = performance.now();
  const stuck = a.state === 'running' && lastCheck.wall > 0 && now - lastCheck.wall > 1000 && a.currentTime === lastCheck.ctxTime;
  lastCheck = { ctxTime: a.currentTime, wall: now };
  return stuck;
}

function wake(fromTap: boolean) {
  if (!enabled) return;
  if (!ctx || ctx.state === 'closed') { if (fromTap) rebuild(); else return; }
  const a = ctx!;
  if (a.state !== 'running') {
    a.resume().catch(() => { if (fromTap) rebuild(); });
  } else if (fromTap && frozen(a)) {
    rebuild();
  }
  if (fromTap && ctx) {
    // A silent blip inside the tap is what actually unlocks audio on iOS.
    try {
      const b = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = b; src.connect(ctx.destination); src.start(0);
    } catch { /* ignore */ }
  }
}

if (typeof window !== 'undefined') {
  const onTap = () => wake(true);
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, onTap, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { lastCheck.wall = 0; wake(false); } });
  window.addEventListener('pageshow', () => wake(false));
  window.addEventListener('focus', () => wake(false));
}

function ac(): AudioContext | null {
  if (!enabled) return null;
  if (!ctx) ctx = make();
  if (!ctx) return null;
  if (ctx.state !== 'running') void ctx.resume().catch(() => { /* will retry on the next tap */ });
  return ctx;
}

function tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.08, delay = 0, slideTo?: number) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime + delay;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise(dur: number, gain = 0.05, delay = 0) {
  const a = ac();
  if (!a) return;
  const len = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = a.createBufferSource();
  const g = a.createGain();
  const f = a.createBiquadFilter();
  f.type = 'bandpass'; f.frequency.value = 2400;
  src.buffer = buf;
  g.gain.value = gain;
  src.connect(f).connect(g).connect(a.destination);
  src.start(a.currentTime + delay);
}

export const sfx = {
  play: () => noise(0.08, 0.06),
  select: () => tone(880, 0.05, 'triangle', 0.03),
  swoop: () => { noise(0.45, 0.08); tone(300, 0.45, 'sawtooth', 0.04, 0, 1400); tone(1046, 0.25, 'triangle', 0.05, 0.3); },
  collect: () => { tone(330, 0.18, 'triangle', 0.06); tone(220, 0.25, 'triangle', 0.06, 0.12); },
  reveal: () => tone(660, 0.15, 'sine', 0.06, 0, 990),
  turn: () => { tone(784, 0.1, 'sine', 0.05); tone(1046, 0.14, 'sine', 0.05, 0.1); },
  win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.25, 'triangle', 0.06, i * 0.12)),
  error: () => tone(180, 0.15, 'square', 0.03)
};
