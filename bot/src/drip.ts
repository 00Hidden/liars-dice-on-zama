// Gas drip (spec 003 FR-010, owner decision 2026-12-15): a new Privy embedded wallet gets a small
// amount of Sepolia ETH once, so the player's moves need no wallet pop-ups. Separate throwaway
// wallet (DRIP_PRIVATE_KEY), Sepolia only. Abuse limits: a valid Privy access token, one drip per
// Privy user, only to a wallet that never sent a transaction, and a daily cap.
import { createRemoteJWKSet, jwtVerify } from "jose";
import { createPublicClient, createWalletClient, http, maxUint256, nonceManager, parseAbi, parseEther, type Address, type Hex } from "viem";
import { tokenAddress, underlyingAddress, UNIT } from "./config";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { errorText, log } from "./log";
import { MIN_TIP } from "./chain";

export const DRIP_AMOUNT = parseEther("0.005");
/** A wallet with at least this much is considered funded. */
export const MIN_GAS = parseEther("0.002");
export const DAILY_CAP = parseEther("0.25");
/** Confidential test tokens wrapped straight to a new player with the gas (owner decision
 *  2026-12-15): the player's wallet then needs one transaction, the game operator, instead of four. */
export const TOKEN_GIFT = 200n;

const erc20 = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);
const wrapper = parseAbi(["function wrap(address to, uint256 amount)"]);

export type DripInput = {
  user: string;
  address: Address;
  balance: bigint;
  nonce: number;
  served: ReadonlySet<string>;
  dayTotal: bigint;
  dripBalance: bigint;
};
export type DripDecision = { send: true } | { send: false; status: number; reason: string };

export function dripDecision(i: DripInput): DripDecision {
  if (i.balance >= MIN_GAS) return { send: false, status: 200, reason: "has-gas" };
  if (i.served.has(i.user)) return { send: false, status: 429, reason: "already-served" };
  if (i.nonce > 0) return { send: false, status: 403, reason: "not-new" };
  if (i.dayTotal + DRIP_AMOUNT > DAILY_CAP) return { send: false, status: 503, reason: "daily-cap" };
  if (i.dripBalance <= DRIP_AMOUNT) return { send: false, status: 503, reason: "drip-empty" };
  return { send: true };
}

export type DripResult = { status: number; body: { ok: boolean; reason?: string; txHash?: Hex; tokens?: boolean } };

export function makeDrip(opts: { rpcUrl: string; key: Hex; privyAppId: string }) {
  const account = privateKeyToAccount(opts.key, { nonceManager });
  const transport = http(opts.rpcUrl, { retryCount: 3, timeout: 30_000 });
  const pub = createPublicClient({ chain: sepolia, transport, pollingInterval: 1_000 });
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  const jwks = createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${opts.privyAppId}/jwks.json`));
  const served = new Set<string>();
  let day = "";
  let dayTotal = 0n;
  let queue: Promise<unknown> = Promise.resolve();
  let broadcast: Promise<unknown> = Promise.resolve();
  /** Signing and broadcasting one at a time; receipts are awaited in parallel. */
  function send<T>(job: () => Promise<T>): Promise<T> {
    const run = broadcast.then(job, job);
    broadcast = run.catch(() => undefined);
    return run;
  }

  /** Keeps underlying test tokens and the wrapper's allowance on the drip wallet. */
  async function ensureTokenStock(): Promise<void> {
    const need = TOKEN_GIFT * UNIT * 20n;
    const plain = await pub.readContract({ address: underlyingAddress, abi: erc20, functionName: "balanceOf", args: [account.address] });
    if (plain < need) {
      const h = await send(() => wallet.writeContract({ address: underlyingAddress, abi: erc20, functionName: "mint", args: [account.address, need * 5n] }));
      await pub.waitForTransactionReceipt({ hash: h, timeout: 120_000 });
    }
    const allowance = await pub.readContract({ address: underlyingAddress, abi: erc20, functionName: "allowance", args: [account.address, tokenAddress] });
    if (allowance < need) {
      const h = await send(() => wallet.writeContract({ address: underlyingAddress, abi: erc20, functionName: "approve", args: [tokenAddress, maxUint256] }));
      await pub.waitForTransactionReceipt({ hash: h, timeout: 120_000 });
    }
  }
  const stockReady = ensureTokenStock().catch((e: unknown) => log("error", { action: "token-stock", error: errorText(e) }));

  async function giftTokens(to: Address): Promise<boolean> {
    try {
      await stockReady;
      const hash = await send(async () =>
        wallet.writeContract({ address: tokenAddress, abi: wrapper, functionName: "wrap", args: [to, TOKEN_GIFT * UNIT], maxPriorityFeePerGas: MIN_TIP, maxFeePerGas: MIN_TIP + 2n * (await pub.getGasPrice()) }),
      );
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== "success") return false;
      log("info", { action: "gift-tokens", txHash: hash });
      void ensureTokenStock().catch(() => undefined); // top the stock up for the next player
      return true;
    } catch (e) {
      log("error", { action: "gift-tokens", error: errorText(e) });
      return false;
    }
  }

  async function userOf(token: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer: "privy.io", audience: opts.privyAppId });
      return typeof payload.sub === "string" ? payload.sub : null;
    } catch {
      return null;
    }
  }

  async function handle(token: string, address: string): Promise<DripResult> {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return { status: 400, body: { ok: false, reason: "bad-address" } };
    const user = await userOf(token);
    if (!user) return { status: 401, body: { ok: false, reason: "not-logged-in" } };
    // One request at a time, so the cap and the once-per-user rule cannot be raced.
    const run = queue.then(async (): Promise<DripResult> => {
      const today = new Date().toISOString().slice(0, 10);
      if (today !== day) {
        day = today;
        dayTotal = 0n;
      }
      const to = address as Address;
      const [balance, nonce, dripBalance] = await Promise.all([
        pub.getBalance({ address: to }),
        pub.getTransactionCount({ address: to }),
        pub.getBalance({ address: account.address }),
      ]);
      const d = dripDecision({ user, address: to, balance, nonce, served, dayTotal, dripBalance });
      if (!d.send) return { status: d.status, body: { ok: d.status === 200, reason: d.reason } };
      served.add(user);
      dayTotal += DRIP_AMOUNT;
      try {
        // Gas and tokens go out together and usually land in the same block.
        const gift = giftTokens(to);
        const hash = await send(async () => wallet.sendTransaction({ to, value: DRIP_AMOUNT, maxPriorityFeePerGas: MIN_TIP, maxFeePerGas: MIN_TIP + 2n * (await pub.getGasPrice()) }));
        await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
        log("info", { action: "drip", txHash: hash });
        const tokens = await gift;
        return { status: 200, body: { ok: true, txHash: hash, tokens } };
      } catch (e) {
        served.delete(user);
        dayTotal -= DRIP_AMOUNT;
        log("error", { action: "drip", error: errorText(e) });
        return { status: 502, body: { ok: false, reason: "send-failed" } };
      }
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return { address: account.address, handle };
}

export type Drip = ReturnType<typeof makeDrip>;
