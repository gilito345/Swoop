import { useEffect, useState } from 'react';

/**
 * "Add to Home Screen" helpers.
 * Android / desktop Chrome fire `beforeinstallprompt`, which we keep so a button can show the real install prompt.
 * iOS has no such API in any browser, so there we can only show instructions.
 */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallPromptEvent; notify(); });
  window.addEventListener('appinstalled', () => { deferred = null; notify(); });
}

export type InstallPlatform = 'ios-safari' | 'ios-chrome' | 'ios-other' | 'android' | 'other';

export function detectPlatform(ua = navigator.userAgent, platform = navigator.platform, touch = navigator.maxTouchPoints): InstallPlatform {
  const ios = /iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && touch > 1);
  if (ios) {
    if (/CriOS/.test(ua)) return 'ios-chrome';
    if (/FxiOS|EdgiOS|OPiOS|GSA\//.test(ua)) return 'ios-other';
    return 'ios-safari';
  }
  if (/Android/.test(ua)) return 'android';
  return 'other';
}

export function isStandalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch { return false; }
}

export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => { const l = () => force((n) => n + 1); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  const platform = detectPlatform();
  const canPrompt = !!deferred;
  const installed = isStandalone();
  // Show on any phone/tablet, or on desktop when the browser offers a real install prompt.
  const show = !installed && (canPrompt || platform !== 'other');
  async function prompt(): Promise<boolean> {
    const d = deferred;
    if (!d) return false;
    deferred = null; notify();
    await d.prompt();
    const choice = await d.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
    return choice.outcome === 'accepted';
  }
  return { show, canPrompt, platform, prompt };
}
