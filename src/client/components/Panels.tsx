import { useEffect, useRef, useState } from 'react';
import { QUICK_MESSAGES, REACTIONS, type ChatMessage } from '../../shared/protocol';
import type { GameSettings } from '../../shared/types';
import { FELTS, type Prefs, type Stats } from '../lib/storage';
import { Modal } from './Overlays';
import { LANGS, difficultyName, t, tServer } from '../lib/i18n';
import { Rich } from './Rich';
import { clearTraining } from '../lib/training';

export function RuleSettings({ value, onChange, disabled, multiplayer }: {
  value: GameSettings; onChange?: (s: Partial<GameSettings>) => void; disabled?: boolean; multiplayer?: boolean;
}) {
  const set = (p: Partial<GameSettings>) => {
    // Picking Super Hard (when it wasn't already chosen) gets a word of warning.
    if (p.aiDifficulty === 'superhard' && value.aiDifficulty !== 'superhard') setSuperWarning(true);
    onChange?.(p);
  };
  const [superWarning, setSuperWarning] = useState(false);
  // Secret: keep the Super Hard pop-up open for 15 seconds (with the app in view) to unlock Look Ahead.
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!superWarning) { setRevealed(false); return; }
    let shown = 0;
    let last = Date.now();
    const id = setInterval(() => {
      const t2 = Date.now();
      if (document.visibilityState === 'visible') shown += t2 - last;
      last = t2;
      if (shown >= 15000) { clearInterval(id); setRevealed(true); onChange?.({ aiDifficulty: 'lookahead' }); }
    }, 250);
    return () => clearInterval(id);
  }, [superWarning]); // eslint-disable-line react-hooks/exhaustive-deps
  const Toggle = ({ k, label, help }: { k: 'maxFourMatching' | 'allowAddAfterCollect' | 'allowNewMysterySameTurn' | 'chatEnabled'; label: string; help?: string }) => (
    <label className="setting toggle">
      <span><b>{t(label)}</b>{help && <small>{t(help)}</small>}</span>
      <input type="checkbox" checked={value[k]} disabled={disabled} onChange={(e) => set({ [k]: e.target.checked })} />
      <span className="switch" aria-hidden />
    </label>
  );
  function Choice<K extends 'aiDifficulty' | 'endScore' | 'turnTimer' | 'graceSeconds'>({ k, label, options }: { k: K; label: string; options: [GameSettings[K], string][] }) {
    return (
      <div className="setting">
        <span><b>{t(label)}</b></span>
        <div className="seg">
          {options.map(([v, l]) => (
            <button key={String(v)} type="button" className={value[k] === v || (k === 'aiDifficulty' && v === 'superhard' && value[k] === 'lookahead') ? 'on' : ''} disabled={disabled} onClick={() => set({ [k]: v } as Partial<GameSettings>)}>{t(l)}</button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="settings-list">
      <Toggle k="maxFourMatching" label="Max four matching cards" help="A single play can't push a run past four" />
      <Toggle k="allowAddAfterCollect" label="Add matching cards after collecting" />
      <Toggle k="allowNewMysterySameTurn" label="Play newly uncovered Mystery Card same turn" />
      <Choice k="aiDifficulty" label="AI difficulty" options={(['easy', 'medium', 'hard', 'superhard'] as const).map((d) => [d, d === 'superhard' && value.aiDifficulty === 'lookahead' ? `${difficultyName('superhard')} 👁️` : difficultyName(d)] as [typeof d, string])} />
      <Choice k="endScore" label="Game ends at" options={[[100, '100'], [200, '200'], [300, '300'], [500, '500']]} />
      {multiplayer && (
        <>
          <Choice k="turnTimer" label="Turn timer" options={[[0, 'Off'], [30, '30s'], [60, '60s'], [120, '120s']]} />
          <Choice k="graceSeconds" label="Reconnect grace" options={[[30, '30s'], [60, '1m'], [120, '2m'], [300, '5m']]} />
          <Toggle k="chatEnabled" label="Multiplayer chat" />
        </>
      )}
      {superWarning && (
        revealed ? (
          <Modal title={`${t('Look Ahead')} 👁️`} onClose={() => setSuperWarning(false)}>
            <p className="offer-text secret-reveal"><Rich inline text={t('You found the **secret difficulty**. These bots play out the rest of the hand in their heads before every move.')} /></p>
            <p className="muted tiny-text">{t('Pick Super Hard again any time to go back.')}</p>
            <div className="row-end"><button className="btn primary" onClick={() => setSuperWarning(false)}>{t("I'm ready")}</button></div>
          </Modal>
        ) : (
          <Modal title={`${t('Super Hard')} 🔥`} onClose={() => setSuperWarning(false)}>
            <p className="offer-text"><Rich inline text={t('This AI was hand-trained by **Gilito**. Good luck.')} /></p>
            <div className="row-end"><button className="btn primary" onClick={() => setSuperWarning(false)}>{t('Bring it on')}</button></div>
          </Modal>
        )
      )}
    </div>
  );
}

export function PersonalSettings({ prefs, onChange }: { prefs: Prefs; onChange: (p: Partial<Prefs>) => void }) {
  return (
    <div className="settings-list">
      <div className="setting">
        <span><b>{t('Language')}</b>{prefs.lang !== 'en' && <small>Language</small>}</span>
        <div className="seg">
          {LANGS.map((l) => (
            <button key={l.id} type="button" className={prefs.lang === l.id ? 'on' : ''} onClick={() => onChange({ lang: l.id })}>{l.label}</button>
          ))}
        </div>
      </div>
      <label className="setting toggle">
        <span><b>{t('Sound effects')}</b></span>
        <input type="checkbox" checked={prefs.sound} onChange={(e) => onChange({ sound: e.target.checked })} />
        <span className="switch" aria-hidden />
      </label>
      <div className="setting">
        <span><b>{t('Animation speed')}</b></span>
        <div className="seg">
          {(['off', 'fast', 'normal', 'slow'] as const).map((s) => (
            <button key={s} type="button" className={prefs.animSpeed === s ? 'on' : ''} onClick={() => onChange({ animSpeed: s })}>{t(s[0].toUpperCase() + s.slice(1))}</button>
          ))}
        </div>
      </div>
      <label className="setting toggle">
        <span><b>{t('Show chat')}</b><small>{t('Hide all chat & reactions in multiplayer')}</small></span>
        <input type="checkbox" checked={prefs.showChat} onChange={(e) => onChange({ showChat: e.target.checked })} />
        <span className="switch" aria-hidden />
      </label>
      <div className="setting">
        <span><b>{t('Table felt')}</b><small>{t('Softer colours are easier on the eyes in long sessions')}</small></span>
        <div className="felt-pick" role="radiogroup" aria-label={t('Table felt')}>
          {FELTS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={prefs.felt === f.id} className={prefs.felt === f.id ? 'on' : ''} onClick={() => onChange({ felt: f.id })}>
              <span className="sw" style={{ background: f.swatch }} />{t(f.name)}
            </button>
          ))}
        </div>
      </div>
      <div className="setting">
        <span><b>{t('Dark mode')}</b><small>{t('Black cards and darker buttons and screens. "Match phone" follows your phone\'s dark mode.')}</small></span>
        <div className="seg">
          {([['off', 'Off'], ['on', 'On'], ['auto', 'Match phone']] as const).map(([v, label]) => (
            <button key={v} type="button" className={prefs.dimCards === v ? 'on' : ''} onClick={() => onChange({ dimCards: v })}>{t(label)}</button>
          ))}
        </div>
      </div>
      <label className="setting toggle">
        <span><b>{t('Colour-blind mode')}</b><small>{t('Adds shapes to the card hints: solid ring = play, dashed outline = collect pile, ★ badge = Swoop')}</small></span>
        <input type="checkbox" checked={prefs.colorBlind} onChange={(e) => onChange({ colorBlind: e.target.checked })} />
        <span className="switch" aria-hidden />
      </label>
      <label className="setting toggle">
        <span><b>{t('Help improve the AI')}</b><small>{t('Records your moves so the Super Hard AI can learn from good players.')}</small></span>
        <input type="checkbox" checked={prefs.shareMoves !== false} onChange={(e) => { if (!e.target.checked) clearTraining(); onChange({ shareMoves: e.target.checked }); }} />
        <span className="switch" aria-hidden />
      </label>
    </div>
  );
}

export function StatsView({ stats, onReset }: { stats: Stats; onReset: () => void }) {
  const pct = stats.gamesPlayed ? Math.round((stats.gamesWon / stats.gamesPlayed) * 100) : 0;
  const avg = stats.handsPlayed ? (stats.totalPenalty / stats.handsPlayed).toFixed(1) : '–';
  const rows: [string, string | number][] = [
    ['Games played', stats.gamesPlayed], ['Games won', stats.gamesWon], ['Win percentage', `${pct}%`],
    ['Multiplayer games', stats.mpGamesPlayed], ['Multiplayer wins', stats.mpGamesWon], ['Hands won', `${stats.handsWon} / ${stats.handsPlayed}`],
    ['Total Swoops', stats.totalSwoops], ['Four-card Swoops', stats.fourSwoops], ['10 / Joker Swoops', stats.specialSwoops],
    ['Piles collected', stats.pileCollections], ['Largest pile collected', stats.largestPile], ['Avg penalty / hand', avg],
    ['Lowest final score', stats.lowestFinal ?? '–']
  ];
  return (
    <div>
      <div className="stat-grid">
        {rows.map(([k, v]) => <div key={k} className="stat"><span className="stat-v">{v}</span><span className="stat-k">{t(k)}</span></div>)}
      </div>
      <div className="row-end"><ConfirmButton label={t('Reset statistics')} confirmLabel={t('Tap again to reset')} onConfirm={onReset} small /></div>
    </div>
  );
}

export function ChatPanel({ messages, onSend, open, onClose, mutedSeats, onToggleMute, enabled }: {
  messages: ChatMessage[]; onSend: (kind: 'text' | 'quick' | 'reaction', text: string) => void; open: boolean; onClose: () => void;
  mutedSeats: number[]; onToggleMute: (seat: number) => void; enabled: boolean;
}) {
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const visible = messages.filter((m) => m.kind === 'system' || !mutedSeats.includes(m.seat));
  useEffect(() => { listRef.current?.scrollTo(0, listRef.current.scrollHeight); }, [visible.length, open]);
  if (!open) return null;
  return (
    <div className="chat-drawer" onClick={onClose}>
      <div className="chat-panel" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3>{t('Table chat')}</h3><button className="btn tiny" onClick={onClose}>{t('Close')}</button></div>
        <div className="chat-list" ref={listRef}>
          {visible.map((m) => (
            <div key={m.id} className={`chat-msg k-${m.kind}`}>
              {m.kind !== 'system' && (
                <button className="chat-name" title={t('Mute / unmute this player')} onClick={() => onToggleMute(m.seat)}>{m.name}</button>
              )}
              <span className={m.kind === 'reaction' ? 'big-emoji' : ''}>{m.kind === 'text' ? m.text : tServer(m.text)}</span>
            </div>
          ))}
          {!visible.length && <p className="muted">{t('No messages yet. Say hi!')}</p>}
        </div>
        {enabled ? (
          <>
            <div className="quick-row">
              {REACTIONS.map((r) => <button key={r} className="emoji-btn" onClick={() => onSend('reaction', r)}>{r}</button>)}
            </div>
            <div className="quick-row">
              {QUICK_MESSAGES.map((q) => <button key={q} className="chip" onClick={() => onSend('quick', q)}>{t(q)}</button>)}
            </div>
            <form className="chat-form" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onSend('text', text); setText(''); } }}>
              <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder={t('Message…')} aria-label={t('Chat message')} />
              <button className="btn primary" type="submit">{t('Send')}</button>
            </form>
            <p className="muted tiny-text">{t('Tap a name to mute that player for you.')}</p>
          </>
        ) : <p className="muted">{t('Chat is turned off for this room.')}</p>}
      </div>
    </div>
  );
}

/** Small floating reaction bubbles shown over the table (non-blocking). */
export function ReactionBubbles({ messages, mutedSeats, enabled }: { messages: ChatMessage[]; mutedSeats: number[]; enabled: boolean }) {
  const [shown, setShown] = useState<ChatMessage[]>([]);
  const seen = useRef(new Set<string>(messages.map((m) => m.id)));
  useEffect(() => {
    if (!enabled) return;
    const fresh = messages.filter((m) => !seen.current.has(m.id) && (m.kind === 'reaction' || m.kind === 'quick') && !mutedSeats.includes(m.seat));
    messages.forEach((m) => seen.current.add(m.id));
    if (!fresh.length) return;
    setShown((s) => [...s, ...fresh].slice(-4));
    const ids = fresh.map((f) => f.id);
    setTimeout(() => setShown((s) => s.filter((x) => !ids.includes(x.id))), 3200);
  }, [messages, enabled, mutedSeats]);
  return (
    <div className="bubbles" aria-live="polite">
      {shown.map((m) => <div key={m.id} className={`bubble ${m.kind}`}><b>{m.name}</b> {m.kind === 'quick' ? t(m.text) : m.text}</div>)}
    </div>
  );
}

/** Two-tap confirmation (works inside sandboxed frames where window.confirm is blocked). */
export function ConfirmButton({ label, confirmLabel, onConfirm, small }: { label: string; confirmLabel: string; onConfirm: () => void; small?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 3000); return () => clearTimeout(t); }, [armed]);
  return (
    <button className={`btn ${small ? 'tiny' : 'big'} ${armed ? 'danger' : 'ghost danger'}`} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? confirmLabel : label}
    </button>
  );
}
