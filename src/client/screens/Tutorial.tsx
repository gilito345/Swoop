import { Fragment, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { applyAction, EngineError, viewFor } from '../../shared/engine';
import type { Action, GameState } from '../../shared/types';
import { HandSummary, Modal } from '../components/Overlays';
import { Table } from '../components/Table';
import type { ActResult, GameController, SeatMeta } from '../lib/controllers';
import { judge, LESSONS } from '../lib/tutorial';

/** Render a tutorial string: paragraphs separated by blank lines, **bold** spans. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('\n\n').map((para, i) => (
        <p key={i}>
          {para.split(/(\*\*[^*]+\*\*)/).map((part, j) =>
            part.startsWith('**') ? <b key={j}>{part.slice(2, -2)}</b> : <Fragment key={j}>{part}</Fragment>)}
        </p>
      ))}
    </>
  );
}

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
    if (complete) return { ok: false, error: 'Tap Next to continue.' };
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
      { name: name || 'You', avatar, kind: 'human', connected: true, aiControlled: false, isHost: false } as SeatMeta,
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
          <h2>You're ready to play!</h2>
          <p className="muted">Quick recap:</p>
          <ul>
            <li>Play cards <b>equal to or lower</b> than the top of the Pile. Several of the same rank count as one play.</li>
            <li>Play <b>higher</b> and you <b>collect the Pile</b>.</li>
            <li><b>Four in a row</b>, a <b>10</b> or a <b>Joker</b> means <b>SWOOP</b>: the Pile is gone and you go again.</li>
            <li>Face-up table cards play like hand cards. <b>Mystery Cards</b> are played blind at the start of a turn.</li>
            <li>First to run out of cards scores 0. Everyone else adds up what they hold. <b>Lowest total wins.</b></li>
          </ul>
          <p className="muted">There are a few optional rules (like the "max four matching" limit) under How to Play and on the game setup screen.</p>
          <div className="stack">
            <button className="btn primary big" onClick={onFinish}>{finishLabel}</button>
            <button className="btn" onClick={() => { setFinished(false); goTo(0); }}>Replay the tutorial</button>
            <button className="btn ghost" onClick={onExit}>Back to menu</button>
          </div>
        </section>
      </div>
    );
  }

  const nextLabel = li + 1 < LESSONS.length ? 'Next →' : 'Finish';
  // Each lesson opens with its explanation over the table; then a slim bar shows just the task.
  const explain: ReactNode = reading ? (
    <Modal title={`${li + 1}/${LESSONS.length} · ${lesson.title}`}>
      <div className="coach-intro"><Rich text={lesson.intro} /></div>
      <div className="row-end wrap">
        {readingOnly ? (
          <>
            <button className="btn ghost" onClick={() => setReading(false)}>Look at the table</button>
            <button className="btn primary" onClick={() => goTo(li + 1)}>{nextLabel}</button>
          </>
        ) : (
          <button className="btn primary" onClick={() => setReading(false)}>{complete ? 'Close' : 'Got it, let me try'}</button>
        )}
      </div>
    </Modal>
  ) : null;

  const coach: ReactNode = reading ? null : (
    <div className="coach" role="region" aria-label="Tutorial">
      <div className="coach-head">
        <span className="coach-step">{li + 1}/{LESSONS.length}</span>
        <b className="coach-title">{lesson.title}</b>
        <button className="btn tiny ghost" onClick={() => setReading(true)} aria-label="Show the explanation again">?</button>
      </div>
      {/* One message at a time keeps the bar small: what went wrong, or what to do next, or how it went. */}
      {feedback && !feedback.good ? (
        <div className="coach-feedback retry"><Rich text={feedback.text} /></div>
      ) : !canContinue && step.task ? (
        <div className="coach-task">
          {feedback?.good && feedback.text && <div className="coach-good-line"><Rich text={`✓ ${feedback.text}`} /></div>}
          <Rich text={step.task} />
        </div>
      ) : readingOnly ? (
        <div className="coach-task"><p>Have a look around, then tap Next.</p></div>
      ) : feedback?.good && feedback.text ? (
        <div className="coach-feedback good"><Rich text={feedback.text} /></div>
      ) : null}
      <div className="coach-actions">
        {li > 0 && <button className="btn tiny ghost" onClick={() => goTo(li - 1)}>← Back</button>}
        {!readingOnly && <button className="btn tiny ghost" onClick={() => goTo(li)}>Restart</button>}
        <span className="spacer" />
        {!canContinue && step.solve && <button className="btn tiny" onClick={() => void act(step.solve!(stateRef.current))}>Show me</button>}
        {canContinue && state.phase === 'playing' && <button className="btn tiny primary" onClick={() => goTo(li + 1)}>{nextLabel}</button>}
        {canContinue && state.phase !== 'playing' && <button className="btn tiny primary" onClick={() => setShowSummary(true)}>See the scores →</button>}
      </div>
    </div>
  );

  const view = ctl.view;
  return (
    <Table key={`${lesson.id}-${run}`} ctl={ctl} sortMode={sortMode} onSortMode={onSortMode} toast={toast}
      topBar={
        <>
          <div className="topbar">
            <button className="btn ghost tiny" onClick={onExit}>✕ Exit</button>
            <span className="tb-title">Tutorial</span>
            <button className="btn ghost tiny" onClick={() => goTo(li + 1)}>Skip lesson</button>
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
