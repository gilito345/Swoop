import type { ReactNode } from 'react';
import { cardPoints } from '../../shared/engine';
import type { PlayerView } from '../../shared/types';
import type { SeatMeta } from '../lib/controllers';
import { Card } from './Card';

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose?: () => void; wide?: boolean }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className={`modal ${wide ? 'wide' : ''}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="row-between modal-head">
          <h2>{title}</h2>
          {onClose && <button className="btn tiny" onClick={onClose} aria-label="Close">✕</button>}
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
    <Modal title={`Hand ${r.handNumber} complete`} wide>
      <p className="winner-line">🏆 <b>{seats[r.winner]?.name}</b> went out{r.winner === mySeat ? ' - nicely done!' : '.'}</p>
      <div className="summary-rows">
        {[0, 1, 2, 3].map((seat) => (
          <div key={seat} className={`summary-row ${seat === r.winner ? 'won' : ''}`}>
            <div className="sr-name"><span className="avatar">{seats[seat]?.avatar}</span>{seats[seat]?.name}
              {readyNext && seats[seat]?.kind === 'human' && <span className={`ready-dot ${readyNext[seat] ? 'on' : ''}`}>{readyNext[seat] ? 'Ready' : 'Reviewing'}</span>}
            </div>
            <div className="sr-cards">
              {r.remaining[seat].length === 0 ? <span className="muted">No cards</span> :
                [...r.remaining[seat]].sort((a, b) => cardPoints(b.rank) - cardPoints(a.rank)).map((c) => <Card key={c.id} card={c} size="xs" />)}
            </div>
            <div className="sr-pts">
              <span className="pen">+{r.penalties[seat]}</span>
              <span key={r.totals[seat]} className="score-pop total">{r.totals[seat]}</span>
            </div>
          </div>
        ))}
      </div>
      <p className="muted">Game ends when anyone reaches {view.settings.endScore} points. Next dealer: {seats[view.dealer === 3 ? 0 : view.dealer + 1]?.name}.</p>
      <div className="row-end">
        {waitingNote && <span className="muted">{waitingNote}</span>}
        <button className="btn primary" disabled={!!iAmReady} onClick={onContinue}>{iAmReady ? 'Waiting for others…' : 'Continue to Next Hand'}</button>
      </div>
    </Modal>
  );
}

export function GameOver({ view, seats, mySeat, actions }: { view: PlayerView; seats: SeatMeta[]; mySeat: number; actions: ReactNode }) {
  const g = view.gameResult!;
  const medals = ['🥇', '🥈', '🥉', '4th'];
  return (
    <Modal title="Game over" wide>
      <div className={`gameover-hero ${g.winner === mySeat ? 'confetti' : ''}`}>
        {g.tie ? <h3>It's a tie for the lowest score - no winner this time!</h3>
          : <h3>{g.winner === mySeat ? '🎉 You win! 🎉' : `${seats[g.winner!]?.name} wins!`}</h3>}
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
            <span>{view.stats[s].handsWon} hands won · {view.stats[s].swoops} swoops · {view.stats[s].collections} collects (max {view.stats[s].largestCollect})</span>
          </div>
        ))}
      </div>
      <p className="muted">{view.history.length} hands played.</p>
      <div className="row-end wrap">{actions}</div>
    </Modal>
  );
}

export function RulesContent() {
  return (
    <div className="rules">
      <p><b>Goal:</b> get rid of every card you own - hand, face-up table cards and face-down Mystery Cards - while collecting the fewest penalty points. The game ends when someone reaches the target score (default 300); the lowest total wins.</p>
      <h4>Deck & points</h4>
      <p>Two decks plus four Jokers (108 cards). Suits don't matter. Aces are low, Kings high. Ace 1 · 2-9 face value · J/Q/K 10 · <b>10 and Joker 50</b>.</p>
      <h4>Setup</h4>
      <p>Each player gets 19 cards: 4 face-down Mystery Cards, each covered by a face-up card, and 11 in hand. 32 cards are set aside. The player left of the dealer starts; play goes to the left.</p>
      <h4>Your turn</h4>
      <ul>
        <li>Play one or more cards of the <b>same rank</b> from your hand and/or face-up table cards.</li>
        <li>On an empty Pile, anything goes. Otherwise play cards <b>equal to or lower</b> than the top card.</li>
        <li>Play a <b>higher</b> card and you <b>collect the Pile</b> into your hand; your card starts the new Pile. You may then add matching cards (including ones you just picked up).</li>
        <li>Once a face-up card is played, the Mystery Card under it becomes available. Mystery Cards are played blind at the start of a turn: equal/lower plays normally, higher means you collect the Pile.</li>
      </ul>
      <h4>SWOOP!</h4>
      <ul>
        <li>Four of the same rank in a row on top of the Pile (even across several players' turns), or any <b>10</b> or <b>Joker</b>, sweeps the whole Pile out of the game.</li>
        <li>The player who Swooped goes again and may start the new Pile with anything.</li>
        <li>10s and Jokers can only be played at the start of a turn. Unplayed, they cost 50 points each.</li>
      </ul>
      <h4>Scoring</h4>
      <p>A hand ends the moment someone has no cards left. They score 0; everyone else adds the value of every card they still own, including Mystery Cards. A tie for the lowest final score means no winner.</p>
      <h4>Rule options</h4>
      <ul>
        <li><b>Max four matching</b> (on by default): you can't push a run past four. When off, bigger sets are allowed - still Swoops at four.</li>
        <li><b>Add matching after collecting</b> (on by default).</li>
        <li><b>Play a newly uncovered Mystery Card in the same turn</b> (off by default).</li>
      </ul>
    </div>
  );
}
