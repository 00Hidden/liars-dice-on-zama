// Tuned against the reference novice of FR-013 (tests/bot-strength.test.ts).
import type { BotParams } from "./types";

export const BOT_PARAMS: BotParams = { threshold: 0.2, noise: 0.2, bluffRate: 1 / 6, readStrength: 0.7 };
