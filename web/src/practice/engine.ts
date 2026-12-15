// Practice match engine (spec 003 FR-011). Runs only in the browser, no chain, no stakes
// (practice mode exception). This module is the only holder of both hands:
// the screen gets playerView(), the bot gets botInput(), and neither carries the other side's dice.
import type { Bid, Face } from "@/game-screen/types";
import { canChallenge, challengeLoser, countMatches, isMatchOver, isRaise, isValidBid } from "@/game/rules";
import type { BotInput } from "@/bot/types";
import { rollDice, type ByteSource } from "./random";

/** 0 = the player, 1 = the bot. */
export type Seat = 0 | 1;

export type RoundResult = { count: number; bid: Bid; bidWasTrue: boolean; loser: Seat };

export type PracticeState = {
  readonly lossLimit: 3;
  readonly hands: readonly [Face[], Face[]];
  readonly diceLeft: readonly [number, number];
  readonly lost: readonly [number, number];
  readonly round: number;
  readonly starter: Seat;
  readonly turn: Seat;
  readonly bid: Bid | null;
  readonly bidder: Seat | null;
  readonly history: readonly { by: Seat; bid: Bid }[];
  readonly phase: "bidding" | "roundResult" | "finished";
  readonly lastResult: RoundResult | null;
  readonly winner: Seat | null;
};

const STARTING_DICE = 5;

export function newMatch(bytes: ByteSource, starter: Seat = 0): PracticeState {
  return {
    lossLimit: 3,
    hands: [rollDice(STARTING_DICE, bytes), rollDice(STARTING_DICE, bytes)],
    diceLeft: [STARTING_DICE, STARTING_DICE],
    lost: [0, 0],
    round: 1,
    starter,
    turn: starter,
    bid: null,
    bidder: null,
    history: [],
    phase: "bidding",
    lastResult: null,
    winner: null,
  };
}

function other(seat: Seat): Seat {
  return seat === 0 ? 1 : 0;
}

export function applyBid(s: PracticeState, seat: Seat, bid: Bid): PracticeState {
  if (s.phase !== "bidding") throw new Error("not bidding");
  if (seat !== s.turn) throw new Error("not your turn");
  if (!isValidBid(bid, s.diceLeft[0] + s.diceLeft[1])) throw new Error("invalid bid");
  if (!isRaise(s.bid, bid)) throw new Error("not a raise");
  return { ...s, bid, bidder: seat, turn: other(seat), history: [...s.history, { by: seat, bid }] };
}

export function applyChallenge(s: PracticeState, seat: Seat): PracticeState {
  if (s.phase !== "bidding") throw new Error("not bidding");
  if (seat !== s.turn) throw new Error("not your turn");
  if (!canChallenge(s.bid) || s.bid === null || s.bidder === null) throw new Error("no bid to challenge");
  const bid = s.bid;
  const count = countMatches(s.hands[0], bid.face) + countMatches(s.hands[1], bid.face);
  const loser: Seat = challengeLoser(count, bid) === "challenger" ? seat : s.bidder;
  const diceLeft: [number, number] = [s.diceLeft[0], s.diceLeft[1]];
  const lost: [number, number] = [s.lost[0], s.lost[1]];
  diceLeft[loser] -= 1;
  lost[loser] += 1;
  const over = isMatchOver(lost[loser], s.lossLimit);
  return {
    ...s,
    diceLeft,
    lost,
    starter: loser,
    phase: over ? "finished" : "roundResult",
    lastResult: { count, bid, bidWasTrue: count >= bid.quantity, loser },
    winner: over ? other(loser) : null,
  };
}

/** Rolls every remaining die; the loser of the last round bids first. */
export function nextRound(s: PracticeState, bytes: ByteSource): PracticeState {
  if (s.phase !== "roundResult") throw new Error("no round to start");
  return {
    ...s,
    hands: [rollDice(s.diceLeft[0], bytes), rollDice(s.diceLeft[1], bytes)],
    round: s.round + 1,
    turn: s.starter,
    bid: null,
    bidder: null,
    history: [],
    phase: "bidding",
  };
}

/** What the screen may know: the player's own dice and only a count for the bot. */
export function playerView(s: PracticeState): {
  myDice: Face[];
  botDiceCount: number;
} {
  return { myDice: [...s.hands[0]], botDiceCount: s.diceLeft[1] };
}

/** What the bot may know: its own dice, counts and the round's bids. */
export function botInput(s: PracticeState): BotInput {
  return {
    ownDice: [...s.hands[1]],
    opponentDiceCount: s.diceLeft[0],
    lossLimit: s.lossLimit,
    myLostCount: s.lost[1],
    opponentLostCount: s.lost[0],
    history: s.history.map((h) => ({ by: h.by === 1 ? "bot" : "opponent", bid: h.bid })),
  };
}
