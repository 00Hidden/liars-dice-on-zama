// Chain ports with viem (spec 006 research R2, R3, R5). One account, one sender queue: transactions
// go out one at a time, so nonces never collide across tables.
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  nonceManager,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { gameAddress, liarsDiceAbi, type Config } from "./config";
import type { TableView } from "./core";

/** Reverts that mean "someone already did this step" for steps anyone may take. */
const ALREADY_DONE = new Set(["WrongStatus", "NotYourTurn", "StaleBid", "RefuteWindowOpen"]);

/** Lowest priority fee the bot and the drip send with (0.01 gwei). */
export const MIN_TIP = 10_000_000n;

export type GameCall =
  | { fn: "joinTable"; args: readonly [bigint] }
  | { fn: "confirmStakes"; args: readonly [bigint, boolean, boolean, Hex] }
  | { fn: "bid"; args: readonly [bigint, number, number] }
  | { fn: "challenge"; args: readonly [bigint] }
  | { fn: "resolve"; args: readonly [bigint, number, Hex] }
  | { fn: "claimTimeout"; args: readonly [bigint] }
  | { fn: "bidSigned"; args: readonly [bigint, SignedCall] }
  | { fn: "challengeSigned"; args: readonly [bigint, SignedCall] }
  | { fn: "refute"; args: readonly [bigint, SignedCall] }
  | { fn: "setAutoJoin"; args: readonly [boolean] };

type SignedCall = ReturnType<typeof import("@/game/onchain/signedBids").toCall>;

export type SendResult = { status: "done"; txHash: Hex } | { status: "already-done"; reason: string };

export function makeChain(cfg: Config) {
  // The nonce manager hands out nonces locally, so several tables can send in the same block.
  const account = privateKeyToAccount(cfg.privateKey, { nonceManager });
  const transport = http(cfg.rpcUrl, { retryCount: 3, timeout: 30_000 });
  // viem polls receipts and caches the block number for its pollingInterval (4 s by default): at 4 s
  // the bot learnt of a block or of its own receipt late and missed the next block (table 12).
  const pub = createPublicClient({ chain: sepolia, transport, pollingInterval: 1_000 });
  const wallet = createWalletClient({ account, chain: sepolia, transport });

  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(job: () => Promise<T>): Promise<T> {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  }

  async function readTable(id: bigint): Promise<TableView> {
    const v = await pub.readContract({ address: gameAddress, abi: liarsDiceAbi, functionName: "getTable", args: [id] });
    return v as unknown as TableView;
  }

  /** Many tables in one multicall (recovery after a restart). */
  async function readTables(ids: readonly bigint[]): Promise<(TableView | null)[]> {
    const res = await pub.multicall({
      contracts: ids.map((id) => ({ address: gameAddress, abi: liarsDiceAbi, functionName: "getTable", args: [id] }) as const),
      allowFailure: true,
    });
    return res.map((r) => (r.status === "success" ? (r.result as unknown as TableView) : null));
  }

  async function tableCount(): Promise<bigint> {
    return pub.readContract({ address: gameAddress, abi: liarsDiceAbi, functionName: "tableCount" });
  }

  /** Handles of the bot's own dice this round (`myDice` read as the bot's account). */
  async function ownDiceHandles(id: bigint): Promise<Hex[]> {
    const h = await pub.readContract({
      address: gameAddress,
      abi: liarsDiceAbi,
      functionName: "myDice",
      args: [id],
      account: account.address,
    });
    return [...(h as readonly Hex[])];
  }

  function revertName(e: unknown): string | null {
    if (!(e instanceof BaseError)) return null;
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    return r instanceof ContractFunctionRevertedError ? (r.data?.errorName ?? null) : null;
  }

  /** Simulates, sends with gas estimate + 20 %, waits for the receipt. Tables run in parallel:
   *  only signing and broadcasting are one at a time (nonces), the receipt wait is not. */
  async function send(call: GameCall): Promise<SendResult> {
    {
      try {
        // No separate simulate: estimateContractGas runs the call and reverts with the same named
        // errors. Gas and fees are fetched in parallel, so the move reaches the next block.
        const request = {
          address: gameAddress,
          abi: liarsDiceAbi,
          functionName: call.fn,
          args: call.args,
          account,
        } as Parameters<typeof pub.estimateContractGas>[0];
        const [gas, fees] = await Promise.all([pub.estimateContractGas(request), pub.estimateFeesPerGas()]);
        // Double priority fee so the move makes the very next block (test ETH, owner decision 2026-12-15).
        // Floor of 0.01 gwei: Sepolia's suggested tip is ~2 wei and some proposers skip such
        // transactions, which cost a whole block (measured: 9 of 35 bot transactions).
        const doubled = fees.maxPriorityFeePerGas * 2n;
        const tip = doubled > MIN_TIP ? doubled : MIN_TIP;
        const hash = await serial(() =>
          wallet.writeContract({
            ...(request as Parameters<typeof wallet.writeContract>[0]),
            type: "eip1559",
            gas: (gas * 120n) / 100n,
            maxPriorityFeePerGas: tip,
            maxFeePerGas: fees.maxFeePerGas * 2n + tip,
          } as Parameters<typeof wallet.writeContract>[0]),
        );
        const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
        if (receipt.status !== "success") throw new Error(`${call.fn} reverted on chain`);
        return { status: "done", txHash: hash };
      } catch (e) {
        const name = revertName(e);
        if (name && ALREADY_DONE.has(name)) return { status: "already-done", reason: name };
        throw e;
      }
    }
  }

  async function ethBalance(): Promise<bigint> {
    return pub.getBalance({ address: account.address });
  }

  return { account, address: account.address as Address, pub, wallet, serial, readTable, readTables, tableCount, ownDiceHandles, send, ethBalance };
}

export type Chain = ReturnType<typeof makeChain>;
