import { isSwoopCard } from './engine.js';
import type { GameEvent, PlayerView, Rank } from './types.js';

/**
 * Public knowledge of who holds which cards: when a player collects the Pile, everyone sees which cards
 * went into their hand; cards they later play from their hand come off the list. Rebuilt from the game
 * log (everything in it is shown to all players), so it needs no state of its own.
 */
export class CardMemory {
  known: Map<Rank, number>[] = [new Map(), new Map(), new Map(), new Map()];

  /** Replay this hand's events. If the log was trimmed, what came before is simply unknown. */
  static fromLog(log: GameEvent[], view: PlayerView): CardMemory {
    const m = new CardMemory();
    let pile: Rank[] = [];
    let start = 0;
    for (let i = log.length - 1; i >= 0; i--) if (log[i].type === 'deal') { start = i; break; }
    for (let i = start; i < log.length; i++) {
      const e = log[i];
      const prev = log[i - 1];
      const k = m.known[e.seat];
      if (e.type === 'deal') { m.known = [new Map(), new Map(), new Map(), new Map()]; pile = []; continue; }
      if (!k) continue;
      const ranks = (e.cards ?? []).map((c) => c.rank);
      const fromHand = ranks.length - (e.fromTable ?? 0);
      const unhand = () => {
        if (fromHand <= 0 || !ranks.length) return;
        const n = k.get(ranks[0]) ?? 0;
        if (n) k.set(ranks[0], Math.max(0, n - fromHand));
      };
      switch (e.type) {
        case 'play': unhand(); if (!isSwoopCard(ranks[0])) pile.push(...ranks); break;
        case 'add': unhand(); pile.push(...ranks); break;
        case 'reveal': {
          const next = log[i + 1];
          const collected = next && next.type === 'collect' && next.seat === e.seat;
          if (!collected && !isSwoopCard(ranks[0])) pile.push(...ranks);
          break;
        }
        case 'swoop': pile = []; break;
        case 'collect': {
          for (const r of pile) k.set(r, (k.get(r) ?? 0) + 1);
          if (!(prev?.type === 'reveal' && prev.seat === e.seat)) unhand(); // not a Mystery Card
          pile = [...ranks];
          break;
        }
      }
    }
    // Never believe a player holds more than their hand size (only possible if the log was trimmed).
    view.players.forEach((p, i) => { if (m.knownCount(i) > p.handCount) m.known[i] = new Map(); });
    return m;
  }

  /** How many cards of this seat's hand we know. */
  knownCount(seat: number): number { return [...this.known[seat].values()].reduce((a, b) => a + b, 0); }
}
