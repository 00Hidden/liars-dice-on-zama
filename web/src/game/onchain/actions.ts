// Table creation and joining from the lobby and the invite page.
import { parseEventLogs, zeroAddress, type Address, type WalletClient } from "viem";
import { chain, fastFees, gameAddress, liarsDiceAbi, publicClient } from "@/chain/config";

export const STAKE_PRESETS = [10, 50, 100] as const;
export type StakePreset = (typeof STAKE_PRESETS)[number];

/** Creates a table and returns its id. `invitee` = zeroAddress for an open table. */
export async function createTable(
  wallet: WalletClient,
  stakePreset: StakePreset,
  lossLimit: 3 | 5,
  invitee: Address = zeroAddress,
): Promise<bigint> {
  const account = wallet.account;
  if (!account) throw new Error("No wallet account");
  const hash = await wallet.writeContract({
    account,
    chain,
    address: gameAddress,
    abi: liarsDiceAbi,
    functionName: "createTable",
    args: [stakePreset, lossLimit, invitee],
    ...(await fastFees()),
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("createTable reverted");
  const created = parseEventLogs({ abi: liarsDiceAbi, eventName: "TableCreated", logs: receipt.logs })[0];
  if (!created) throw new Error("TableCreated not found");
  return created.args.tableId;
}

export async function joinTable(wallet: WalletClient, tableId: bigint): Promise<void> {
  const account = wallet.account;
  if (!account) throw new Error("No wallet account");
  const hash = await wallet.writeContract({
    account,
    chain,
    address: gameAddress,
    abi: liarsDiceAbi,
    functionName: "joinTable",
    args: [tableId],
    ...(await fastFees()),
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("joinTable reverted");
}

export type BotHealth = { ok: boolean; reasons: string[] };

/** The bot service's /health (spec 006). Anything but `ok: true` counts as trouble. */
export async function botHealth(): Promise<BotHealth> {
  const url = process.env.NEXT_PUBLIC_BOT_URL;
  if (!url || !botAddress()) return { ok: false, reasons: ["not-configured"] };
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/health`, { cache: "no-store" });
    if (!res.ok) return { ok: false, reasons: [`http-${res.status}`] };
    const body = (await res.json()) as { ok?: unknown; reasons?: unknown };
    return { ok: body.ok === true, reasons: Array.isArray(body.reasons) ? body.reasons.map(String) : [] };
  } catch {
    return { ok: false, reasons: ["unreachable"] };
  }
}

export function botAddress(): Address | null {
  const a = process.env.NEXT_PUBLIC_BOT_ADDRESS;
  return a && /^0x[0-9a-fA-F]{40}$/.test(a) ? (a as Address) : null;
}

/** Statuses of a table that is still being played (LiarsDice.Status). */
const LIVE_STATUSES = new Set([1, 2, 3, 4]); // Waiting, Funding, Active, Revealing

/**
 * Spec 006 FR-002: the player's own live table with the bot among the newest `window` tables,
 * so the bot card can send the player back to it instead of creating a second one.
 */
export async function activeBotTable(me: Address, bot: Address, window = 50n): Promise<bigint | null> {
  const count = await publicClient.readContract({
    address: gameAddress,
    abi: liarsDiceAbi,
    functionName: "tableCount",
  });
  if (count === 0n) return null;
  const from = count > window ? count - window + 1n : 1n;
  const ids: bigint[] = [];
  for (let id = count; id >= from; id--) ids.push(id);
  const views = await publicClient.multicall({
    contracts: ids.map(
      (id) => ({ address: gameAddress, abi: liarsDiceAbi, functionName: "getTable", args: [id] }) as const,
    ),
    allowFailure: true,
  });
  const lower = (a: string) => a.toLowerCase();
  for (let i = 0; i < ids.length; i++) {
    const r = views[i];
    if (!r || r.status !== "success") continue;
    const v = r.result;
    if (
      lower(v.players[0]) === lower(me) &&
      lower(v.invitee) === lower(bot) &&
      LIVE_STATUSES.has(Number(v.status))
    )
      return ids[i]!;
  }
  return null;
}
