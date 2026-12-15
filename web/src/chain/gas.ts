// Test gas for the player's embedded wallet (spec 003 FR-010, owner decision 2026-12-15): the bot
// service's /drip sends a small amount of Sepolia ETH once, so moves need no wallet pop-ups.
import { parseEther, type Address } from "viem";
import { publicClient } from "./config";

export const MIN_GAS = parseEther("0.002");

const REASONS: Record<string, string> = {
  "not-logged-in": "Log in again to get test gas.",
  "already-served": "You already received free test gas. Send a little Sepolia ETH to your game wallet.",
  "not-new": "Free test gas is only for new game wallets. Send a little Sepolia ETH to your game wallet.",
  "daily-cap": "Free test gas is used up for today. Send a little Sepolia ETH to your game wallet.",
  "drip-empty": "Free test gas is used up for now. Send a little Sepolia ETH to your game wallet.",
};

export async function hasGas(address: Address): Promise<boolean> {
  return (await publicClient.getBalance({ address })) >= MIN_GAS;
}

/**
 * Makes sure the wallet can pay for its moves; asks the drip once if it cannot. Returns true when
 * the drip also sent confidential test tokens, so only the game operator is left to set.
 */
export async function ensureGas(
  address: Address,
  getAccessToken: () => Promise<string | null>,
): Promise<boolean> {
  if (await hasGas(address)) return false;
  const url = process.env.NEXT_PUBLIC_BOT_URL;
  if (!url)
    throw new Error("Free test gas is not available here. Send a little Sepolia ETH to your game wallet.");
  const token = await getAccessToken();
  if (!token) throw new Error(REASONS["not-logged-in"]);
  const res = await fetch(`${url.replace(/\/$/, "")}/drip`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string; tokens?: boolean };
  if (!body.ok)
    throw new Error(REASONS[body.reason ?? ""] ?? "Could not get free test gas. Try again in a minute.");
  for (let i = 0; i < 30; i++) {
    if (await hasGas(address)) return body.tokens === true;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error("Test gas is on its way but has not arrived yet. Try again in a minute.");
}
