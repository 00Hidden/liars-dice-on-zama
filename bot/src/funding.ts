// Stake tokens for the bot (spec 006 FR-005, research R6): Zama's cUSDTMock wrapper over a
// public-mint test ERC-20 on Sepolia. Each step is skipped when it is already done.
import { parseAbi } from "viem";
import { gameAddress, tokenAddress, underlyingAddress, UNIT } from "./config";
import type { Chain } from "./chain";
import type { Fhe } from "./fhe";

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

/** Top up when the stake balance falls below three top stakes; wrap this much each time. */
export const TOP_UP_BELOW = 300n;
export const TOP_UP_AMOUNT = 500n;

export function makeFunding(chain: Chain, fhe: Fhe) {
  const me = chain.address;

  async function tx(request: Parameters<Chain["wallet"]["writeContract"]>[0]): Promise<void> {
    // Only the broadcast is one at a time (nonces); game moves are not held up by the receipt wait.
    const hash = await chain.serial(() => chain.wallet.writeContract(request));
    const r = await chain.pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success") throw new Error("Funding transaction reverted");
  }

  async function operatorSet(): Promise<boolean> {
    return chain.pub.readContract({ address: tokenAddress, abi: wrapperAbi, functionName: "isOperator", args: [me, gameAddress] });
  }

  /** The bot's own confidential balance in base units (user-decrypted by the bot). */
  async function stakeBalance(): Promise<bigint> {
    const handle = await chain.pub.readContract({ address: tokenAddress, abi: wrapperAbi, functionName: "confidentialBalanceOf", args: [me] });
    if (BigInt(handle) === 0n) return 0n;
    const [v] = await fhe.decryptOwn([handle], tokenAddress);
    return v ?? 0n;
  }

  /** Mints, approves and wraps when below TOP_UP_BELOW; keeps the game an operator. */
  async function ensureStake(balance: bigint): Promise<boolean> {
    let changed = false;
    if (balance < TOP_UP_BELOW * UNIT) {
      const amount = TOP_UP_AMOUNT * UNIT;
      const base = { account: chain.account, chain: chain.wallet.chain } as const;
      const plain = await chain.pub.readContract({ address: underlyingAddress, abi: underlyingAbi, functionName: "balanceOf", args: [me] });
      if (plain < amount)
        await tx({ ...base, address: underlyingAddress, abi: underlyingAbi, functionName: "mint", args: [me, amount - plain] });
      const allowance = await chain.pub.readContract({ address: underlyingAddress, abi: underlyingAbi, functionName: "allowance", args: [me, tokenAddress] });
      if (allowance < amount)
        await tx({ ...base, address: underlyingAddress, abi: underlyingAbi, functionName: "approve", args: [tokenAddress, amount] });
      await tx({ ...base, address: tokenAddress, abi: wrapperAbi, functionName: "wrap", args: [me, amount] });
      changed = true;
    }
    if (!(await operatorSet())) {
      const until = Math.floor(Date.now() / 1000) + 30 * 86_400;
      await tx({
        account: chain.account,
        chain: chain.wallet.chain,
        address: tokenAddress,
        abi: wrapperAbi,
        functionName: "setOperator",
        args: [gameAddress, until],
      });
      changed = true;
    }
    return changed;
  }

  return { stakeBalance, ensureStake, operatorSet };
}

export type Funding = ReturnType<typeof makeFunding>;
