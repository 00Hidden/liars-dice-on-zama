// Bot brain (spec 003 FR-012, contracts/bot.md). Pure: no I/O, no clock, randomness injected.
// It sees only its own dice, the opponent's dice count and the round's bids.
import type { Bid, BidFace, Face } from "@/game-screen/types";
import { countMatches, legalRaises } from "@/game/rules";
import type { BotInput, BotMove, BotParams, Rng } from "./types";

const BASE_CHANCE = 1 / 3; // an unknown die shows a given face or a wild one
const READ_CEILING = 2 / 3;
/** A bluff is only made when it is at least this likely to be true. */
const BLUFF_FLOOR = 0.35;

/** Probability that `bid` is true, given own dice and `unknownDice` dice that each match with `faceChance`. */
export function probabilityTrue(
  bid: Bid,
  ownDice: readonly Face[],
  unknownDice: number,
  faceChance: number,
): number {
  const need = bid.quantity - countMatches(ownDice, bid.face);
  if (need <= 0) return 1;
  if (need > unknownDice) return 0;
  let sum = 0;
  let c = 1; // C(n, 0)
  for (let k = 0; k <= unknownDice; k++) {
    if (k > 0) c = (c * (unknownDice - k + 1)) / k;
    if (k >= need) sum += c * faceChance ** k * (1 - faceChance) ** (unknownDice - k);
  }
  return Math.min(1, sum);
}

/** Standard normal sample (Box-Muller). */
function gaussian(rng: Rng): number {
  const u = Math.max(rng(), Number.EPSILON);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Partial reading: the face of the opponent's latest bid is a little more likely in their hand. */
function chanceFor(face: BidFace, input: BotInput, readStrength: number): number {
  const theirs = [...input.history].reverse().find((h) => h.by === "opponent");
  if (theirs && theirs.bid.face === face) return BASE_CHANCE + readStrength * (READ_CEILING - BASE_CHANCE);
  return BASE_CHANCE;
}

export function decide(input: BotInput, params: BotParams, rng: Rng): BotMove {
  const current = input.history.at(-1)?.bid ?? null;
  const total = input.ownDice.length + input.opponentDiceCount;
  const raises = legalRaises(current, total);
  const p = (bid: Bid) =>
    probabilityTrue(
      bid,
      input.ownDice,
      input.opponentDiceCount,
      chanceFor(bid.face, input, params.readStrength),
    );

  if (current !== null && raises.length === 0) return { kind: "challenge" };
  if (raises.length === 0) return { kind: "challenge" }; // unreachable: with no bid there is always a raise

  // The safest raise; legalRaises is ordered by quantity then face, so ties go to the lowest.
  let best = raises[0]!;
  let bestP = p(best);
  for (const bid of raises) {
    const q = p(bid);
    if (q > bestP) {
      best = bid;
      bestP = q;
    }
  }

  // Challenge when winning the challenge is likelier than the best raise surviving one.
  // `threshold` shifts that balance (higher = challenges less), `noise` makes it less predictable.
  if (current !== null) {
    const margin = 1 - p(current) - bestP + params.noise * gaussian(rng);
    if (margin > params.threshold) return { kind: "challenge" };
  }

  // A bluff: a raise on a face the bot does not hold, picked to be believable (the likeliest such
  // raise, and only when it still has a fair chance of being true thanks to ones and unknown dice).
  if (rng() < params.bluffRate) {
    let bluff: Bid | null = null;
    let bluffP = BLUFF_FLOOR;
    for (const bid of raises) {
      if (input.ownDice.includes(bid.face)) continue;
      const q = p(bid);
      if (q >= bluffP) {
        bluff = bid;
        bluffP = q;
        if (q === 1) break;
      }
    }
    if (bluff) return { kind: "bid", bid: bluff };
  }
  return { kind: "bid", bid: best };
}
