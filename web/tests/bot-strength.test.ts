import { describe, expect, it } from "vitest";
import { BOT_PARAMS } from "@/bot/params";
import { winRate } from "@/bot/simulate";

// FR-013: the tuned bot wins 65-70 % of short matches against the reference novice.
describe("bot strength", () => {
  it("wins 65-70 % of 10 000 seeded short matches", () => {
    const rate = winRate(BOT_PARAMS, 10_000, 1);
    expect(rate).toBeGreaterThanOrEqual(0.65);
    expect(rate).toBeLessThanOrEqual(0.7);
  });

  it("reports the rate for other seeds (not asserted)", () => {
    const rates = [1_000_000, 2_000_000, 3_000_000].map((seed) => winRate(BOT_PARAMS, 10_000, seed));
    process.stderr.write(
      `bot win rate, other seeds: ${rates.map((r) => (r * 100).toFixed(1) + "%").join(", ")}\n`,
    );
  });
});
