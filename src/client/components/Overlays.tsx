import type { ReactNode } from 'react';
import { cardPoints } from '../../shared/engine';
import type { PlayerView } from '../../shared/types';
import type { SeatMeta } from '../lib/controllers';
import { Card } from './Card';
import { t, tn } from '../lib/i18n';
import { Rich } from './Rich';

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose?: () => void; wide?: boolean }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className={`modal ${wide ? 'wide' : ''}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="row-between modal-head">
          <h2>{title}</h2>
          {onClose && <button className="btn tiny" onClick={onClose} aria-label={t('Close')}>✕</button>}
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function HandSummary({ view, seats, mySeat, readyNext, onContinue, waitingNote }: {
  view: PlayerView; seats: SeatMeta[]; mySeat: number; readyNext?: boolean[]; onContinue: () => void; waitingNote?: string;
}) {
  const r = view.handResult!;
  const iAmReady = readyNext?.[mySeat];
  return (
    <Modal title={t('Hand {n} complete', { n: r.handNumber })} wide>
      <p className="winner-line">🏆 <b>{seats[r.winner]?.name}</b> {r.winner === mySeat ? t('went out - nicely done!') : t('went out.')}</p>
      <div className="summary-rows">
        {[0, 1, 2, 3].map((seat) => (
          <div key={seat} className={`summary-row ${seat === r.winner ? 'won' : ''}`}>
            <div className="sr-name"><span className="avatar">{seats[seat]?.avatar}</span>{seats[seat]?.name}
              {readyNext && seats[seat]?.kind === 'human' && <span className={`ready-dot ${readyNext[seat] ? 'on' : ''}`}>{readyNext[seat] ? t('Ready') : t('Reviewing')}</span>}
            </div>
            <div className="sr-cards">
              {r.remaining[seat].length === 0 ? <span className="muted">{t('No cards')}</span> :
                [...r.remaining[seat]].sort((a, b) => cardPoints(b.rank) - cardPoints(a.rank)).map((c) => <Card key={c.id} card={c} size="xs" />)}
            </div>
            <div className="sr-pts">
              <span className="pen">+{r.penalties[seat]}</span>
              <span key={r.totals[seat]} className="score-pop total">{r.totals[seat]}</span>
            </div>
          </div>
        ))}
      </div>
      <p className="muted">{t('Game ends when anyone reaches {s} points. Next dealer: {name}.', { s: view.settings.endScore, name: seats[view.dealer === 3 ? 0 : view.dealer + 1]?.name ?? '' })}</p>
      <div className="row-end">
        {waitingNote && <span className="muted">{waitingNote}</span>}
        <button className="btn primary" disabled={!!iAmReady} onClick={onContinue}>{iAmReady ? t('Waiting for others…') : t('Continue to Next Hand')}</button>
      </div>
    </Modal>
  );
}

export function GameOver({ view, seats, mySeat, actions }: { view: PlayerView; seats: SeatMeta[]; mySeat: number; actions: ReactNode }) {
  const g = view.gameResult!;
  const medals = ['🥇', '🥈', '🥉', t('4th')];
  return (
    <Modal title={t('Game over')} wide>
      <div className={`gameover-hero ${g.winner === mySeat ? 'confetti' : ''}`}>
        {g.tie ? <h3>{t("It's a tie for the lowest score - no winner this time!")}</h3>
          : <h3>{g.winner === mySeat ? `🎉 ${t('You win!')} 🎉` : t('{name} wins!', { name: seats[g.winner!]?.name ?? '' })}</h3>}
        {g.winner === mySeat && <div className="confetti-layer" aria-hidden>{Array.from({ length: 24 }, (_, i) => <i key={i} style={{ ['--k' as string]: i } as React.CSSProperties} />)}</div>}
      </div>
      <ol className="rankings">
        {g.rankings.map((r) => (
          <li key={r.seat} className={r.seat === mySeat ? 'me' : ''}>
            <span className="medal">{medals[r.place - 1]}</span>
            <span className="avatar">{seats[r.seat]?.avatar}</span>
            <span className="rk-name">{seats[r.seat]?.name}</span>
            <span className="rk-score">{r.score}</span>
          </li>
        ))}
      </ol>
      <div className="stat-grid small">
        {[0, 1, 2, 3].map((s) => (
          <div key={s} className="mini-stat">
            <b>{seats[s]?.name}</b>
            <span>{t('{h} hands won · {sw} swoops · {c} collects (max {m})', { h: view.stats[s].handsWon, sw: view.stats[s].swoops, c: view.stats[s].collections, m: view.stats[s].largestCollect })}</span>
          </div>
        ))}
      </div>
      <p className="muted">{tn(view.history.length, '{n} hand played.', '{n} hands played.')}</p>
      <div className="row-end wrap">{actions}</div>
    </Modal>
  );
}

/** Running score sheet: the total so far, then each finished hand's penalties (newest first). */
export function ScoreSheet({ view, seats, mySeat }: { view: PlayerView; seats: SeatMeta[]; mySeat: number }) {
  const lowest = Math.min(...view.scores);
  const hands = [...view.history].reverse();
  return (
    <div className="score-sheet">
      <div className="sc-scroll">
        <table className="sc-table">
          <thead>
            <tr>
              <th className="sc-hand">{t('Hand')}</th>
              {[0, 1, 2, 3].map((s) => (
                <th key={s} className={s === mySeat ? 'me' : ''}><span className="avatar">{seats[s]?.avatar}</span><span className="sc-name">{seats[s]?.name}</span></th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="sc-total">
              <td className="sc-hand">{t('Total')}</td>
              {view.scores.map((sc, s) => <td key={s} className={`${s === mySeat ? 'me' : ''} ${view.history.length && sc === lowest ? 'lead' : ''}`}>{sc}</td>)}
            </tr>
            {hands.map((h) => (
              <tr key={h.handNumber}>
                <td className="sc-hand">{h.handNumber}</td>
                {h.penalties.map((p, s) => <td key={s} className={s === mySeat ? 'me' : ''}>{s === h.winner ? <span className="sc-won" title={t('Went out')}>🏆 0</span> : `+${p}`}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!hands.length && <p className="muted">{t('No hands finished yet.')}</p>}
      <p className="muted tiny-text">{t('Lowest total wins. The game ends when anyone reaches {s} points.', { s: view.settings.endScore })}</p>
    </div>
  );
}

/** Rules as [kind, text] rows; text is an English key (translated) and supports **bold**. */
const RULES: ['p' | 'h' | 'li', string][] = [
  ['p', '**Goal:** get rid of every card you own - hand, face-up table cards and face-down Mystery Cards - while collecting the fewest penalty points. The game ends when someone reaches the target score (default 300); the lowest total wins.'],
  ['h', 'Deck & points'],
  ['p', "Two decks plus four Jokers (108 cards). Suits don't matter. Aces are low, Kings high. Ace 1 · 2-9 face value · J/Q/K 10 · **10 and Joker 50**."],
  ['h', 'Setup'],
  ['p', 'Each player gets 19 cards: 4 face-down Mystery Cards, each covered by a face-up card, and 11 in hand. 32 cards are set aside. The player left of the dealer starts; play goes to the left.'],
  ['h', 'Your turn'],
  ['li', 'Play one or more cards of the **same rank** from your hand and/or face-up table cards.'],
  ['li', 'On an empty Pile, anything goes. Otherwise play cards **equal to or lower** than the top card.'],
  ['li', 'Play a **higher** card and you **collect the Pile** into your hand; your card starts the new Pile. You may then add matching cards (including ones you just picked up).'],
  ['li', 'Once a face-up card is played, the Mystery Card under it becomes available. Mystery Cards are played blind at the start of a turn: equal/lower plays normally, higher means you collect the Pile.'],
  ['h', 'SWOOP!'],
  ['li', "Four of the same rank in a row on top of the Pile (even across several players' turns), or any **10** or **Joker**, sweeps the whole Pile out of the game."],
  ['li', 'The player who Swooped goes again and may start the new Pile with anything.'],
  ['li', '10s and Jokers can only be played at the start of a turn. Unplayed, they cost 50 points each.'],
  ['h', 'Scoring'],
  ['p', 'A hand ends the moment someone has no cards left. They score 0; everyone else adds the value of every card they still own, including Mystery Cards. A tie for the lowest final score means no winner.'],
  ['h', 'Rule options'],
  ['li', "**Max four matching** (on by default): you can't push a run past four. When off, bigger sets are allowed - still Swoops at four."],
  ['li', '**Add matching after collecting** (on by default).'],
  ['li', '**Play a newly uncovered Mystery Card in the same turn** (off by default).']
];

export function RulesContent() {
  // Group consecutive list items into one <ul>.
  const out: ReactNode[] = [];
  let list: ReactNode[] = [];
  const flush = () => { if (list.length) { out.push(<ul key={`u${out.length}`}>{list}</ul>); list = []; } };
  RULES.forEach(([kind, text], i) => {
    if (kind === 'li') { list.push(<li key={i}><Rich inline text={t(text)} /></li>); return; }
    flush();
    out.push(kind === 'h' ? <h4 key={i}>{t(text)}</h4> : <p key={i}><Rich inline text={t(text)} /></p>);
  });
  flush();
  return <div className="rules">{out}</div>;
}
