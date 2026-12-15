// Stake token helpers (spec 003 research R5): Zama's cUSDTMock wrapper over a public-mint test ERC-20.
// Each step is skipped when it is already done.
import { parseAbi, type Address, type WalletClient } from "viem";
import { chain, fastFees, gameAddress, publicClient, tokenAddress, underlyingAddress, UNIT } from "./config";
import { decryptOwn, type DecryptionSession } from "./fhe";

const wrapperAbi = parseAbi([
  "function wrap(address to, uint256 amount)",
  "function setOperator(address operator, uint48 until)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
]);
const underlyingAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

export type TokenStep = "mint" | "approve" | "wrap" | "operator";

async function send(
  wallet: WalletClient,
  request: Parameters<WalletClient["writeContract"]>[0],
): Promise<void> {
  const hash = await wallet.writeContract({ ...request, ...(await fastFees()) } as typeof request);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted");
}

export async function isOperatorSet(holder: Address): Promise<boolean> {
  return publicClient.readContract({
    address: tokenAddress,
    abi: wrapperAbi,
    functionName: "isOperator",
    args: [holder, gameAddress],
  });
}

/**
 * Gets `wholeTokens` stake tokens and makes the game an operator. Calls `onStep` before each step
 * it actually sends, so the UI can show progress.
 */
export async function getTestTokens(
  wallet: WalletClient,
  wholeTokens: bigint,
  onStep: (step: TokenStep) => void,
): Promise<void> {
  const account = wallet.account;
  if (!account) throw new Error("No wallet account");
  const me = account.address;
  const amount = wholeTokens * UNIT;
  const base = { account, chain } as const;

  // A wallet that already holds confidential tokens (it played before, or the drip sent them) only
  // needs the game as its operator: one transaction instead of four.
  const balance = await publicClient.readContract({
    address: tokenAddress,
    abi: wrapperAbi,
    functionName: "confidentialBalanceOf",
    args: [me],
  });
  if (BigInt(balance) !== 0n) {
    onStep("operator");
    await enableGameOperator(wallet);
    return;
  }

  const plain = await publicClient.readContract({
    address: underlyingAddress,
    abi: underlyingAbi,
    functionName: "balanceOf",
    args: [me],
  });
  if (plain < amount) {
    onStep("mint");
    await send(wallet, {
      ...base,
      address: underlyingAddress,
      abi: underlyingAbi,
      functionName: "mint",
      args: [me, amount - plain],
    });
  }
  const allowance = await publicClient.readContract({
    address: underlyingAddress,
    abi: underlyingAbi,
    functionName: "allowance",
    args: [me, tokenAddress],
  });
  if (allowance < amount) {
    onStep("approve");
    await send(wallet, {
      ...base,
      address: underlyingAddress,
      abi: underlyingAbi,
      functionName: "approve",
      args: [tokenAddress, amount],
    });
  }
  onStep("wrap");
  await send(wallet, {
    ...base,
    address: tokenAddress,
    abi: wrapperAbi,
    functionName: "wrap",
    args: [me, amount],
  });
  if (!(await isOperatorSet(me))) {
    onStep("operator");
    const until = Math.floor(Date.now() / 1000) + 30 * 86_400;
    await send(wallet, {
      ...base,
      address: tokenAddress,
      abi: wrapperAbi,
      functionName: "setOperator",
      args: [gameAddress, until],
    });
  }
}

/** The player's own confidential balance in base units, decrypted by the player (on request only). */
export async function ownBalance(session: DecryptionSession): Promise<bigint> {
  const handle = await publicClient.readContract({
    address: tokenAddress,
    abi: wrapperAbi,
    functionName: "confidentialBalanceOf",
    args: [session.user],
  });
  if (BigInt(handle) === 0n) return 0n;
  const [value] = await decryptOwn(session, [handle], tokenAddress);
  return value ?? 0n;
}

/** Lets the game take the stake (the only step left when the drip sent the tokens). */
export async function enableGameOperator(wallet: WalletClient): Promise<void> {
  const account = wallet.account;
  if (!account) throw new Error("No wallet account");
  if (await isOperatorSet(account.address)) return;
  const until = Math.floor(Date.now() / 1000) + 30 * 86_400;
  await send(wallet, {
    account,
    chain,
    address: tokenAddress,
    abi: wrapperAbi,
    functionName: "setOperator",
    args: [gameAddress, until],
  });
}
