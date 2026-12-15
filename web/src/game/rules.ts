// Rules of docs/game-rules.md as pure functions. Shared by the on-chain UI (input validation),
// the practice engine and the bot. The contract stays the authority for on-chain games.
import type { Bid, BidFace, Face } from "@/game-screen/types";

export const BID_FACES: readonly BidFace[] = [2, 3, 4, 5, 6];

export function isBidFace(n: number): n is BidFace {
  return Number.isInteger(n) && n >= 2 && n <= 6;
}

/** Face 2..6 and an integer quantity from 1 to the dice on the table. */
export function isValidBid(bid: Bid, totalDice: number): boolean {
  return (
    isBidFace(bid.face) && Number.isInteger(bid.quantity) && bid.quantity >= 1 && bid.quantity <= totalDice
  );
}

/** More dice of any face, or the same quantity with a higher face. The first bid is always a raise. */
export function isRaise(prev: Bid | null, next: Bid): boolean {
  if (prev === null) return true;
  return next.quantity > prev.quantity || (next.quantity === prev.quantity && next.face > prev.face);
}

/** Every legal bid after `prev`, lowest first (quantity, then face). */
export function legalRaises(prev: Bid | null, totalDice: number): Bid[] {
  const out: Bid[] = [];
  for (let quantity = 1; quantity <= totalDice; quantity++) {
    for (const face of BID_FACES) {
      const bid = { quantity, face };
      if (isRaise(prev, bid)) out.push(bid);
    }
  }
  return out;
}

export function canChallenge(current: Bid | null): boolean {
  return current !== null;
}

/** Dice showing `face` or a wild one. */
export function countMatches(dice: readonly Face[], face: BidFace): number {
  let n = 0;
  for (const d of dice) if (d === face || d === 1) n++;
  return n;
}

/** Who loses a die after a challenge, given the public count. */
export function challengeLoser(count: number, bid: Bid): "challenger" | "bidder" {
  return count >= bid.quantity ? "challenger" : "bidder";
}

export function isMatchOver(diceLost: number, lossLimit: number): boolean {
  return diceLost >= lossLimit;
}
