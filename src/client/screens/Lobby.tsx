import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { RemoteApi } from '../lib/controllers';
import { RuleSettings } from '../components/Panels';
import { DIFFICULTY_NAMES } from '../lib/difficulty';

export function inviteUrl(code: string) {
  return `${window.location.origin}${import.meta.env.BASE_URL}?room=${code}`;
}

export function InviteBox({ code, toast }: { code: string; toast: (m: string) => void }) {
  const [qr, setQr] = useState('');
  const url = inviteUrl(code);
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: '#0b2a1b', light: '#f6efdc' } }).then(setQr).catch(() => setQr(''));
  }, [url]);
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast(text); }
  };
  const share = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'Join my Swoop game', text: `Join my Swoop card game! Room code ${code}`, url }); } catch { /* cancelled */ }
    } else void copy(url, 'Invite link');
  };
  return (
    <div className="invite">
      <div className="code-big" aria-label={`Room code ${code.split('').join(' ')}`}>{code}</div>
      {qr && <img className="qr" src={qr} alt={`QR code to join room ${code}`} width={160} height={160} />}
      <div className="invite-link">{url}</div>
      <div className="row-center wrap">
        <button className="btn primary" onClick={share}>Share invite</button>
        <button className="btn" onClick={() => copy(url, 'Invite link')}>Copy link</button>
        <button className="btn" onClick={() => copy(code, 'Room code')}>Copy code</button>
      </div>
    </div>
  );
}

export function Lobby({ remote, toast, onLeave, onRules }: { remote: RemoteApi; toast: (m: string) => void; onLeave: () => void; onRules: () => void }) {
  const room = remote.room!;
  const me = room.seats[room.you.seat];
  const host = room.you.isHost;
  const call = async (ev: string, payload?: unknown) => {
    const r = await remote.emit(ev, payload);
    if (!r.ok) toast(r.error ?? 'Something went wrong');
  };
  const humans = room.seats.filter((s) => s.kind === 'human');
  const waiting = humans.filter((s) => !s.isHost && (!s.ready || !s.connected));
  return (
    <div className="screen lobby">
      <header className="row-between">
        <button className="btn ghost" onClick={onLeave}>← Leave</button>
        <h1 className="logo small">SWOOP</h1>
        <button className="btn ghost" onClick={onRules}>Rules</button>
      </header>
      {!remote.connected && <div className="banner warn">Reconnecting to the server…</div>}
      <div className="lobby-grid">
        <section className="panel">
          <h2>Invite friends</h2>
          <InviteBox code={room.code} toast={toast} />
        </section>
        <section className="panel">
          <h2>Players</h2>
          <ul className="seat-list">
            {room.seats.map((s, i) => (
              <li key={i} className={`seat-item k-${s.kind}`}>
                <span className="avatar">{s.kind === 'empty' ? '➕' : s.avatar}</span>
                <span className="seat-name">
                  {s.kind === 'empty' ? <span className="muted">Open seat - AI fills it at start</span> : s.name}
                  {s.isHost && <span className="tag gold">Host</span>}
                  {i === room.you.seat && <span className="tag">You</span>}
                  {s.kind === 'ai' && <span className="tag">AI · {DIFFICULTY_NAMES[room.settings.aiDifficulty]}</span>}
                </span>
                {s.kind === 'human' && (
                  <span className={`ready-dot ${s.ready || s.isHost ? 'on' : ''} ${!s.connected ? 'off' : ''}`}>
                    {!s.connected ? 'Offline' : s.isHost ? 'Host' : s.ready ? 'Ready' : 'Not ready'}
                  </span>
                )}
                {host && s.kind === 'empty' && <button className="btn tiny" onClick={() => call('lobby:addAI', { seat: i })}>Add AI</button>}
                {host && s.kind === 'ai' && <button className="btn tiny ghost" onClick={() => call('lobby:removeAI', { seat: i })}>Remove AI</button>}
                {host && s.kind === 'human' && i !== room.you.seat && (
                  <span className="row-gap">
                    <button className="btn tiny ghost" onClick={() => call('chat:mute', { playerId: s.playerId, muted: !s.chatMuted })}>{s.chatMuted ? 'Unmute' : 'Mute'}</button>
                    <button className="btn tiny ghost danger" onClick={() => call('lobby:kick', { playerId: s.playerId })}>Remove</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {host ? (
            <>
              <button className="btn primary big full" disabled={waiting.length > 0} onClick={() => call('lobby:start')}>
                {waiting.length ? `Waiting for ${waiting.map((w) => w.name).join(', ')}` : 'Start Game'}
              </button>
              <p className="muted center-text">Open seats are filled by AI opponents when you start.</p>
            </>
          ) : (
            <button className={`btn big full ${me.ready ? '' : 'primary'}`} onClick={() => call('lobby:ready', { ready: !me.ready })}>
              {me.ready ? "I'm ready ✓ (tap to undo)" : 'Review rules, then tap Ready'}
            </button>
          )}
        </section>
        <section className="panel">
          <h2>Game rules {host ? '' : <small className="muted">(set by host)</small>}</h2>
          <RuleSettings value={room.settings} multiplayer disabled={!host} onChange={(s) => call('lobby:settings', { settings: s })} />
        </section>
      </div>
    </div>
  );
}
