import { describe, expect, it } from "vitest";
import { dripDecision, DRIP_AMOUNT, DAILY_CAP, MIN_GAS } from "../src/drip";

const A = "0x00000000000000000000000000000000000000a1" as const;
const base = { user: "did:privy:1", address: A, balance: 0n, nonce: 0, served: new Set<string>(), dayTotal: 0n, dripBalance: 10n ** 18n };

describe("dripDecision (spec 003 FR-010 via the bot service)", () => {
  it("sends once to a new, empty wallet of a logged-in user", () => {
    expect(dripDecision(base)).toEqual({ send: true });
  });
  it("does nothing when the wallet already has gas", () => {
    expect(dripDecision({ ...base, balance: MIN_GAS })).toEqual({ send: false, status: 200, reason: "has-gas" });
  });
  it("once per user", () => {
    expect(dripDecision({ ...base, served: new Set(["did:privy:1"]) })).toEqual({ send: false, status: 429, reason: "already-served" });
  });
  it("only to wallets that never sent a transaction", () => {
    expect(dripDecision({ ...base, nonce: 3 })).toEqual({ send: false, status: 403, reason: "not-new" });
  });
  it("respects the daily cap and its own balance", () => {
    expect(dripDecision({ ...base, dayTotal: DAILY_CAP - DRIP_AMOUNT + 1n })).toEqual({ send: false, status: 503, reason: "daily-cap" });
    expect(dripDecision({ ...base, dripBalance: DRIP_AMOUNT })).toEqual({ send: false, status: 503, reason: "drip-empty" });
  });
});
