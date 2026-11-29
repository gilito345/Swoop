// Timings for online requests, for the hidden readout (tap the room title in an online game).
// rtt = tap-to-reply on this phone; s = time spent inside the game server; db = part of that in the database;
// cold = the server had just started up. Network ≈ rtt - s.
export interface NetSample { op: string; at: number; rtt: number; s?: number; db?: number; cold?: boolean; region?: string }

const samples: NetSample[] = [];
const listeners = new Set<() => void>();

export function recordNet(s: NetSample) {
  samples.push(s);
  if (samples.length > 40) samples.shift();
  listeners.forEach((l) => l());
}
export const netSamples = () => samples;
export function onNet(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }
