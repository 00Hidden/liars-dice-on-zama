// Chain, addresses and a read-only client for the browser (spec 003 research R3, R4).
import { createPublicClient, fallback, http, type Address } from "viem";
import { sepolia } from "viem/chains";
import {
  deployBlock,
  gameAddress as generatedGame,
  liarsDiceAbi,
  tokenAddress as generatedToken,
  tokenDecimals,
  underlyingAddress,
} from "./generated/liarsDice";

export { liarsDiceAbi, deployBlock, tokenDecimals, underlyingAddress };

export const chain = sepolia;

function addressOr(value: string | undefined, fallback: Address): Address {
  return value && /^0x[0-9a-fA-F]{40}$/.test(value) ? (value as Address) : fallback;
}

export const gameAddress: Address = addressOr(process.env.NEXT_PUBLIC_GAME_ADDRESS, generatedGame);
export const tokenAddress: Address = addressOr(process.env.NEXT_PUBLIC_TOKEN_ADDRESS, generatedToken);

/**
 * Sepolia endpoints the browser reads through, in order. One public endpoint alone answers "request
 * exceeds defined limit" once a table is polled, so a refused request moves on to the next one.
 * `NEXT_PUBLIC_SEPOLIA_RPC_URL` (a domain-restricted key) goes first when set.
 */
const RPC_URLS: readonly string[] = [
  ...(process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL ? [process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL] : []),
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://sepolia.gateway.tenderly.co",
  "https://1rpc.io/sepolia",
  "https://sepolia.drpc.org",
];

/** The first endpoint, for libraries that take a single URL (the Zama SDK). */
export const rpcUrl: string = RPC_URLS[0]!;

/** A transport that falls back along RPC_URLS. */
export function rpcTransport() {
  return fallback(
    RPC_URLS.map((url) => http(url, { retryCount: 1, timeout: 10_000 })),
    { rank: false },
  );
}

// Receipts are polled every second (viem's default is 4 s): a move, a new table or the wallet set-up
// shows up within ~1 s of its block instead of up to 4 s later.
export const publicClient = createPublicClient({ chain, transport: rpcTransport(), pollingInterval: 1_000 });

/** Base units in one whole stake token. */
export const UNIT = 10n ** BigInt(tokenDecimals);

/** Lowest priority fee the app sends with (0.01 gwei). */
const MIN_TIP = 10_000_000n;

/**
 * Fees for a transaction that should make the very next block. Sepolia suggests a tip of a few wei
 * and some proposers skip such transactions, which costs a whole block (12 s). Test ETH only.
 */
export async function fastFees(): Promise<
  { maxPriorityFeePerGas: bigint; maxFeePerGas: bigint } | undefined
> {
  try {
    const fees = await publicClient.estimateFeesPerGas();
    const tip = fees.maxPriorityFeePerGas > MIN_TIP ? fees.maxPriorityFeePerGas : MIN_TIP;
    return { maxPriorityFeePerGas: tip, maxFeePerGas: fees.maxFeePerGas * 2n + tip };
  } catch {
    return undefined; // the wallet picks its own fees
  }
}
