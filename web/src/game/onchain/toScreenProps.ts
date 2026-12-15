// Contract state → GameScreenProps. Pure.
// The input holds only public table state and the player's own decrypted dice; nothing here can
// carry the opponent's dice.
import type { Address } from "viem";
import type { Bid, BidFace, Face, GameScreenProps, Phase, Side } from "@/game-screen/types";
import { Status, type Resolved, type TableView } from "./types";

export type OnchainSnapshot = {
  view: TableView;
  me: Address;
  /** The player pressed "Throw your dice" this session (the decryption session exists). */
  looked: boolean;
  /** Own dice decrypted for a given round; shown only when that round is the current one. */
  myDice: { round: number; dice: Face[] } | null;
  decrypting: boolean;
  pendingTx: boolean;
  /** The public decryption of the challenge count is ready, so `resolve` can be sent. */
  revealReady: boolean;
  lastResolved: Resolved | null;
  /** The driver keeps the last round's result on screen for a moment after it resolves. */
  showingResult: boolean;
  /** The player's own move, shown at once while its transaction waits for a block (owner
   *  decision 2026-12-15). Public information only: the bid or the challenge the player just sent. */
  optimistic?: { kind: "bid"; bid: Bid } | { kind: "challenge" } | null;
  /** The opponent's challenge is on its way to the chain (told by the relay). */
  theirChallenge?: boolean;
};

type Handlers = Pick<GameScreenProps, "onLook" | "onBid" | "onChallenge" | "onFinishReveal">;

function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function seatOf(view: TableView, me: Address): 0 | 1 {
  return sameAddress(view.players[1], me) ? 1 : 0;
}

export function toScreenProps(s: OnchainSnapshot, handlers: Handlers): GameScreenProps {
  const v = s.view;
  const mine = seatOf(v, s.me);
  const side = (seat: number): Side => (seat === mine ? "me" : "opponent");
  const myDiceCount = v.diceLeft[mine];
  const opponentDiceCount = v.diceLeft[mine === 0 ? 1 : 0];
  const ownDice =
    s.myDice && s.myDice.round === v.round && s.myDice.dice.length === myDiceCount ? s.myDice.dice : null;

  // A sent move applies only to the position it was made in (our turn, Active, same round).
  const opt = s.optimistic && v.status === Status.Active && v.turn === mine ? s.optimistic : null;

  let phase: Phase;
  if (v.status === Status.Finished) phase = "finished";
  else if (opt?.kind === "challenge") phase = "revealing";
  else if (s.theirChallenge && v.status === Status.Active) phase = "revealing";
  else if (v.status === Status.Revealing) phase = "revealing";
  else if (v.status !== Status.Active) phase = "waiting";
  else if (s.showingResult && s.lastResolved) phase = "roundResult";
  else if (!s.looked) phase = "locked";
  else if (ownDice === null) phase = "rolling";
  else phase = "bidding";

  const chainBid: Bid | null = v.bidQty > 0 ? { quantity: v.bidQty, face: v.bidFace as BidFace } : null;
  const currentBid: Bid | null = opt?.kind === "bid" ? opt.bid : chainBid;
  const r = s.lastResolved;

  return {
    phase,
    round: v.round,
    myDiceCount,
    opponentDiceCount,
    lossLimit: v.lossLimit === 5 ? 5 : 3,
    myDice: ownDice,
    currentBid,
    lastBidder: opt?.kind === "bid" ? "me" : currentBid ? side(v.bidder) : null,
    turn: phase === "bidding" ? (opt?.kind === "bid" ? "opponent" : side(v.turn)) : "none",
    pending: s.pendingTx || s.decrypting,
    canFinishReveal: v.status === Status.Revealing && s.revealReady,
    deadline: v.status === Status.Active ? Number(v.deadline) : null,
    roundResult:
      r && (phase === "roundResult" || phase === "finished")
        ? { count: r.count, bid: r.bid, bidWasTrue: r.bidWasTrue, loser: side(r.loser) }
        : null,
    matchResult: phase === "finished" ? { winner: sameAddress(v.winner, s.me) ? "me" : "opponent" } : null,
    ...handlers,
  };
}
