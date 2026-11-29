import { useState } from 'react';
import type { ReactNode } from 'react';
import { AVATARS } from '../../shared/protocol';
import type { GameSettings } from '../../shared/types';
import { RuleSettings } from '../components/Panels';
import { Modal } from '../components/Overlays';
import { useInstall, type InstallPlatform } from '../lib/install';

declare const __STATIC__: boolean;

export function Menu({ canResumeSolo, canResumeMp, onSolo, onHost, onJoin, onResume, onRules, onTutorial, onSettings, onStats }: {
  canResumeSolo: boolean; canResumeMp: boolean; onSolo: () => void; onHost: () => void; onJoin: () => void;
  onResume: () => void; onRules: () => void; onTutorial: () => void; onSettings: () => void; onStats: () => void;
}) {
  const install = useInstall();
  const [howTo, setHowTo] = useState(false);
  async function onInstall() {
    if (install.canPrompt) { await install.prompt(); return; }
    setHowTo(true);
  }
  return (
    <div className="screen menu">
      <div className="menu-hero">
        <div className="hero-cards" aria-hidden>
          <span className="hc c1">K</span><span className="hc c2">10</span><span className="hc c3">★</span>
        </div>
        <h1 className="logo">SWOOP</h1>
        <p className="tagline">The card game of clean sweeps</p>
      </div>
      <nav className="menu-buttons">
        {(canResumeSolo || canResumeMp) && <button className="btn gold big" onClick={onResume}>Resume Game</button>}
        <button className="btn primary big" onClick={onSolo}>Play Solo</button>
        {__STATIC__ ? (
          <p className="muted center-text">Online multiplayer needs the Swoop server. Deploy the project (see README) to host and join rooms.</p>
        ) : (
          <>
            <button className="btn big" onClick={onHost}>Host Multiplayer Game</button>
            <button className="btn big" onClick={onJoin}>Join Multiplayer Game</button>
          </>
        )}
        <button className="btn ghost big" onClick={onTutorial}>Tutorial: Learn to Play</button>
        <div className="menu-row">
          <button className="btn ghost" onClick={onRules}>How to Play</button>
          <button className="btn ghost" onClick={onSettings}>Settings</button>
          <button className="btn ghost" onClick={onStats}>Statistics</button>
        </div>
        {install.show && <button className="btn ghost install-btn" onClick={() => void onInstall()}>📲 Add to Home Screen</button>}
      </nav>
      {howTo && (
        <Modal title="Add to Home Screen" onClose={() => setHowTo(false)}>
          <InstallSteps platform={install.platform} />
          <button className="btn primary full" onClick={() => setHowTo(false)}>Got it</button>
        </Modal>
      )}
    </div>
  );
}

export function NameAvatar({ name, avatar, onName, onAvatar }: { name: string; avatar: string; onName: (n: string) => void; onAvatar: (a: string) => void }) {
  return (
    <div className="name-avatar">
      <label className="field">
        <span>Display name</span>
        <input value={name} maxLength={16} autoComplete="nickname" placeholder="Your name" onChange={(e) => onName(e.target.value)} />
      </label>
      <div className="avatar-pick" role="radiogroup" aria-label="Avatar">
        {AVATARS.map((a) => (
          <button key={a} type="button" role="radio" aria-checked={a === avatar} className={a === avatar ? 'on' : ''} onClick={() => onAvatar(a)}>{a}</button>
        ))}
      </div>
    </div>
  );
}

export function SoloSetup({ settings, name, avatar, onName, onAvatar, onSettings, onStart, onBack }: {
  settings: GameSettings; name: string; avatar: string; onName: (n: string) => void; onAvatar: (a: string) => void;
  onSettings: (s: Partial<GameSettings>) => void; onStart: () => void; onBack: () => void;
}) {
  return (
    <div className="screen setup">
      <header className="row-between"><button className="btn ghost" onClick={onBack}>← Back</button><h1 className="logo small">SWOOP</h1><span /></header>
      <section className="panel">
        <h2>Play solo</h2>
        <p className="muted">You vs three AI opponents. Your game saves automatically - pause and resume any time.</p>
        <NameAvatar name={name} avatar={avatar} onName={onName} onAvatar={onAvatar} />
        <RuleSettings value={settings} onChange={onSettings} />
        <button className="btn primary big full" onClick={onStart}>Deal the cards</button>
      </section>
    </div>
  );
}

export function HostJoin({ mode, name, avatar, initialCode, onName, onAvatar, onSubmit, onBack, busy, connected }: {
  mode: 'host' | 'join'; name: string; avatar: string; initialCode?: string; onName: (n: string) => void; onAvatar: (a: string) => void;
  onSubmit: (code: string) => void; onBack: () => void; busy: boolean; connected: boolean;
}) {
  const [code, setCode] = useState(initialCode ?? '');
  const valid = name.trim().length > 0 && (mode === 'host' || /^[A-Z0-9]{6}$/.test(code));
  return (
    <div className="screen setup">
      <header className="row-between"><button className="btn ghost" onClick={onBack}>← Back</button><h1 className="logo small">SWOOP</h1><span /></header>
      <form className="panel" onSubmit={(e) => { e.preventDefault(); if (valid) onSubmit(code); }}>
        <h2>{mode === 'host' ? 'Host a private room' : 'Join a room'}</h2>
        <p className="muted">{mode === 'host' ? 'Create a room, then share the link, code or QR code with friends. No accounts needed.' : 'Enter the six-character code from your host, or open their invite link.'}</p>
        {mode === 'join' && (
          <label className="field">
            <span>Room code</span>
            <input className="code-input" value={code} maxLength={6} autoCapitalize="characters" autoComplete="off" spellCheck={false}
              inputMode="text" placeholder="ABC123" onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          </label>
        )}
        <NameAvatar name={name} avatar={avatar} onName={onName} onAvatar={onAvatar} />
        {!connected && <p className="muted">Connecting to server…</p>}
        <button className="btn primary big full" type="submit" disabled={!valid || busy}>{busy ? 'Please wait…' : mode === 'host' ? 'Create Room' : 'Join Room'}</button>
      </form>
    </div>
  );
}

const SHARE_ICON = <span className="share-ico" aria-label="Share icon">⬆︎</span>;

export function InstallSteps({ platform }: { platform: InstallPlatform }) {
  let steps: ReactNode[];
  let note: string | null = 'Swoop then opens full screen, like a regular app.';
  switch (platform) {
    case 'ios-safari':
      steps = [<>Tap the <b>Share</b> button {SHARE_ICON} in Safari's toolbar (bottom of the screen, or top on iPad).</>,
        <>Scroll down and tap <b>Add to Home Screen</b>.</>, <>Tap <b>Add</b>.</>];
      break;
    case 'ios-chrome':
      steps = [<>Tap the <b>Share</b> button {SHARE_ICON} at the right end of the address bar.</>,
        <>Tap <b>Add to Home Screen</b>. If you don't see it, tap <b>More</b> first and scroll.</>, <>Tap <b>Add</b>.</>];
      break;
    case 'ios-other':
      steps = [<>Open this page in <b>Safari</b> or <b>Chrome</b>. This browser can't add pages to the home screen.</>,
        <>Then tap <b>Share</b> {SHARE_ICON} and choose <b>Add to Home Screen</b>.</>];
      break;
    case 'android':
      steps = [<>Tap the browser menu <b>⋮</b> (top right).</>, <>Tap <b>Add to Home screen</b> or <b>Install app</b>.</>, <>Tap <b>Install</b> or <b>Add</b>.</>];
      break;
    default:
      steps = [<>Look for the install icon at the right end of the address bar, or open the browser menu.</>, <>Choose <b>Install Swoop</b> or <b>Add to Home Screen</b>.</>];
      note = null;
  }
  return (
    <div className="install-steps">
      <ol>{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
      {note && <p className="muted">{note}</p>}
    </div>
  );
}
