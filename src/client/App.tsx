import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Table } from './components/Table';
import { GameOver, HandSummary, Modal, RulesContent, ScoreSheet } from './components/Overlays';
import { ChatPanel, ConfirmButton, PersonalSettings, ReactionBubbles, RuleSettings, StatsView } from './components/Panels';
import { newSoloGame, remoteController, SPEED_FACTOR, useRemote, useSoloGame } from './lib/controllers';
import { setSoundEnabled } from './lib/sound';
import {
  clearSolo, EMPTY_STATS, loadPrefs, loadSession, loadSolo, loadStats, recordProgress, savePrefs, saveSolo, saveStats, type Prefs, type SoloSave
} from './lib/storage';
import { applyAppearance, onSystemDarkChange } from './lib/appearance';
import { HostJoin, Menu, SoloSetup } from './screens/Menu';
import { InviteBox, Lobby } from './screens/Lobby';
import { Tutorial } from './screens/Tutorial';
import { NetTiming } from './components/NetTiming';
import { flushTraining } from './lib/training';
import { difficultyName, setLang, t, tServer } from './lib/i18n';

declare const __STATIC__: boolean;

type Screen = 'menu' | 'solo-setup' | 'solo' | 'host' | 'join' | 'mp' | 'tutorial';
type ModalKind = 'score' | 'rules' | 'settings' | 'stats' | 'pause' | 'gameMenu' | 'leave' | 'invite' | 'tutorialOffer' | null;

export default function App() {
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  setLang(prefs.lang); // before anything renders, so every t() below uses the chosen language
  const setPrefs = useCallback((p: Partial<Prefs>) => setPrefsState((cur) => { const n = { ...cur, ...p }; savePrefs(n); return n; }), []);
  useEffect(() => { setSoundEnabled(prefs.sound); }, [prefs.sound]);
  useEffect(() => { void flushTraining(); }, []); // upload any solo-game records left from last time
  useEffect(() => { document.documentElement.style.setProperty('--spd', String(SPEED_FACTOR[prefs.animSpeed])); }, [prefs.animSpeed]);
  useEffect(() => {
    applyAppearance(prefs);
    return prefs.dimCards === 'auto' ? onSystemDarkChange(() => applyAppearance(prefs)) : undefined;
  }, [prefs.felt, prefs.colorBlind, prefs.dimCards]); // eslint-disable-line react-hooks/exhaustive-deps

  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const roomParam = params.get('room')?.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) ?? '';
  const initialSession = useMemo(() => (__STATIC__ ? null : loadSession()), []);

  const [screen, setScreen] = useState<Screen>(() => {
    if (__STATIC__) return 'menu';
    if (roomParam && initialSession?.code === roomParam) return 'mp';
    if (roomParam) return 'join';
    return 'menu';
  });
  const [modal, setModal] = useState<ModalKind>(null);
  const [toastMsg, setToastMsg] = useState<{ id: number; text: string } | null>(null);
  const toast = useCallback((text: string) => setToastMsg({ id: Date.now(), text: tServer(text) }), []);
  useEffect(() => { if (!toastMsg) return; const t = setTimeout(() => setToastMsg(null), 2600); return () => clearTimeout(t); }, [toastMsg]);

  // ---------------------------------------------------------------- solo
  const [soloSave, setSoloSave] = useState<SoloSave | null>(() => loadSolo());
  // Rules / Settings opened from the pause (or in-game) menu go back to that menu when closed, and keep a solo game paused.
  const [returnTo, setReturnTo] = useState<'pause' | 'gameMenu' | null>(null);
  const openFromMenu = (m: ModalKind) => { if (modal === 'pause' || modal === 'gameMenu') setReturnTo(modal); setModal(m); };
  const closeSub = () => { setModal(returnTo); setReturnTo(null); };
  const soloPaused = screen !== 'solo' || modal === 'pause' || modal === 'score' || (returnTo === 'pause' && modal !== null);
  const solo = useSoloGame(screen === 'solo' ? soloSave : null, prefs.animSpeed, soloPaused, prefs.avatar);

  // ---------------------------------------------------------------- multiplayer
  const [mpEnabled, setMpEnabled] = useState(() => !__STATIC__ && (screen === 'mp' || screen === 'join' || !!initialSession));
  const remote = useRemote(mpEnabled);
  const [busy, setBusy] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [showTiming, setShowTiming] = useState(false);
  const lastChatCount = useRef(0);
  useEffect(() => {
    const n = remote.chat.filter((m) => m.kind === 'text').length;
    if (!chatOpen && n > lastChatCount.current) setUnread((u) => u + n - lastChatCount.current);
    lastChatCount.current = n;
  }, [remote.chat, chatOpen]);
  useEffect(() => { if (remote.kicked) { toast(remote.kicked); setScreen('menu'); remote.clearKicked(); } }, [remote.kicked, remote, toast]);
  useEffect(() => { if (remote.room && (screen === 'host' || screen === 'join')) setScreen('mp'); }, [remote.room, screen]);
  // Keep the address bar shareable while in a room.
  useEffect(() => {
    const code = screen === 'mp' ? remote.room?.code : undefined;
    const base = import.meta.env.BASE_URL; // '/swoop/' on GitHub Pages
    const target = code ? `${base}?room=${code}` : base;
    if (window.location.pathname + window.location.search !== target && !__STATIC__) window.history.replaceState(null, '', target);
  }, [screen, remote.room?.code]);

  // Record statistics as hands and games finish.
  useEffect(() => {
    const v = solo.controller?.view;
    if (screen === 'solo' && v) recordProgress(v, `solo:${v.gameId}`, false);
  }, [solo.version, screen, solo.controller?.view]);
  useEffect(() => {
    const v = remote.room?.game;
    if (v) recordProgress(v, `mp:${remote.room!.code}:${v.gameId}`, true);
  }, [remote.room]);

  const mutedSeats = useMemo(() => {
    const seats = remote.room?.seats ?? [];
    return seats.map((s, i) => (s.playerId && prefs.mutedPlayers.includes(s.playerId) ? i : -1)).filter((i) => i >= 0);
  }, [remote.room?.seats, prefs.mutedPlayers]);

  const leaveMp = async () => {
    await remote.leave();
    setModal(null);
    setScreen('menu');
  };

  async function hostOrJoin(code: string) {
    setBusy(true);
    setPrefs({ name: prefs.name.trim() });
    const r = screen === 'host' ? await remote.create(prefs.name.trim(), prefs.avatar) : await remote.join(code, prefs.name.trim(), prefs.avatar);
    setBusy(false);
    if (!r.ok) toast(r.error ?? t('Could not connect'));
    else setScreen('mp');
  }

  const startSolo = () => {
    const s = newSoloGame(prefs.soloSettings, prefs.name.trim() || t('You'));
    saveSolo(s); // persist immediately so pausing before the first move still resumes
    setSoloSave(s);
    setScreen('solo');
  };
  // Where the tutorial's final "play" button leads: straight into a solo game, or the solo setup screen.
  const [tutorialThen, setTutorialThen] = useState<'deal' | 'setup'>('setup');
  const openTutorial = (then: 'deal' | 'setup') => { setTutorialThen(then); setModal(null); setScreen('tutorial'); };
  // The first time someone deals a solo game, offer the tutorial (once).
  const dealSolo = () => {
    if (!prefs.tutorialOffered) { setPrefs({ tutorialOffered: true }); setModal('tutorialOffer'); return; }
    startSolo();
  };

  const resume = async () => {
    if (initialSession || loadSession()) {
      const sess = loadSession();
      if (sess) {
        setMpEnabled(true);
        const r = await remote.resume(sess.code, sess.token);
        if (r.ok) { setScreen('mp'); return; }
        toast(r.error ?? t('Could not rejoin that room.'));
      }
    }
    const s = loadSolo();
    if (s) { setSoloSave(s); setScreen('solo'); }
  };

  // ---------------------------------------------------------------- render
  let body: React.ReactNode = null;
  const modals = (
    <>
      {modal === 'tutorialOffer' && (
        <Modal title={t('New to Swoop?')} onClose={() => setModal(null)}>
          <p className="offer-text">{t('Want a quick walkthrough first? The tutorial teaches every rule in a few minutes, using practice hands on the real table.')}</p>
          <div className="stack">
            <button className="btn primary big" onClick={() => openTutorial('deal')}>{t('Show me how to play')}</button>
            <button className="btn big" onClick={() => { setModal(null); startSolo(); }}>{t('Skip, deal the cards')}</button>
          </div>
          <p className="muted tiny-text">{t('You can open the tutorial any time from the main menu.')}</p>
        </Modal>
      )}
      {modal === 'rules' && <Modal title={t('How to play')} onClose={closeSub} wide>
        {screen !== 'mp' && screen !== 'solo' && <button className="btn gold full" onClick={() => openTutorial('setup')}>{t('Try the interactive tutorial')}</button>}
        <RulesContent />{remote.room && screen === 'mp' && <><h4>{t("This room's rules")}</h4><RuleSettings value={remote.room.settings} multiplayer disabled /></>}</Modal>}
      {modal === 'settings' && (
        <Modal title={t('Settings')} onClose={closeSub}>
          <PersonalSettings prefs={prefs} onChange={setPrefs} />
          <p className="muted tiny-text">{t('These personal preferences only affect your device.')}</p>
          {returnTo && <button className="btn full" onClick={closeSub}>{t('← Back')}</button>}
        </Modal>
      )}
      {modal === 'gameMenu' && (
        <Modal title={t('Menu')} onClose={() => setModal(null)}>
          <div className="stack">
            <button className="btn primary big" onClick={() => setModal(null)}>{t('Back to game')}</button>
            <button className="btn big" onClick={() => openFromMenu('settings')}>{t('Settings')}</button>
            <button className="btn big" onClick={() => openFromMenu('rules')}>{t('Rules')}</button>
            <button className="btn big" onClick={() => openFromMenu('invite')}>{t('Invite')}</button>
            <button className="btn big danger" onClick={() => openFromMenu('leave')}>{t('Leave game')}</button>
          </div>
          <p className="muted tiny-text">{t('Online games keep going while this menu is open.')}</p>
        </Modal>
      )}
      {modal === 'stats' && <Modal title={t('Statistics')} onClose={() => setModal(null)} wide><StatsView stats={loadStats()} onReset={() => { saveStats(EMPTY_STATS); setModal(null); }} /></Modal>}
      {modal === 'invite' && remote.room && <Modal title={t('Invite friends')} onClose={closeSub}><InviteBox code={remote.room.code} toast={toast} /><p className="muted">{t('The game has started - only existing players can rejoin this room.')}</p></Modal>}
      {modal === 'leave' && (
        <Modal title={t('Leave the game?')} onClose={closeSub}>
          <p>{screen === 'mp' && remote.room?.phase !== 'lobby' ? t('An AI opponent will take over your seat and you will not be able to rejoin.') : t('You will leave this room.')}</p>
          <div className="row-end"><button className="btn ghost" onClick={closeSub}>{t('Stay')}</button><button className="btn danger" onClick={leaveMp}>{t('Leave')}</button></div>
        </Modal>
      )}
    </>
  );

  if (screen === 'menu') {
    body = <Menu canResumeSolo={!!loadSolo()} canResumeMp={!!loadSession() && !__STATIC__} onSolo={() => setScreen('solo-setup')}
      onHost={() => { setMpEnabled(true); setScreen('host'); }} onJoin={() => { setMpEnabled(true); setScreen('join'); }}
      onResume={resume} onRules={() => setModal('rules')} onTutorial={() => openTutorial('setup')} onSettings={() => setModal('settings')} onStats={() => setModal('stats')} onLang={(lang) => setPrefs({ lang })} />;
  } else if (screen === 'solo-setup') {
    body = <SoloSetup settings={prefs.soloSettings} name={prefs.name} avatar={prefs.avatar} onName={(name) => setPrefs({ name })}
      onAvatar={(avatar) => setPrefs({ avatar })} onSettings={(s) => setPrefs({ soloSettings: { ...prefs.soloSettings, ...s } })}
      onStart={dealSolo} onBack={() => setScreen('menu')} />;
  } else if (screen === 'host' || screen === 'join') {
    body = <HostJoin mode={screen} name={prefs.name} avatar={prefs.avatar} initialCode={roomParam} onName={(name) => setPrefs({ name })}
      onAvatar={(avatar) => setPrefs({ avatar })} onSubmit={hostOrJoin} onBack={() => setScreen('menu')} busy={busy} connected={remote.connected} />;
  } else if (screen === 'tutorial') {
    body = <Tutorial name={prefs.name.trim()} avatar={prefs.avatar} sortMode={prefs.sortMode} onSortMode={(sortMode) => setPrefs({ sortMode })} toast={toast}
      finishLabel={tutorialThen === 'deal' ? t('Deal the cards') : t('Play a solo game')}
      onFinish={() => { setPrefs({ tutorialOffered: true }); if (tutorialThen === 'deal') startSolo(); else setScreen('solo-setup'); }}
      onExit={() => setScreen('menu')} />;
  } else if (screen === 'solo' && solo.controller) {
    const ctl = solo.controller;
    const v = ctl.view;
    body = (
      <Table ctl={ctl} sortMode={prefs.sortMode} onSortMode={(sortMode) => setPrefs({ sortMode })} toast={toast}
        topBar={
          <div className="topbar">
            <button className="btn ghost tiny tb-side" onClick={() => setModal('score')}>{t('Score')}</button>
            <span className="tb-title">{t('Hand {n} · to {s} · {d} AI', { n: v.handNumber, s: v.settings.endScore, d: difficultyName(v.settings.aiDifficulty) })}</span>
            <button className="btn ghost tiny tb-side" onClick={() => setModal('pause')} aria-label={t('Pause')}>❚❚ {t('Pause')}</button>
          </div>
        }
        overlay={
          <>
            {v.phase === 'handOver' && <HandSummary view={v} seats={ctl.seats} mySeat={0} onContinue={solo.continueHand} />}
            {v.phase === 'gameOver' && (
              <GameOver view={v} seats={ctl.seats} mySeat={0} actions={<>
                <button className="btn ghost" onClick={() => { clearSolo(); setSoloSave(null); setScreen('menu'); }}>{t('Main menu')}</button>
                <button className="btn primary" onClick={() => { clearSolo(); startSolo(); }}>{t('Play again')}</button>
              </>} />
            )}
            {modal === 'score' && <Modal title={t('Score')} onClose={() => setModal(null)} wide><ScoreSheet view={v} seats={ctl.seats} mySeat={0} /></Modal>}
            {modal === 'pause' && (
              <Modal title={t('Paused')} onClose={() => setModal(null)}>
                <div className="stack">
                  <button className="btn primary big" onClick={() => setModal(null)}>{t('Resume')}</button>
                  <button className="btn big" onClick={() => openFromMenu('settings')}>{t('Settings')}</button>
                  <button className="btn big" onClick={() => openFromMenu('rules')}>{t('Rules')}</button>
                  <button className="btn big" onClick={() => { setModal(null); setScreen('menu'); toast(t('Game saved - resume from the menu')); }}>{t('Save & exit to menu')}</button>
                  <ConfirmButton label={t('New game')} confirmLabel={t('Tap again to abandon this game')} onConfirm={() => { clearSolo(); setModal(null); startSolo(); }} />
                </div>
              </Modal>
            )}
          </>
        } />
    );
  } else if (screen === 'mp') {
    const room = remote.room;
    if (!room) {
      body = (
        <div className="screen center-screen">
          <h1 className="logo small">SWOOP</h1>
          <p>{remote.connected ? t('Rejoining your room…') : t('Connecting to the server…')}</p>
          <button className="btn" onClick={() => setScreen('menu')}>{t('Back to menu')}</button>
        </div>
      );
    } else if (room.phase === 'lobby') {
      body = <Lobby remote={remote} toast={toast} onLeave={() => setModal('leave')} onRules={() => setModal('rules')} />;
    } else {
      const ctl = remoteController(remote)!;
      const v = ctl.view;
      const call = async (ev: string, payload?: unknown) => { const r = await remote.emit(ev, payload); if (!r.ok) toast(r.error ?? t('Error')); };
      const host = room.you.isHost;
      const humansConnected = room.seats.filter((s) => s.kind === 'human' && s.connected).length;
      const votes = room.rematchVotes.filter(Boolean).length;
      body = (
        <Table ctl={ctl} sortMode={prefs.sortMode} onSortMode={(sortMode) => setPrefs({ sortMode })} toast={toast} isHost={host}
          onReplaceWithAI={(seat) => call('game:replaceWithAI', { seat })}
          topBar={
            <div className="topbar">
              <span className="row-gap tb-side">
                <button className="btn ghost tiny" onClick={() => setModal('score')}>{t('Score')}</button>
              </span>
              <span className="tb-title" onClick={() => setShowTiming((v) => !v)}>
                <span className={`conn ${remote.connected ? 'on' : 'off'}`} /> {t('Room {c} · Hand {n} · to {s}', { c: room.code, n: v.handNumber, s: v.settings.endScore })}
              </span>
              <span className="row-gap tb-side right">
                {prefs.showChat && <button className="btn ghost tiny" onClick={() => { setChatOpen(true); setUnread(0); }}>{t('Chat')}{unread > 0 && <span className="badge">{unread}</span>}</button>}
                <button className="btn ghost tiny" onClick={() => setModal('gameMenu')} aria-label={t('Menu')}>☰ {t('Menu')}</button>
              </span>
            </div>
          }
          side={<>
            {showTiming && <NetTiming onClose={() => setShowTiming(false)} />}
            {!remote.connected && <div className="banner warn floating">{t('Connection lost - reconnecting… your seat and cards are safe.')}</div>}
            {prefs.showChat && <ReactionBubbles messages={remote.chat} mutedSeats={mutedSeats} enabled={prefs.showChat} />}
            <ChatPanel open={chatOpen} onClose={() => setChatOpen(false)} messages={remote.chat} enabled={room.settings.chatEnabled}
              mutedSeats={mutedSeats} onSend={(kind, text) => call('chat:send', { kind, text })}
              onToggleMute={(seat) => {
                const pid = room.seats[seat]?.playerId;
                if (!pid || seat === room.you.seat) return;
                const muted = prefs.mutedPlayers.includes(pid);
                setPrefs({ mutedPlayers: muted ? prefs.mutedPlayers.filter((x) => x !== pid) : [...prefs.mutedPlayers, pid] });
                toast(muted ? t('Unmuted {name}', { name: room.seats[seat].name }) : t('Muted {name}', { name: room.seats[seat].name }));
              }} />
          </>}
          overlay={<>
            {modal === 'score' && <Modal title={t('Score')} onClose={() => setModal(null)} wide><ScoreSheet view={v} seats={ctl.seats} mySeat={ctl.mySeat} /></Modal>}
            {room.phase === 'handOver' && v.handResult && (
              <HandSummary view={v} seats={ctl.seats} mySeat={ctl.mySeat} readyNext={room.readyNext} onContinue={() => call('game:readyNext')}
                waitingNote={room.readyNext[ctl.mySeat] ? t('Waiting for everyone to review the results.') : undefined} />
            )}
            {room.phase === 'gameOver' && v.gameResult && (
              <GameOver view={v} seats={ctl.seats} mySeat={ctl.mySeat} actions={<>
                <button className="btn ghost" onClick={() => setModal('leave')}>{t('Leave room')}</button>
                {host && <button className="btn" onClick={() => call('game:toLobby')}>{t('Return to Lobby')}</button>}
                <button className={`btn ${room.rematchVotes[ctl.mySeat] ? '' : 'primary'}`} onClick={() => call('game:rematchVote', { vote: !room.rematchVotes[ctl.mySeat] })}>
                  {room.rematchVotes[ctl.mySeat] ? t('Voted rematch ({v}/{n})', { v: votes, n: humansConnected }) : t('Vote rematch ({v}/{n})', { v: votes, n: humansConnected })}
                </button>
                {host && <button className="btn gold" onClick={() => call('game:rematch')}>{t('Start rematch now')}</button>}
              </>} />
            )}
          </>} />
      );
    }
  } else {
    body = <div className="screen center-screen"><button className="btn" onClick={() => setScreen('menu')}>{t('Back to menu')}</button></div>;
  }

  return (
    <div className="app">
      {body}
      {modals}
      {toastMsg && <div key={toastMsg.id} className="toast" role="alert">{toastMsg.text}</div>}
    </div>
  );
}
