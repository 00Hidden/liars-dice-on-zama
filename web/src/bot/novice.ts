// The reference novice of spec 003 FR-013: knows only the rules. The bot is tuned against it.
import type { BidFace } from "@/game-screen/types";
import { BID_FACES, countMatches, isRaise, legalRaises } from "@/game/rules";
import type { BotInput, BotMove } from "./types";

export function noviceMove(input: BotInput): BotMove {
  const current = input.history.at(-1)?.bid ?? null;
  const total = input.ownDice.length + input.opponentDiceCount;

  if (
    current !== null &&
    current.quantity > countMatches(input.ownDice, current.face) + input.opponentDiceCount / 2
  ) {
    return { kind: "challenge" };
  }

  // Most common face, own ones counted as wild; ties go to the higher face.
  let face: BidFace = 2;
  let most = -1;
  for (const f of BID_FACES) {
    const n = countMatches(input.ownDice, f);
    if (n >= most) {
      face = f;
      most = n;
    }
  }

  for (let quantity = 1; quantity <= total; quantity++) {
    const bid = { quantity, face };
    if (isRaise(current, bid)) return { kind: "bid", bid };
  }
  const any = legalRaises(current, total)[0];
  return any ? { kind: "bid", bid: any } : { kind: "challenge" };
}
