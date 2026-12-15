// Client of the bid relay in the bot service (bot/src/relay.ts): signed bids travel through it, so
// a bid needs no transaction. Bids are public; the relay cannot forge one (each is signed).
import type { SignedBid } from "./signedBids";

const base = (process.env.NEXT_PUBLIC_BOT_URL ?? "").replace(/\/$/, "");

export const relayConfigured = base !== "";

export type RelayState = { bids: SignedBid[]; challenging: boolean };

function parse(body: unknown): RelayState | null {
  const b = body as { bids?: unknown; challenging?: unknown } | null;
  if (!b || !Array.isArray(b.bids)) return null;
  return { bids: b.bids as SignedBid[], challenging: b.challenging === true };
}

/** The round's signed bids, or null when the relay cannot be reached. */
export async function fetchBids(tableId: bigint, round: number): Promise<RelayState | null> {
  if (!relayConfigured) return null;
  try {
    const res = await fetch(`${base}/bids?table=${tableId}&round=${round}`, { cache: "no-store" });
    return res.ok ? parse(await res.json()) : null;
  } catch {
    return null;
  }
}

/** Hands a signed bid to the relay. The answer already holds the bot's reply in a bot game. */
export async function postBid(
  tableId: bigint,
  round: number,
  bid: SignedBid,
): Promise<{ ok: boolean; state: RelayState | null }> {
  if (!relayConfigured) return { ok: false, state: null };
  try {
    const res = await fetch(`${base}/bids`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tableId: tableId.toString(), round, bid }),
    });
    const state = parse(await res.json().catch(() => null));
    return { ok: res.ok, state };
  } catch {
    return { ok: false, state: null };
  }
}
