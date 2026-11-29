// Interactive tutorial: short lessons played on the real table with prepared deals.
// Every move goes through the real rules engine, so what the tutorial teaches is exactly what the game does.
// Each lesson has one or more steps; a step has a task, a check on the result, and a "show me" move.
import { createGame } from '../../shared/engine';
import type { Action, Card, GameState, Rank, TableSlot } from '../../shared/types';

export type Verdict = { ok: true } | { ok: false; why: string };

export interface TutorialStep {
  /** What to do now (shown highlighted). Omitted for steps that are just reading. */
  task?: string;
  /** Decide whether the move the player made is the one this step teaches. */
  check?: (before: GameState, after: GameState, action: Action) => Verdict;
  /** The move "Show me" makes. */
  solve?: (s: GameState) => Action;
  /** Shown once the step is done. */
  done: string;
}

export interface Lesson {
  id: string;
  title: string;
  /** Explanation shown when the lesson opens. Supports **bold**. */
  intro: string;
  steps: TutorialStep[];
  build: () => GameState;
}

// ---------------------------------------------------------------- building prepared deals
const SUITS = ['S', 'H', 'D', 'C'] as const;
let nextId = 0;
const card = (rank: Rank): Card => ({ id: `t${++nextId}`, rank, suit: rank === 'JK' ? 'X' : SUITS[nextId % 4] });
const cards = (ranks: Rank[]) => ranks.map(card);
/** A table of four slots: [face-up rank or null, mystery rank or null]. */
const table = (slots: [Rank | null, Rank | null][]): TableSlot[] => slots.map(([f, m]) => ({ faceUp: f ? card(f) : null, mystery: m ? card(m) : null }));
const fullTable = (faceUps: Rank[], mysteries: Rank[] = ['6', '9', '3', 'Q']) => table(faceUps.map((f, i) => [f, mysteries[i]]));

interface Deal {
  hand: Rank[];
  table: TableSlot[];
  pile?: Rank[];
  /** Opponents (Ava, Milo, Zara). Defaults to ordinary-looking hands. */
  others?: { hand: Card[]; table: TableSlot[] }[];
}

function deal(d: Deal): GameState {
  const s = createGame({}, () => 0, 3); // you sit left of the dealer (Zara), so you play first
  s.players = [
    { hand: cards(d.hand), table: d.table },
    ...(d.others ?? [
      { hand: cards(['4', '8', 'J', '2', '7', 'K']), table: fullTable(['5', 'Q', '9', 'A']) },
      { hand: cards(['3', '6', 'Q', '9', '5']), table: fullTable(['K', '2', '8', '7']) },
      { hand: cards(['A', '7', 'J', '4', 'K', '6', '8']), table: fullTable(['3', 'J', '6', '4']) }
    ])
  ];
  s.pile = cards(d.pile ?? []);
  s.removed = [];
  s.undealt = [];
  s.current = 0;
  s.dealer = 3;
  s.turnPhase = 'start';
  s.addRank = null;
  s.uncoveredThisTurn = [];
  s.log = [];
  s.lastEvents = [];
  s.handNumber = 1;
  return s;
}

// ---------------------------------------------------------------- helpers for checks and solutions
const me = (s: GameState) => s.players[0];
const myCards = (s: GameState) => [...me(s).hand, ...me(s).table.flatMap((t) => (t.faceUp ? [t.faceUp] : []))];
const idsOf = (s: GameState, rank: Rank, n = 1) => myCards(s).filter((c) => c.rank === rank).slice(0, n).map((c) => c.id);
const happened = (s: GameState, type: string) => s.lastEvents.find((e) => e.type === type);
const pass: Verdict = { ok: true };
const no = (why: string): Verdict => ({ ok: false, why });

// ---------------------------------------------------------------- the lessons
export const LESSONS: Lesson[] = [
  {
    id: 'welcome',
    title: 'Welcome to Swoop',
    intro:
      '**The goal:** be the first to get rid of all your cards. When someone runs out, everyone else gets **points** for the cards they\'re still holding, so points are bad. Over several hands, the **lowest total wins**. (Lesson 9 shows how cards are scored.)\n\n' +
      'At the bottom is **your hand**. Just above it are your **4 table cards**: each face-up card sits on a face-down **Mystery Card**. ' +
      'Your three opponents are around the table, and the **Pile** is in the middle.\n\n' +
      'Players take turns placing cards on the Pile. Play goes to the left.',
    steps: [{ done: '' }],
    build: () => deal({ hand: ['A', '3', '4', '6', '7', '8', '9', 'J', 'Q', 'K', '10'], table: fullTable(['2', '5', '9', 'K']) })
  },
  {
    id: 'lower',
    title: 'Play equal or lower',
    intro:
      'On your turn, play a card that is **equal to or lower** than the top card of the Pile. Aces are low, Kings are high. Suits don\'t matter.\n\n' +
      'Cards you can play safely glow **green**.',
    steps: [{
      task: 'The top card is a 9. Tap a card that\'s 9 or lower, then tap **Play**.',
      check: (_b, a, act) => (happened(a, 'collect') ? no('That card was higher than the 9, so you picked up the Pile. Try a green card - 9 or lower.') : act.type === 'play' ? pass : no('Tap a green card, then Play.')),
      solve: (s) => ({ type: 'play', cardIds: idsOf(s, '6') }),
      done: 'Nice. Your turn is over and play passes to Ava.'
    }],
    build: () => deal({ hand: ['4', '6', '9', 'J', 'Q', 'K'], table: fullTable(['3', '8', 'Q', '5']), pile: ['K', '9'] })
  },
  {
    id: 'sets',
    title: 'Play a set',
    intro: 'You can play **several cards of the same rank** at once, from your hand and your face-up table cards together. Getting rid of more cards per turn is how you win.\n\n' +
      'Tapping a card picks **all** your cards of that rank. Tap one again to leave it out.',
    steps: [{
      task: 'Tap a **5**. Both your 5s are picked (one is on your table). Then tap **Play 2**.',
      check: (b, a, act) => (act.type === 'play' && act.cardIds.length >= 2 && !happened(a, 'collect') ? pass : no(b.pile.length && happened(a, 'collect') ? 'That one was higher than the 8. Pick both 5s.' : 'That works, but this lesson is about sets - select both 5s before tapping Play.')),
      solve: (s) => ({ type: 'play', cardIds: idsOf(s, '5', 2) }),
      done: 'Two cards gone in one turn!'
    }],
    build: () => deal({ hand: ['A', '5', '6', 'J', 'K'], table: fullTable(['5', 'Q', '9', 'K']), pile: ['Q', '8'] })
  },
  {
    id: 'collect',
    title: 'Too high? Collect the Pile',
    intro:
      'If you play a card **higher** than the top card, you **collect the Pile**: every card in it goes into your hand, and your card starts a new Pile. ' +
      'Those cards count against you if you\'re still holding them when someone goes out. Cards that would collect glow **coral** (a dashed outline in colour-blind mode).',
    steps: [
      {
        task: 'Everything you have is higher than the 4, so you have to collect. Tap your **Jack**, then **Collect Pile & Play**, and confirm.',
        check: (_b, a) => (happened(a, 'collect') ? pass : no('Choose any card and confirm collecting the Pile.')),
        solve: (s) => ({ type: 'play', cardIds: idsOf(s, 'J'), collect: true }),
        done: 'You picked up the Pile, and your card started a new one.'
      },
      {
        task: 'After collecting, you may **add matching cards**, including ones you just picked up. The Pile had one in it: tap it and **Add**, or tap **End Turn**.',
        check: (_b, _a, act) => (act.type === 'add' || act.type === 'pass' ? pass : no('Add a matching card or tap End Turn.')),
        solve: (s) => (s.addRank ? { type: 'add', cardIds: idsOf(s, s.addRank) } : { type: 'pass' }),
        done: 'Collecting isn\'t the end of the world, but big Piles add up. Play low when you can.'
      }
    ],
    build: () => deal({ hand: ['J', 'Q', 'K'], table: fullTable(['9', 'K', 'Q', '7']), pile: ['K', 'Q', 'J', '4'] })
  },
  {
    id: 'four',
    title: 'Four in a row: SWOOP!',
    intro:
      'When **four cards of the same rank** end up in a row on top of the Pile, even across several players\' turns, the whole Pile is **swept out of the game**. That\'s a **SWOOP**.\n\n' +
      'Ava, Milo and Zara each played a 7. Look at the Pile.',
    steps: [
      {
        task: 'Play your **7** to make four 7s in a row. It glows **gold**: cards that would complete four in a row always do.',
        check: (_b, a) => (happened(a, 'swoop') ? pass : no('Play the 7 to complete four of a kind.')),
        solve: (s) => ({ type: 'play', cardIds: idsOf(s, '7') }),
        done: 'SWOOP! Those cards are gone for good, and nobody has to pick them up.'
      },
      {
        task: 'Whoever Swoops **goes again**. The Pile is empty, so you can play **anything**. Play a card.',
        check: (_b, _a, act) => (act.type === 'play' ? pass : no('Play any card.')),
        solve: (s) => ({ type: 'play', cardIds: idsOf(s, 'Q') }),
        done: 'Tip: watch for three of a kind on the Pile. Adding the fourth is a free Swoop.'
      }
    ],
    build: () => deal({ hand: ['7', '3', 'J', 'Q'], table: fullTable(['8', 'K', '2', 'J']), pile: ['K', '9', '7', '7', '7'] })
  },
  {
    id: 'special',
    title: '10s and Jokers',
    intro:
      'A **10** or a **Joker** Swoops the Pile **no matter what\'s on it**. They glow **gold**.\n\n' +
      'The catch: they can only be played at the **start of your turn**, and if you\'re still holding one when the hand ends, it costs **50 points**.',
    steps: [
      {
        task: 'This Pile is big. Play your **10** or your **Joker** to Swoop it.',
        check: (_b, a) => (happened(a, 'swoop') ? pass : no('Play the 10 or the Joker.')),
        solve: (s) => ({ type: 'play', cardIds: idsOf(s, '10') }),
        done: 'SWOOP! Six cards gone.'
      },
      {
        task: 'You go again. Play anything.',
        check: (_b, _a, act) => (act.type === 'play' ? pass : no('Play any card.')),
        solve: (s) => ({ type: 'play', cardIds: idsOf(s, 'K') }),
        done: 'Save 10s and Jokers for big Piles, but don\'t get stuck holding them.'
      }
    ],
    build: () => deal({ hand: ['10', 'JK', '4', 'K'], table: fullTable(['8', 'Q', '5', '2']), pile: ['Q', 'Q', '9', '8', '5', '2'] })
  },
  {
    id: 'table',
    title: 'Your table cards',
    intro: 'Your face-up table cards can be played just like cards in your hand. Playing one **uncovers the Mystery Card** underneath it.',
    steps: [{
      task: 'Your King is too high, but your table has a lower card. Tap your face-up **8**, then **Play**.',
      check: (b, a) => {
        const fromTable = me(b).table.some((t, i) => t.faceUp && !me(a).table[i].faceUp);
        return fromTable && !happened(a, 'collect') ? pass : no('Play the 8 from your table cards (the row above your hand).');
      },
      solve: (s) => ({ type: 'play', cardIds: idsOf(s, '8') }),
      done: 'The face-down card underneath is now a **Mystery Card**. You can\'t play it this turn. It unlocks on your next turn.'
    }],
    build: () => deal({ hand: ['K'], table: fullTable(['8', 'K', 'K', 'Q']), pile: ['K', 'Q'] })
  },
  {
    id: 'mystery',
    title: 'Mystery Cards',
    intro:
      'A Mystery Card is played **blind**: nobody knows what it is, not even you, until it\'s flipped. ' +
      'If it\'s equal or lower, it plays normally. If it\'s higher, you collect the Pile.\n\n' +
      'Mystery Cards can only be played at the **start of your turn**.',
    steps: [{
      task: 'Your hand is too high for the 9. Tap the glowing face-down card, then **Reveal Mystery Card**.',
      check: (_b, a) => (happened(a, 'reveal') ? pass : no('Tap the glowing face-down card on your table, then Reveal Mystery Card.')),
      solve: () => ({ type: 'mystery', slot: 0 }),
      done: 'It was a 4, lower than the 9, so it went on the Pile. Lucky! A higher one would have made you collect.'
    }],
    build: () => deal({ hand: ['K', 'Q'], table: table([[null, '4'], ['J', '7'], ['K', '2'], ['Q', '8']]), pile: ['J', '9'] })
  },
  {
    id: 'scoring',
    title: 'Going out and scoring',
    intro:
      'The hand ends **the moment someone has no cards left**: hand, table and Mystery Cards. They score **0**. ' +
      'Everyone else adds up the cards they still hold:\n\n' +
      '**Ace** 1 · **2-9** face value · **J, Q, K** 10 · **10 and Joker 50**.',
    steps: [{
      task: 'You have one card left. Play your **3** to go out!',
      check: (_b, a) => (a.phase !== 'playing' ? pass : no('Play your last card.')),
      solve: (s) => ({ type: 'play', cardIds: idsOf(s, '3') }),
      done:
        'You went out and scored 0. Look at what the others got stuck with: Ava\'s 10 and Milo\'s Joker cost them 50 each.\n\n' +
        'Scores add up over several hands. When anyone reaches **300** (you can change this), the game ends and the **lowest total wins**.'
    }],
    build: () => deal({
      hand: ['3'], table: table([[null, null], [null, null], [null, null], [null, null]]), pile: ['8', '6'],
      others: [
        { hand: cards(['K', '10', '4']), table: table([[null, '7'], [null, null], [null, null], [null, null]]) },
        { hand: cards(['JK', '2']), table: table([[null, null], [null, null], [null, null], [null, null]]) },
        { hand: cards(['5', '5', 'Q']), table: table([['6', 'A'], [null, null], [null, null], [null, null]]) }
      ]
    })
  }
];

/** Check a move against a step. Steps without a check are reading-only, so any move is turned away. */
export function judge(step: TutorialStep, before: GameState, after: GameState, action: Action): Verdict {
  if (!step.check) return no('Just look around for now. Tap Next when you\'re ready.');
  return step.check(before, after, action);
}
