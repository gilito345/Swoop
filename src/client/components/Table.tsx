import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cardPoints, classifyForView, isSwoopCard, rankOrder } from '../../shared/engine';
import { eventLine, rankWord, t, tn } from '../lib/i18n';
import type { Card as CardT, GameEvent } from '../../shared/types';
import type { GameController } from '../lib/controllers';
import { sfx } from '../lib/sound';
import { Card, type CardTone } from './Card';
import { Rich } from './Rich';
import { prettyMove, sendNote, surprisingMove, type Surprise } from '../lib/training';

type Pos = 'bottom' | 'left' | 'top' | 'right';
const POS: Pos[] = ['bottom', 'left', 'top', 'right'];

interface Props {
  ctl: GameController;
  sortMode: 'rank' | 'points' | 'none';
  onSortMode: (m: 'rank' | 'points' | 'none') => void;
  topBar: ReactNode;
  overlay?: ReactNode;
  side?: ReactNode;
  onReplaceWithAI?: (seat: number) => void;
  isHost?: boolean;
  toast: (msg: string) => void;
}

interface Fx { id: number; kind: 'swoop' | 'collect'; cards: CardT[]; to?: Pos; label?: string }

export function Table({ ctl, sortMode, onSortMode, topBar, overlay, side, onReplaceWithAI, isHost, toast }: Props) {
  const { view, seats, mySeat } = ctl;
  const me = view.players[mySeat];
  const posOf = (seat: number): Pos => POS[(seat - mySeat + 4) % 4];
  const seatAt = (p: Pos) => (mySeat + POS.indexOf(p)) % 4;
  const myTurn = view.phase === 'playing' && view.current === mySeat && !seats[mySeat]?.aiControlled;

  const [selected, setSelected] = useState<string[]>([]);
  const [mystery, setMystery] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<null | { ids: string[] }>(null);
  // "This was a surprising move" prompt (selected players only; see surprisingMove).
  const [surprise, setSurprise] = useState<Surprise | null>(null);
  const [why, setWhy] = useState('');
  const [quietGame, setQuietGame] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fx, setFx] = useState<Fx[]>([]);
  const [banner, setBanner] = useState<{ id: number; text: string; sub?: string } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [dealKey, setDealKey] = useState(0);
  const [revealed, setRevealed] = useState<string | null>(null);
  const prevPile = useRef<CardT[]>(view.pile);
  const lastEventId = useRef<number>(Math.max(0, ...view.log.map((e) => e.id)));
  const wasMyTurn = useRef(myTurn);

  // Clear selection whenever the table changes.
  useEffect(() => { setSelected([]); setMystery(null); setConfirm(null); }, [view.seq]);

  // Animations + sounds driven by authoritative events (purely cosmetic; never affects game flow).
  useEffect(() => {
    const fresh = view.log.filter((e) => e.id > lastEventId.current);
    if (fresh.length) lastEventId.current = fresh[fresh.length - 1].id;
    let pileBefore = prevPile.current;
    for (const e of fresh) handleEvent(e, pileBefore);
    prevPile.current = view.pile;
    if (myTurn && !wasMyTurn.current) sfx.turn();
    wasMyTurn.current = myTurn;

    function handleEvent(e: GameEvent, before: CardT[]) {
      const name = seats[e.seat]?.name ?? t('Seat {n}', { n: e.seat + 1 });
      switch (e.type) {
        case 'deal': setDealKey((k) => k + 1); break;
        case 'play': case 'add': sfx.play(); break;
        case 'reveal': sfx.reveal(); if (e.cards?.[0]) setRevealed(e.cards[0].id); break;
        case 'swoop': {
          sfx.swoop();
          const cards = [...before, ...(e.cards ?? [])].filter((c, i, a) => a.findIndex((x) => x.id === c.id) === i);
          addFx({ id: e.id, kind: 'swoop', cards });
          setBanner({ id: e.id, text: 'SWOOP!', sub: e.swoopKind === 'four' ? t('{name} made four of a kind', { name }) : t('{name} played a {rank}', { name, rank: rankWord(e.cards![0].rank) }) });
          pileBefore = [];
          break;
        }
        case 'collect': {
          sfx.collect();
          addFx({ id: e.id, kind: 'collect', cards: before, to: posOf(e.seat), label: `+${e.collectedCount}` });
          pileBefore = [];
          break;
        }
        case 'handEnd': if (e.seat === mySeat) sfx.win(); break;
        default: break;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.seq, view.log.length]);

  function addFx(f: Fx) {
    setFx((all) => [...all, f]);
    setTimeout(() => setFx((all) => all.filter((x) => x.id !== f.id)), 1400);
  }
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), 1500);
    return () => clearTimeout(t);
  }, [banner]);

  // ---------------------------------------------------------------- selection
  const faceUps = me.table.map((t, i) => ({ card: t.faceUp, slot: i })).filter((x) => x.card) as { card: CardT; slot: number }[];
  const hand = useMemo(() => {
    const h = [...(me.hand ?? [])];
    if (sortMode === 'rank') h.sort((a, b) => rankOrder(a.rank) - rankOrder(b.rank) || (a.rank === 'JK' ? 1 : 0) - (b.rank === 'JK' ? 1 : 0));
    if (sortMode === 'points') h.sort((a, b) => cardPoints(b.rank) - cardPoints(a.rank) || rankOrder(a.rank) - rankOrder(b.rank));
    return h;
  }, [me.hand, sortMode]);
  const allMine = [...hand, ...faceUps.map((f) => f.card)];
  const selCards = allMine.filter((c) => selected.includes(c.id));
  const selRank = selCards[0]?.rank;
  const addPhase = view.turnPhase === 'addMatching';

  /**
   * Would playing every card of this rank you have make four in a row on the Pile (a Swoop)?
   * Counts matching cards already on top. Collects don't count: those pick up the Pile first.
   */
  function completesFour(rank: CardT['rank'], count = allMine.filter((x) => x.rank === rank).length): boolean {
    if (isSwoopCard(rank)) return false;
    const top = view.pile[view.pile.length - 1];
    if (addPhase) return rank === view.addRank && view.run + count >= 4;
    if (classifyForView(view, rank) !== 'normal') return false;
    return (top?.rank === rank ? view.run : 0) + count >= 4;
  }

  function toneFor(c: CardT): CardTone {
    if (!myTurn) return undefined;
    if (addPhase) return c.rank === view.addRank ? (completesFour(c.rank) ? 'swoop' : 'valid') : 'dim';
    const k = classifyForView(view, c.rank);
    if (k === 'normal') return completesFour(c.rank) ? 'swoop' : 'valid';
    return k === 'collect' ? 'collect' : 'swoop';
  }

  function tapCard(c: CardT) {
    if (!myTurn || busy) return;
    if (addPhase && c.rank !== view.addRank) { toast(t('Only {0} can be added now.', { 0: rankWord(view.addRank!, 2) })); return; }
    sfx.select();
    setMystery(null);
    setSelected((sel) => {
      // Tapping a selected card leaves just that one out.
      if (sel.includes(c.id)) return sel.filter((x) => x !== c.id);
      const cur = allMine.find((x) => x.id === sel[0]);
      // Already picking this rank (after leaving some out): add just this card back.
      if (cur && cur.rank === c.rank) return [...sel, c.id];
      // Otherwise pick every card of this rank at once.
      return autoSelect(c);
    });
  }

  /**
   * All cards of the tapped card's rank, face-up table cards first (playing them uncovers Mystery Cards).
   * With "max four matching" on, only as many as can legally go down: 4, minus any matching run already
   * on top of the Pile. 10s and Jokers are picked one at a time, since one is enough to Swoop.
   */
  function autoSelect(c: CardT): string[] {
    const k = addPhase ? 'normal' : classifyForView(view, c.rank);
    if (k === 'swoopCard') return [c.id];
    const top = view.pile[view.pile.length - 1];
    const onPile = addPhase || (k === 'normal' && top?.rank === c.rank) ? view.run : 0;
    const cap = view.settings.maxFourMatching ? Math.max(1, 4 - onPile) : Infinity;
    const faceUpIds = new Set(faceUps.map((f) => f.card.id));
    const same = allMine
      .filter((x) => x.rank === c.rank && x.id !== c.id)
      .sort((a, b) => Number(faceUpIds.has(b.id)) - Number(faceUpIds.has(a.id)));
    // Table cards come first even if a hand card was tapped; then the tapped card, then the rest of the hand.
    const ordered = faceUpIds.has(c.id) ? [c, ...same] : [...same.filter((x) => faceUpIds.has(x.id)), c, ...same.filter((x) => !faceUpIds.has(x.id))];
    return ordered.slice(0, cap).map((x) => x.id);
  }

  function tapMystery(slot: number) {
    if (!myTurn || busy || addPhase) return;
    if (!me.table[slot].mysteryAvailable) {
      toast(me.table[slot].faceUp ? t('Play the face-up card first to uncover this Mystery Card.') : t('This Mystery Card was uncovered this turn - play it next turn.'));
      return;
    }
    sfx.select();
    setSelected([]);
    setMystery((m) => (m === slot ? null : slot));
  }

  async function send(a: Parameters<GameController['act']>[0]) {
    const before = view;
    setBusy(true);
    const r = await ctl.act(a);
    setBusy(false);
    if (!r.ok) { sfx.error(); toast(r.error ?? t('That move is not allowed.')); }
    else if (!surprise && quietGame !== before.gameId) {
      const s = surprisingMove(before, a, ctl.seats[ctl.mySeat]?.name ?? '');
      if (s) { setWhy(''); setSurprise(s); }
    }
    return r;
  }

  function closeSurprise(save: boolean) {
    const s = surprise;
    setSurprise(null);
    if (save && s && why.trim()) {
      void sendNote(s, why.trim(), { source: ctl.multiplayer ? 'online' : 'solo', player: ctl.multiplayer ? ctl.seats[ctl.mySeat]?.playerId : undefined, name: ctl.seats[ctl.mySeat]?.name ?? '' })
        .then((ok) => toast(ok ? t('Thanks - saved for the AI analysis.') : t("Couldn't save that - check your connection.")));
    }
  }

  const kind = selRank ? classifyForView(view, selRank) : null;
  const top = view.pile[view.pile.length - 1];
  // The current selection itself makes four in a row.
  const selSwoops = !!selRank && completesFour(selRank, selCards.length);
  const maxFourBlocked = !!selRank && view.settings.maxFourMatching && kind !== 'swoopCard' &&
    ((kind === 'normal' && top?.rank === selRank ? view.run : 0) + selCards.length > 4 || (addPhase && view.run + selCards.length > 4));

  function playSelected() {
    if (!selCards.length) return;
    if (maxFourBlocked) { toast(t('No more than four matching cards together (house rule).')); return; }
    if (addPhase) { void send({ type: 'add', cardIds: selected }); return; }
    if (kind === 'collect') { setConfirm({ ids: selected }); return; }
    void send({ type: 'play', cardIds: selected });
  }

  const pilePts = view.pile.reduce((s, c) => s + cardPoints(c.rank), 0);

  // ---------------------------------------------------------------- turn timer
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!ctl.turnDeadline) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [ctl.turnDeadline]);
  const secsLeft = ctl.turnDeadline ? Math.max(0, Math.ceil((ctl.turnDeadline - now) / 1000)) : null;

  // ---------------------------------------------------------------- render helpers
  function renderOpponent(pos: Pos) {
    const seat = seatAt(pos);
    const p = view.players[seat];
    const meta = seats[seat];
    const active = view.phase === 'playing' && view.current === seat;
    return (
      <div className={`opp opp-${pos} ${active ? 'active' : ''}`}>
        <div className="opp-head">
          <span className="avatar">{meta?.avatar || '🤖'}</span>
          <div className="opp-info">
            <div className="opp-name">
              {meta?.name}
              {view.dealer === seat && <span key={`d${view.handNumber}`} className="dealer-chip" title={t('Dealer')}>{t('D')}</span>}
            </div>
            <div className="opp-sub">
              <span key={view.scores[seat]} className="score-pop">{t('{n} pts', { n: view.scores[seat] })}</span>
              {ctl.multiplayer && meta?.kind === 'human' && (
                <span className={`conn ${meta.connected ? 'on' : 'off'}`} title={meta.connected ? t('Connected') : t('Disconnected')} />
              )}
              {meta?.aiControlled && <span className="tag">{t('AI covering')}</span>}
              {meta?.kind === 'ai' && <span className="tag">{t('AI')}</span>}
            </div>
          </div>
          {active && secsLeft != null && <span className="timer">{secsLeft}</span>}
        </div>
        <div className="opp-cards">
          <span className="hand-count" title={t('Cards in hand')}><span className="mini-back" />{p.handCount}</span>
          <div className="opp-table">
            {p.table.map((t, i) => (
              <div className="slot-mini" key={i}>
                {t.hasMystery && <Card back size="xs" className="under" />}
                {t.faceUp && <Card card={t.faceUp} size="xs" className="over" />}
                {!t.hasMystery && !t.faceUp && <span className="slot-empty" />}
              </div>
            ))}
          </div>
        </div>
        {isHost && ctl.multiplayer && meta?.kind === 'human' && !meta.connected && !meta.aiControlled && onReplaceWithAI && (
          <button className="btn tiny" onClick={() => onReplaceWithAI(seat)}>{t('Replace with AI')}</button>
        )}
      </div>
    );
  }

  // Fit the hand to the available width; past a point, fall back to horizontal scrolling.
  const handRef = useRef<HTMLDivElement>(null);
  const [handWidth, setHandWidth] = useState(360);
  useEffect(() => {
    const el = handRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHandWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // offsetWidth, not getBoundingClientRect: the deal-in animation scales cards down, which made them look narrower.
  const cardW = (handRef.current?.querySelector('.card') as HTMLElement | null)?.offsetWidth || 60;
  const pad = 22; // scroll area padding (6+6) + hand padding (4+4) + a little slack for the selected-card outline
  const fit = hand.length > 1 ? 1 - (handWidth - pad - cardW) / ((hand.length - 1) * cardW) : 0;
  const overlap = Math.min(0.55, Math.max(0.04, fit)); // keep >= 45% of each card tappable; beyond that, scroll
  const meActive = view.phase === 'playing' && view.current === mySeat;

  // Arrows at the edges of the hand when some cards are scrolled out of view.
  const [more, setMore] = useState({ left: false, right: false });
  const updateMore = () => {
    const el = handRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  useEffect(() => {
    updateMore();
    const t = setTimeout(updateMore, 400); // again after the deal animation settles
    return () => clearTimeout(t);
  });
  const scrollHand = (dir: 1 | -1) => {
    const el = handRef.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.7, behavior: 'smooth' });
  };

  return (
    <div className="table-screen">
      {topBar}
      <div className="felt">
        {renderOpponent('top')}
        {renderOpponent('left')}
        {renderOpponent('right')}

        <div className="center">
          <div className="pile-meta">
            <span>{t('Pile')} <b>{view.pile.length}</b></span>
            {view.run > 1 && <span className={`run run-${view.run}`}>{view.run}× {rankWord(top!.rank)}</span>}
            {view.pile.length > 0 && <span className="muted">{t('{n} pts', { n: pilePts })}</span>}
          </div>
          <div className={`pile ${view.pile.length === 0 ? 'empty' : ''}`} aria-label={tn(view.pile.length, 'Pile with {n} card', 'Pile with {n} cards')}>
            {view.pile.length === 0 && <span className="pile-empty-label">{t('Empty pile')}<br /><small>{t('any card')}</small></span>}
            {view.pile.slice(-6).map((c, i, arr) => (
              <Card key={c.id} card={c} size="lg" className={`pile-card ${c.id === revealed ? 'reveal-flip' : 'card-in'}`}
                style={{ ['--i' as string]: i - arr.length + 1, zIndex: i } as React.CSSProperties} />
            ))}
            {fx.map((f) => (
              <div key={f.id} className={`fx fx-${f.kind} ${f.to ? `to-${f.to}` : ''}`}>
                {f.cards.slice(-8).map((c, i) => (
                  <Card key={c.id} card={c} size="lg" className="fx-card" style={{ ['--i' as string]: i } as React.CSSProperties} />
                ))}
                {f.label && <span className="fx-label">{f.label}</span>}
              </div>
            ))}
          </div>
          <div className="pile-foot muted">{t('Removed {r} · Undealt {u}', { r: view.removedCount, u: view.undealtCount })}</div>
        </div>

        {banner && (
          <div key={banner.id} className="swoop-banner" role="status">
            <div className="swoop-word">{banner.text}</div>
            {banner.sub && <div className="swoop-sub">{banner.sub}</div>}
          </div>
        )}
      </div>

      <div className={`me ${meActive ? 'active' : ''}`}>
        <div className="me-head">
          <span className="avatar">{seats[mySeat]?.avatar}</span>
          <b>{seats[mySeat]?.name}</b>
          {view.dealer === mySeat && <span className="dealer-chip">{t('D')}</span>}
          <span key={view.scores[mySeat]} className="score-pop">{t('{n} pts', { n: view.scores[mySeat] })}</span>
          <span className="muted">{tn(me.totalCards, '{n} card', '{n} cards')}</span>
          <span className="status">
            {seats[mySeat]?.aiControlled ? t('The AI is covering your seat - you regain control at the end of this turn')
              : myTurn ? (addPhase ? t('Add more {0} or end your turn', { 0: rankWord(view.addRank!, 2) }) : t('Your turn'))
              : view.phase === 'playing' ? t("{name}'s turn", { name: seats[view.current]?.name ?? '' }) : ''}
            {meActive && secsLeft != null && <span className={`timer ${secsLeft <= 10 ? 'urgent' : ''}`}>{secsLeft}s</span>}
          </span>
        </div>

        <div className="my-table">
          {me.table.map((t, i) => (
            <div className="slot" key={i}>
              {t.hasMystery && (
                <Card back size="md" className="under" available={myTurn && !addPhase && t.mysteryAvailable}
                  selected={mystery === i} onClick={!t.faceUp ? () => tapMystery(i) : undefined} />
              )}
              {t.faceUp && (
                <Card card={t.faceUp} size="md" className="over" selected={selected.includes(t.faceUp.id)} tone={toneFor(t.faceUp)}
                  onClick={() => tapCard(t.faceUp!)} />
              )}
              {!t.hasMystery && !t.faceUp && <span className="slot-empty big" />}
            </div>
          ))}
        </div>

        <div className={`hand-wrap ${more.left ? 'more-left' : ''} ${more.right ? 'more-right' : ''}`}>
          <div className="hand-scroll" ref={handRef} onScroll={updateMore} style={{ ['--overlap' as string]: overlap } as React.CSSProperties}>
            <div className="hand" key={dealKey}>
              {hand.map((c, i) => (
                <Card key={c.id} card={c} size="lg" className="deal-in" style={{ ['--d' as string]: i } as React.CSSProperties}
                  selected={selected.includes(c.id)} tone={toneFor(c)} onClick={() => tapCard(c)} />
              ))}
              {!hand.length && <span className="muted empty-hand">{t('No cards in hand')}</span>}
            </div>
          </div>
          {more.left && <button type="button" className="hand-more left" aria-label={t('Scroll your hand left')} onClick={() => scrollHand(-1)}>‹</button>}
          {more.right && <button type="button" className="hand-more right" aria-label={t('Scroll your hand right')} onClick={() => scrollHand(1)}>›</button>}
        </div>

        <div className="controls">
          {myTurn && !addPhase && mystery != null && (
            <button className="btn primary" disabled={busy} onClick={() => send({ type: 'mystery', slot: mystery })}>{t('Reveal Mystery Card')}</button>
          )}
          {myTurn && selCards.length > 0 && (
            <button className={`btn ${kind === 'collect' && !addPhase ? 'warn' : kind === 'swoopCard' || selSwoops ? 'gold' : 'primary'}`} disabled={busy || maxFourBlocked} onClick={playSelected}>
              {addPhase ? (selSwoops ? t('SWOOP! Add {n}', { n: selCards.length }) : t('Add {n}', { n: selCards.length })) : kind === 'collect' ? t('Collect Pile & Play') : kind === 'swoopCard' || selSwoops ? `SWOOP! (${selCards.length})` : t('Play {n}', { n: selCards.length })}
            </button>
          )}
          {myTurn && addPhase && <button className="btn" disabled={busy} onClick={() => send({ type: 'pass' })}>{t('End Turn')}</button>}
          {(selCards.length > 0 || mystery != null) && <button className="btn ghost" onClick={() => { setSelected([]); setMystery(null); }}>{t('Deselect')}</button>}
          <button className="btn ghost" onClick={() => onSortMode(sortMode === 'rank' ? 'points' : sortMode === 'points' ? 'none' : 'rank')}>
            {t('Sort')}: {sortMode === 'rank' ? t('Rank') : sortMode === 'points' ? t('Points') : t('Dealt')}
          </button>
          <button className="btn ghost" onClick={() => setShowLog((s) => !s)}>{t('Log')}</button>
        </div>
        {myTurn && !selCards.length && mystery == null && !addPhase && (
          <div className="hint">{t('Tap a card to pick all of that rank (tap one again to leave it out).')} <span className="cb-off"><span className="lg-valid">{t('Green')}</span> = {t('play')} · <span className="lg-collect">{t('Coral')}</span> = {t('collect pile')} · <span className="lg-swoop">{t('Gold')}</span> = Swoop</span><span className="cb-on"><span className="lg-valid">{t('Solid ring')}</span> = {t('play')} · <span className="lg-collect">{t('Dashed')}</span> = {t('collect pile')} · <span className="lg-swoop">★ {t('badge')}</span> = Swoop</span></div>
        )}
      </div>

      {showLog && (
        <div className="log-drawer" onClick={() => setShowLog(false)}>
          <div className="log-panel" onClick={(e) => e.stopPropagation()}>
            <div className="row-between"><h3>{t('Activity')}</h3><button className="btn tiny" onClick={() => setShowLog(false)}>{t('Close')}</button></div>
            <ol className="log-list">
              {[...view.log].reverse().map((e) => (
                <li key={e.id} className={`log-${e.type}`}>
                  {e.type === 'deal' ? `— ${t('New hand dealt by {name}', { name: seats[e.seat]?.name ?? '' })} —`
                    : e.type === 'handEnd' ? `🏆 ${t('{name} won the hand', { name: seats[e.seat]?.name ?? '' })}`
                    : e.type === 'gameEnd' ? `🏁 ${t('Game over')}`
                    : eventLine(e, seats[e.seat]?.name ?? '')}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {confirm && (
        <div className="modal-back">
          <div className="modal small">
            <h3>{t('Collect the pile?')}</h3>
            <p><Rich inline text={tn(view.pile.length, 'Your {mine} is higher than the {top} on top. You will pick up **{n}** card ({pts} pts) and your card starts the new pile.', 'Your {mine} is higher than the {top} on top. You will pick up **{n}** cards ({pts} pts) and your card starts the new pile.', { mine: rankWord(selRank!), top: top ? rankWord(top.rank) : '', pts: pilePts })} /></p>
            <div className="row-end">
              <button className="btn ghost" onClick={() => setConfirm(null)}>{t('Cancel')}</button>
              <button className="btn warn" onClick={() => { const ids = confirm.ids; setConfirm(null); void send({ type: 'play', cardIds: ids, collect: true }); }}>{t('Collect & Play')}</button>
            </div>
          </div>
        </div>
      )}
      {surprise && (
        <div className="modal-back">
          <div className="modal small surprise" role="dialog" aria-label={t('Surprising move')}>
            <h3>🤔 {t('Surprising move')}</h3>
            <p>{t('This was a surprising move, care to explain your logic behind it?')}</p>
            <p className="muted tiny-text">You chose to <b>{prettyMove(surprise.human)}</b>. Super Hard would {prettyMove(surprise.ai)}.</p>
            <textarea className="why-box" value={why} maxLength={1000} rows={4} autoFocus placeholder={t('What were you thinking?')} onChange={(e) => setWhy(e.target.value)} />
            <div className="row-end">
              <button className="btn ghost" onClick={() => closeSurprise(false)}>{t('Skip')}</button>
              <button className="btn primary" disabled={!why.trim()} onClick={() => closeSurprise(true)}>{t('Send')}</button>
            </div>
            <button className="link-btn quiet-link" onClick={() => { setQuietGame(view.gameId); closeSurprise(false); }}>{t("Don't ask again this game")}</button>
          </div>
        </div>
      )}
      {side}
      {overlay}
    </div>
  );
}

export function isSpecial(c: CardT) { return isSwoopCard(c.rank); }
