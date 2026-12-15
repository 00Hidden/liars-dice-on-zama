// Service configuration from the environment (spec 006 research R2, R7, R8).
// The private key is read here and handed to viem only; it is never logged or printed.
import type { Address, Hex } from "viem";
import {
  deployBlock,
  gameAddress,
  liarsDiceAbi,
  tokenAddress,
  tokenDecimals,
  underlyingAddress,
} from "@/chain/generated/liarsDice";

export { deployBlock, gameAddress, liarsDiceAbi, tokenAddress, tokenDecimals, underlyingAddress };

export type Config = {
  privateKey: Hex;
  rpcUrl: string;
  port: number;
  /** Origins allowed to read /health from a browser. */
  allowedOrigins: string[];
  /** Gas drip wallet (optional; /drip answers 503 without it). */
  dripKey: Hex | null;
  privyAppId: string | null;
};

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function loadConfig(): Config {
  const key = required("BOT_PRIVATE_KEY").trim();
  const privateKey = (key.startsWith("0x") ? key : `0x${key}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) throw new Error("BOT_PRIVATE_KEY is not a 32-byte hex key");
  // localhost is for development; in production add it to WEB_ORIGIN explicitly if needed.
  const origins = process.env.NODE_ENV === "production" ? [] : ["http://localhost:3000"];
  const web = process.env.WEB_ORIGIN;
  if (web) origins.push(...web.split(",").map((s) => s.trim()).filter(Boolean));
  const dk = process.env.DRIP_PRIVATE_KEY?.trim();
  const dripKey = dk ? ((dk.startsWith("0x") ? dk : `0x${dk}`) as Hex) : null;
  if (dripKey && !/^0x[0-9a-fA-F]{64}$/.test(dripKey)) throw new Error("DRIP_PRIVATE_KEY is not a 32-byte hex key");
  return {
    dripKey,
    privyAppId: process.env.PRIVY_APP_ID || process.env.NEXT_PUBLIC_PRIVY_APP_ID || null,
    privateKey,
    rpcUrl: required("SEPOLIA_RPC_URL"),
    port: Number(process.env.PORT ?? 8787),
    allowedOrigins: origins,
  };
}

/** Base units in one whole stake token. */
export const UNIT = 10n ** BigInt(tokenDecimals);

export type { Address };
