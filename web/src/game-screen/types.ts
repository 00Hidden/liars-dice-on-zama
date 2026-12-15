import type { ComponentType } from "react";

export type Face = 1 | 2 | 3 | 4 | 5 | 6;
export type BidFace = 2 | 3 | 4 | 5 | 6;
export type Phase = "waiting" | "rolling" | "locked" | "bidding" | "revealing" | "roundResult" | "finished";
export type Side = "me" | "opponent";
export type Bid = { quantity: number; face: BidFace };

export type GameScreenProps = {
  phase: Phase;
  /** 1-based round number; a change starts a new throw. */
  round: number;
  /** 0..5, dice still in play. */
  myDiceCount: number;
  /** 0..5. The opponent's dice are only ever a count. */
  opponentDiceCount: number;
  lossLimit: 3 | 5;
  /** Decrypted values, null until the player looks. */
  myDice: Face[] | null;
  currentBid: Bid | null;
  lastBidder: Side | null;
  turn: Side | "none";
  pending: boolean;
  canFinishReveal: boolean;
  /** Unix seconds of the move deadline. */
  deadline: number | null;
  roundResult: { count: number; bid: Bid; bidWasTrue: boolean; loser: Side } | null;
  matchResult: { winner: Side } | null;
  onLook(): void;
  onBid(quantity: number, face: BidFace): void;
  onChallenge(): void;
  onFinishReveal(): void;
};

export type GameScreen = ComponentType<GameScreenProps>;
