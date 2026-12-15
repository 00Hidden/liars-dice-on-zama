import { describe, it } from "vitest";
import { winRate } from "@/bot/simulate";

// Tuning grid for FR-013. Skipped unless TUNE_BOT=1; prints, asserts nothing.
describe.skipIf(!process.env.TUNE_BOT)("bot tuning", () => {
  it("grid", () => {
    const rows: string[] = [];
    for (const threshold of (process.env.T ?? "0.3,0.4,0.5").split(",").map(Number))
      for (const noise of (process.env.N ?? "0,0.1,0.2,0.3").split(",").map(Number))
        for (const bluffRate of (process.env.B ?? "0.1667").split(",").map(Number))
          for (const readStrength of (process.env.R ?? "0,0.5,1").split(",").map(Number)) {
            const rate = winRate(
              { threshold, noise, bluffRate, readStrength },
              Number(process.env.M ?? 4000),
              1,
            );
            rows.push(
              `t=${threshold} n=${noise} b=${bluffRate} r=${readStrength} -> ${(rate * 100).toFixed(1)}%`,
            );
          }
    process.stderr.write(rows.join("\n") + "\n");
  });
});
