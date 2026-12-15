// Pure decisions of the bot (spec 006 research R4, data-model.md). No I/O here: the loop reads the
// chain, calls nextAction, and performs the action. The core never sees the player's dice: no
// field of TableView carries them, and ownDice is only ever the bot's own decrypted dice.
import type { Address, Hex } from "viem";
import type { Bid, BidFace, Face } from "@/game-screen/types";
import type { BotInput, HistoryEntry } from "@/bot/types";

export const Status = {
  None: 0,
  Waiting: 1,
  Funding: 2,
  Active: 3,
  Revealing: 4,
  Finished: 5,
  Cancelled: 6,
} as const;

export const STARTING_DICE = 5;
/** Seconds the bot leaves the player's client to finish a step anyone may take. In bot games the
 *  web app no longer does these steps (owner decision 2026-12-15), so the bot acts at once. */
export const HELPER_DELAY = 0;
/** Seconds past the player's deadline before the bot claims (block time vs local clock). */
export const CLAIM_MARGIN = 15;
/** Invitations older than this are ignored: the player has probably left (review finding 2). */
export const INVITE_MAX_AGE = 300;

/** Mirrors `LiarsDice.TableView`. */
export type TableView = {
  players: readonly [Address, Address];
  status: number;
  statusSince: bigint;
  stakePreset: number;
  lossLimit: number;
  diceLeft: readonly [number, number];
  round: number;
  starter: number;
  turn: number;
  bidQty: number;
  bidFace: number;
  bidder: number;
  deadline: bigint;
  challenger: number;
  countHandle: Hex;
  winner: Address;
  settled: boolean;
  stakeOkHandles: readonly [Hex, Hex];
  invitee: Address;
  bidSeq: number;
};

export type TrackedTable = {
  id: bigint;
  creator: Address;
  /** Round whose dice are in ownDice. */
  diceRound: number;
  /** The bot's own dice for diceRound (memory only, never logged). */
  ownDice: Face[] | null;
  /** Bids of historyRound, oldest first. */
  history: HistoryEntry[];
  historyRound: number;
  /** Position the current think delay belongs to (`round:bidQty:bidFace`). */
  thinkKey: string | null;
  thinkUntil: number | null;
};

export type Action =
  | { kind: "join" }
  | { kind: "confirmStakes" }
  | { kind: "decryptOwnDice" }
  | { kind: "think" }
  | { kind: "move" }
  | { kind: "resolve" }
  | { kind: "refute" }
  | { kind: "post" }
  | { kind: "claimTimeout" }
  | { kind: "drop" };

export type Ctx = {
  bot: Address;
  /** Unix seconds. */
  now: number;
  /** Lower-case creators the bot already plays (FR-002). */
  busyCreators: ReadonlySet<string>;
  /** The bot holds enough stake tokens and the game is its operator. */
  canStake: boolean;
  /** Who moves next counting bids signed off-chain too; the chain's `turn` when absent. */
  turn?: number;
  /** The bot's own off-chain bid has waited long enough to be posted on-chain. */
  postDue?: boolean;
  /** The bot holds proof that the challenge on its bid is stale. */
  canRefute?: boolean;
};

/** Mirrors `LiarsDice.REFUTE_WINDOW`, plus a margin for block time against the local clock. */
export const REFUTE_WINDOW = 60 + 10;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function botIndex(t: TableView, bot: Address): 0 | 1 | null {
  if (same(t.players[0], bot)) return 0;
  if (same(t.players[1], bot)) return 1;
  return null;
}

export function positionKey(t: TableView): string {
  return `${t.round}:${t.bidQty}:${t.bidFace}`;
}

export function nextAction(t: TableView, tr: TrackedTable | null, ctx: Ctx): Action | null {
  if (t.status === Status.Finished || t.status === Status.Cancelled) return { kind: "drop" };

  if (t.status === Status.Waiting) {
    if (!same(t.invitee, ctx.bot) || same(t.players[0], ctx.bot)) return null;
    if (ctx.now - Number(t.statusSince) > INVITE_MAX_AGE) return { kind: "drop" };
    if (ctx.busyCreators.has(t.players[0].toLowerCase())) return null;
    if (!ctx.canStake) return null;
    return { kind: "join" };
  }

  const me = botIndex(t, ctx.bot);
  if (me === null || tr === null) return null;
  const since = Number(t.statusSince);

  if (t.status === Status.Funding) return ctx.now - since >= HELPER_DELAY ? { kind: "confirmStakes" } : null;
  if (t.status === Status.Revealing) {
    // The challenged bidder resolves at once, or refutes a stale challenge. Anyone else must wait
    // out the refute window; the bidder's own client normally resolves long before that.
    if (t.bidder === me) return ctx.canRefute ? { kind: "refute" } : { kind: "resolve" };
    return ctx.now - since >= REFUTE_WINDOW ? { kind: "resolve" } : null;
  }
  if (t.status !== Status.Active) return null;

  // Decrypt its own dice as soon as the round starts, also while the player moves, so the bot can
  // answer the moment its turn comes (owner decision 2026-12-15).
  if (tr.ownDice === null || tr.diceRound !== t.round) return { kind: "decryptOwnDice" };
  const turn = ctx.turn ?? t.turn;
  if (turn !== me) {
    // The clock the contract knows runs for `t.turn`. A bid of the bot's that the player has not
    // answered is posted first, so that clock is the player's.
    if (t.turn !== me && ctx.now > Number(t.deadline) + CLAIM_MARGIN) return { kind: "claimTimeout" };
    return ctx.postDue ? { kind: "post" } : null;
  }
  // No artificial "thinking" pause (owner decision 2026-12-15): the next block is wait enough.
  return { kind: "move" };
}

/** Adds the table's current bid to the round history if it is new; resets on a new round. */
export function syncHistory(tr: TrackedTable, t: TableView, me: 0 | 1): TrackedTable {
  let history = tr.historyRound === t.round ? tr.history : [];
  if (t.bidQty > 0) {
    const last = history.at(-1)?.bid;
    if (!last || last.quantity !== t.bidQty || last.face !== t.bidFace) {
      const bid: Bid = { quantity: t.bidQty, face: t.bidFace as BidFace };
      history = [...history, { by: t.bidder === me ? "bot" : "opponent", bid }];
    }
  }
  return { ...tr, history, historyRound: t.round };
}

export function botInput(t: TableView, tr: TrackedTable, me: 0 | 1): BotInput {
  const opp = (1 - me) as 0 | 1;
  return {
    ownDice: tr.ownDice ?? [],
    opponentDiceCount: t.diceLeft[opp],
    lossLimit: t.lossLimit === 5 ? 5 : 3,
    myLostCount: STARTING_DICE - t.diceLeft[me],
    opponentLostCount: STARTING_DICE - t.diceLeft[opp],
    history: tr.history,
  };
}
