import { useState } from 'react';
import { AVATARS } from '../../shared/protocol';
import type { GameSettings } from '../../shared/types';
import { RuleSettings } from '../components/Panels';
import { Modal } from '../components/Overlays';
import { useInstall, type InstallPlatform } from '../lib/install';
import { LANGS, getLang, t, type Lang } from '../lib/i18n';
import { Rich } from '../components/Rich';

declare const __STATIC__: boolean;

export function Menu({ canResumeSolo, canResumeMp, onSolo, onHost, onJoin, onResume, onRules, onTutorial, onSettings, onStats, onLang }: {
  canResumeSolo: boolean; canResumeMp: boolean; onSolo: () => void; onHost: () => void; onJoin: () => void;
  onResume: () => void; onRules: () => void; onTutorial: () => void; onSettings: () => void; onStats: () => void; onLang: (l: Lang) => void;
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
        <p className="tagline">{t('The card game of clean sweeps')}</p>
      </div>
      <nav className="menu-buttons">
        {(canResumeSolo || canResumeMp) && <button className="btn gold big" onClick={onResume}>{t('Resume Game')}</button>}
        <button className="btn primary big" onClick={onSolo}>{t('Play Solo')}</button>
        {__STATIC__ ? (
          <p className="muted center-text">{t('Online multiplayer needs the Swoop server. Deploy the project (see README) to host and join rooms.')}</p>
        ) : (
          <>
            <button className="btn big" onClick={onHost}>{t('Host Multiplayer Game')}</button>
            <button className="btn big" onClick={onJoin}>{t('Join Multiplayer Game')}</button>
          </>
        )}
        <button className="btn ghost big" onClick={onTutorial}>{t('Tutorial: Learn to Play')}</button>
        <div className="menu-row">
          <button className="btn ghost" onClick={onRules}>{t('How to Play')}</button>
          <button className="btn ghost" onClick={onSettings}>{t('Settings')}</button>
          <button className="btn ghost" onClick={onStats}>{t('Statistics')}</button>
        </div>
        <div className="lang-pick" role="radiogroup" aria-label="Language / Idioma">
          🌐 {LANGS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={getLang() === l.id} className={getLang() === l.id ? 'on' : ''} onClick={() => onLang(l.id)}>{l.label}</button>
          ))}
        </div>
        {install.show && <button className="btn ghost install-btn" onClick={() => void onInstall()}>📲 {t('Add to Home Screen')}</button>}
      </nav>
      {howTo && (
        <Modal title={t('Add to Home Screen')} onClose={() => setHowTo(false)}>
          <InstallSteps platform={install.platform} />
          <button className="btn primary full" onClick={() => setHowTo(false)}>{t('Got it')}</button>
        </Modal>
      )}
    </div>
  );
}

export function NameAvatar({ name, avatar, onName, onAvatar }: { name: string; avatar: string; onName: (n: string) => void; onAvatar: (a: string) => void }) {
  return (
    <div className="name-avatar">
      <label className="field">
        <span>{t('Display name')}</span>
        <input value={name} maxLength={16} autoComplete="nickname" placeholder={t('Your name')} onChange={(e) => onName(e.target.value)} />
      </label>
      <div className="avatar-pick" role="radiogroup" aria-label={t('Avatar')}>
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
      <header className="row-between"><button className="btn ghost" onClick={onBack}>{t('← Back')}</button><h1 className="logo small">SWOOP</h1><span /></header>
      <section className="panel">
        <h2>{t('Play solo')}</h2>
        <p className="muted">{t('You vs three AI opponents. Your game saves automatically - pause and resume any time.')}</p>
        <NameAvatar name={name} avatar={avatar} onName={onName} onAvatar={onAvatar} />
        <RuleSettings value={settings} onChange={onSettings} />
        <button className="btn primary big full" onClick={onStart}>{t('Deal the cards')}</button>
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
      <header className="row-between"><button className="btn ghost" onClick={onBack}>{t('← Back')}</button><h1 className="logo small">SWOOP</h1><span /></header>
      <form className="panel" onSubmit={(e) => { e.preventDefault(); if (valid) onSubmit(code); }}>
        <h2>{mode === 'host' ? t('Host a private room') : t('Join a room')}</h2>
        <p className="muted">{mode === 'host' ? t('Create a room, then share the link, code or QR code with friends. No accounts needed.') : t('Enter the six-character code from your host, or open their invite link.')}</p>
        {mode === 'join' && (
          <label className="field">
            <span>{t('Room code')}</span>
            <input className="code-input" value={code} maxLength={6} autoCapitalize="characters" autoComplete="off" spellCheck={false}
              inputMode="text" placeholder="ABC123" onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          </label>
        )}
        <NameAvatar name={name} avatar={avatar} onName={onName} onAvatar={onAvatar} />
        {!connected && <p className="muted">{t('Connecting to server…')}</p>}
        <button className="btn primary big full" type="submit" disabled={!valid || busy}>{busy ? t('Please wait…') : mode === 'host' ? t('Create Room') : t('Join Room')}</button>
      </form>
    </div>
  );
}

const shareIcon = () => <span className="share-ico" aria-label={t('Share')}>⬆︎</span>;
/** Steps use **bold** and a {share} marker for the iOS share icon. */
const step = (text: string) => {
  const [a, b] = t(text).split('{share}');
  return <><Rich inline text={a} />{b !== undefined && <>{shareIcon()}<Rich inline text={b} /></>}</>;
};

export function InstallSteps({ platform }: { platform: InstallPlatform }) {
  let steps: string[];
  let note: string | null = 'Swoop then opens full screen, like a regular app.';
  switch (platform) {
    case 'ios-safari':
      steps = ["Tap the **Share** button {share} in Safari's toolbar (bottom of the screen, or top on iPad).", 'Scroll down and tap **Add to Home Screen**.', 'Tap **Add**.'];
      break;
    case 'ios-chrome':
      steps = ['Tap the **Share** button {share} at the right end of the address bar.', "Tap **Add to Home Screen**. If you don't see it, tap **More** first and scroll.", 'Tap **Add**.'];
      break;
    case 'ios-other':
      steps = ["Open this page in **Safari** or **Chrome**. This browser can't add pages to the home screen.", 'Then tap **Share** {share} and choose **Add to Home Screen**.'];
      break;
    case 'android':
      steps = ['Tap the browser menu **⋮** (top right).', 'Tap **Add to Home screen** or **Install app**.', 'Tap **Install** or **Add**.'];
      break;
    default:
      steps = ['Look for the install icon at the right end of the address bar, or open the browser menu.', 'Choose **Install Swoop** or **Add to Home Screen**.'];
      note = null;
  }
  return (
    <div className="install-steps">
      <ol>{steps.map((s, i) => <li key={i}>{step(s)}</li>)}</ol>
      {note && <p className="muted">{t(note)}</p>}
    </div>
  );
}
