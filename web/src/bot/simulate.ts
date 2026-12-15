// Bot vs reference novice, short matches, for tuning (FR-013) and the strength test.
// Simulation only: it reads both hands to build each side's own input, as the engine does.
import {
  applyBid,
  applyChallenge,
  newMatch,
  nextRound,
  type PracticeState,
  type Seat,
} from "@/practice/engine";
import { seededBytes, seededRng } from "@/practice/random";
import { decide } from "./brain";
import { noviceMove } from "./novice";
import type { BotInput, BotMove, BotParams } from "./types";

function inputFor(s: PracticeState, seat: Seat): BotInput {
  const them: Seat = seat === 0 ? 1 : 0;
  return {
    ownDice: [...s.hands[seat]],
    opponentDiceCount: s.diceLeft[them],
    lossLimit: s.lossLimit,
    myLostCount: s.lost[seat],
    opponentLostCount: s.lost[them],
    history: s.history.map((h) => ({ by: h.by === seat ? "bot" : "opponent", bid: h.bid })),
  };
}

/** Plays one match, the bot in seat 1. Returns true when the bot wins. */
export function playMatch(params: BotParams, seed: number, botStarts: boolean): boolean {
  const bytes = seededBytes(seed);
  const rng = seededRng(seed ^ 0x9e3779b9);
  let s = newMatch(bytes, botStarts ? 1 : 0);
  while (s.phase !== "finished") {
    if (s.phase === "roundResult") {
      s = nextRound(s, bytes);
      continue;
    }
    const seat = s.turn;
    const move: BotMove = seat === 1 ? decide(inputFor(s, 1), params, rng) : noviceMove(inputFor(s, 0));
    s = move.kind === "challenge" ? applyChallenge(s, seat) : applyBid(s, seat, move.bid);
  }
  return s.winner === 1;
}

/** Share of `matches` won by the bot, alternating who bids first. */
export function winRate(params: BotParams, matches: number, seed: number): number {
  let wins = 0;
  for (let m = 0; m < matches; m++) if (playMatch(params, seed + m, m % 2 === 1)) wins++;
  return wins / matches;
}
