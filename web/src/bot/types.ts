// Bot brain interface. Shared with the bot service.
import type { Bid, Face } from "@/game-screen/types";

export type HistoryEntry = { by: "bot" | "opponent"; bid: Bid };

/** Everything the bot may know. There is deliberately no field for the opponent's dice. */
export type BotInput = {
  ownDice: Face[];
  opponentDiceCount: number;
  lossLimit: 3 | 5;
  myLostCount: number;
  opponentLostCount: number;
  /** Bids of the current round, oldest first. */
  history: HistoryEntry[];
};

export const BOT_INPUT_KEYS = [
  "ownDice",
  "opponentDiceCount",
  "lossLimit",
  "myLostCount",
  "opponentLostCount",
  "history",
] as const satisfies readonly (keyof BotInput)[];

export type BotMove = { kind: "bid"; bid: Bid } | { kind: "challenge" };

export type BotParams = {
  /** Bias of the challenge rule: challenge when P(challenge wins) − P(best raise survives) exceeds it. */
  threshold: number;
  /** Standard deviation of the noise added to the threshold per decision. */
  noise: number;
  /** Probability of raising on a face the bot does not hold. */
  bluffRate: number;
  /** 0..1, how much an opponent's bid on a face raises the bot's estimate for that face. */
  readStrength: number;
};

/** Uniform number in [0, 1). */
export type Rng = () => number;
