import { describe, expect, it } from "vitest";
import { healthOf, MIN_ETH, MIN_TOKENS } from "../src/health";

const base = {
  address: "0x00000000000000000000000000000000000000b0" as const,
  lastLoopAt: 1000,
  lastLoopOk: true,
  eth: MIN_ETH,
  tokens: MIN_TOKENS,
  activeTables: 2,
};

describe("healthOf (contracts/bot-service.md)", () => {
  it("is ok when the loop runs and balances are above thresholds", () => {
    expect(healthOf(base, 1010)).toEqual({ ok: true, address: base.address, reasons: [], activeTables: 2, lastLoopAt: 1000 });
  });

  it("reports every reason it finds", () => {
    const h = healthOf({ ...base, lastLoopOk: false, eth: MIN_ETH - 1n, tokens: MIN_TOKENS - 1n }, 1000 + 241);
    expect(h.ok).toBe(false);
    expect(h.reasons).toEqual(["loop-stalled", "low-eth", "low-tokens", "rpc-error"]);
  });

  it("is not ok before the first balance check", () => {
    const h = healthOf({ ...base, eth: null, tokens: null }, 1001);
    expect(h.ok).toBe(false);
    expect(h.reasons).toEqual(["low-eth", "low-tokens"]);
  });
});
