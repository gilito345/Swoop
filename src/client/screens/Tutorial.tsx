import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { applyAction, EngineError, viewFor } from '../../shared/engine';
import type { Action, GameState } from '../../shared/types';
import { HandSummary, Modal } from '../components/Overlays';
import { Table } from '../components/Table';
import type { ActResult, GameController, SeatMeta } from '../lib/controllers';
import { judge, LESSONS } from '../lib/tutorial';

import { Rich as RichRaw } from '../components/Rich';
import { t, tServer } from '../lib/i18n';

/** Tutorial strings are English keys; translate (engine messages too) and render with **bold**. */
const Rich = ({ text }: { text: string }) => <RichRaw text={tServer(text)} />;

const RECAP = [
  'Play cards **equal to or lower** than the top of the Pile. Several of the same rank count as one play.',
  'Play **higher** and you **collect the Pile**.',
  '**Four in a row**, a **10** or a **Joker** means **SWOOP**: the Pile is gone and you go again.',
  'Face-up table cards play like hand cards. **Mystery Cards** are played blind at the start of a turn.',
  'First to run out of cards scores 0. Everyone else adds up what they hold. **Lowest total wins.**'
];

const BOTS: [string, string][] = [['Ava', '🦉'], ['Milo', '🐯'], ['Zara', '🐙']];

export function Tutorial({ name, avatar, sortMode, onSortMode, toast, finishLabel, onFinish, onExit }: {
  name: string; avatar: string;
  sortMode: 'rank' | 'points' | 'none'; onSortMode: (m: 'rank' | 'points' | 'none') => void;
  toast: (msg: string) => void;
  /** Main button on the last screen, e.g. "Deal the cards". */
  finishLabel: string;
  onFinish: () => void;
  onExit: () => void;
}) {
  const [li, setLi] = useState(0);
  const [si, setSi] = useState(0);
  const [state, setState] = useState<GameState>(() => LESSONS[0].build());
  const [feedback, setFeedback] = useState<{ good: boolean; text: string } | null>(null);
  const [complete, setComplete] = useState(false);
  const [reading, setReading] = useState(true);
  const [finished, setFinished] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [run, setRun] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  const lesson = LESSONS[li];
  const step = lesson.steps[si];
  const readingOnly = !step.check;
  const canContinue = readingOnly || complete;

  const goTo = useCallback((i: number) => {
    if (i >= LESSONS.length) { setFinished(true); return; }
    const s = LESSONS[i].build();
    stateRef.current = s;
    setState(s);
    setLi(i);
    setSi(0);
    setFeedback(null);
    setComplete(false);
    setReading(true);
    setShowSummary(false);
    setRun((r) => r + 1);
  }, []);

  const act = useCallback(async (a: Action): Promise<ActResult> => {
    if (complete) return { ok: false, error: t('Tap Next to continue.') };
    const before = stateRef.current;
    const after = structuredClone(before);
    try { applyAction(after, 0, a); } catch (e) {
      if (e instanceof EngineError) { setFeedback({ good: false, text: e.message }); return { ok: false, error: e.message, code: e.code }; }
      throw e;
    }
    const v = judge(step, before, after, a);
    if (!v.ok) { setFeedback({ good: false, text: v.why }); return { ok: true }; } // the move is undone; the coach explains
    stateRef.current = after;
    setState(after);
    setFeedback(step.done ? { good: true, text: step.done } : null);
    if (si + 1 < lesson.steps.length) setSi(si + 1);
    else setComplete(true);
    return { ok: true };
  }, [complete, step, si, lesson]);

  const ctl: GameController = useMemo(() => ({
    view: viewFor(state, 0),
    seats: [
      { name: name || t('You'), avatar, kind: 'human', connected: true, aiControlled: false, isHost: false } as SeatMeta,
      ...BOTS.map(([n, a]) => ({ name: n, avatar: a, kind: 'ai', connected: true, aiControlled: false, isHost: false } as SeatMeta))
    ],
    mySeat: 0,
    act,
    turnDeadline: null,
    multiplayer: false
  }), [state, name, avatar, act]);

  if (finished) {
    return (
      <div className="screen setup">
        <section className="panel tutorial-done">
          <h2>{t("You're ready to play!")}</h2>
          <p className="muted">{t('Quick recap:')}</p>
          <ul>
            {RECAP.map((r) => <li key={r}><RichRaw inline text={t(r)} /></li>)}
          </ul>
          <p className="muted">{t('There are a few optional rules (like the "max four matching" limit) under How to Play and on the game setup screen.')}</p>
          <div className="stack">
            <button className="btn primary big" onClick={onFinish}>{finishLabel}</button>
            <button className="btn" onClick={() => { setFinished(false); goTo(0); }}>{t('Replay the tutorial')}</button>
            <button className="btn ghost" onClick={onExit}>{t('Back to menu')}</button>
          </div>
        </section>
      </div>
    );
  }

  const nextLabel = li + 1 < LESSONS.length ? t('Next →') : t('Finish');
  // Each lesson opens with its explanation over the table; then a slim bar shows just the task.
  const explain: ReactNode = reading ? (
    <Modal title={`${li + 1}/${LESSONS.length} · ${t(lesson.title)}`}>
      <div className="coach-intro"><Rich text={lesson.intro} /></div>
      <div className="row-end wrap">
        {readingOnly ? (
          <>
            <button className="btn ghost" onClick={() => setReading(false)}>{t('Look at the table')}</button>
            <button className="btn primary" onClick={() => goTo(li + 1)}>{nextLabel}</button>
          </>
        ) : (
          <button className="btn primary" onClick={() => setReading(false)}>{complete ? t('Close') : t('Got it, let me try')}</button>
        )}
      </div>
    </Modal>
  ) : null;

  const coach: ReactNode = reading ? null : (
    <div className="coach" role="region" aria-label={t('Tutorial')}>
      <div className="coach-head">
        <span className="coach-step">{li + 1}/{LESSONS.length}</span>
        <b className="coach-title">{t(lesson.title)}</b>
        <button className="btn tiny ghost" onClick={() => setReading(true)} aria-label={t('Show the explanation again')}>?</button>
      </div>
      {/* One message at a time keeps the bar small: what went wrong, or what to do next, or how it went. */}
      {feedback && !feedback.good ? (
        <div className="coach-feedback retry"><Rich text={feedback.text} /></div>
      ) : !canContinue && step.task ? (
        <div className="coach-task">
          {feedback?.good && feedback.text && <div className="coach-good-line"><RichRaw text={`✓ ${tServer(feedback.text)}`} /></div>}
          <Rich text={step.task} />
        </div>
      ) : readingOnly ? (
        <div className="coach-task"><p>{t('Have a look around, then tap Next.')}</p></div>
      ) : feedback?.good && feedback.text ? (
        <div className="coach-feedback good"><Rich text={feedback.text} /></div>
      ) : null}
      <div className="coach-actions">
        {li > 0 && <button className="btn tiny ghost" onClick={() => goTo(li - 1)}>{t('← Back')}</button>}
        {!readingOnly && <button className="btn tiny ghost" onClick={() => goTo(li)}>{t('Restart')}</button>}
        <span className="spacer" />
        {!canContinue && step.solve && <button className="btn tiny" onClick={() => void act(step.solve!(stateRef.current))}>{t('Show me')}</button>}
        {canContinue && state.phase === 'playing' && <button className="btn tiny primary" onClick={() => goTo(li + 1)}>{nextLabel}</button>}
        {canContinue && state.phase !== 'playing' && <button className="btn tiny primary" onClick={() => setShowSummary(true)}>{t('See the scores →')}</button>}
      </div>
    </div>
  );

  const view = ctl.view;
  return (
    <Table key={`${lesson.id}-${run}`} ctl={ctl} sortMode={sortMode} onSortMode={onSortMode} toast={toast}
      topBar={
        <>
          <div className="topbar">
            <button className="btn ghost tiny" onClick={onExit}>{t('✕ Exit')}</button>
            <span className="tb-title">{t('Tutorial')}</span>
            <button className="btn ghost tiny" onClick={() => goTo(li + 1)}>{t('Skip lesson')}</button>
          </div>
        </>
      }
      side={coach}
      overlay={<>
        {explain}
        {showSummary && view.handResult && <HandSummary view={view} seats={ctl.seats} mySeat={0} onContinue={() => goTo(li + 1)} />}
      </>} />
  );
}
