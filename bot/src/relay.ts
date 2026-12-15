// Relay for bids signed off-chain (web/src/game/onchain/signedBids.ts). It stores, per table and
// round, the signed bids the two players exchange, and hands them out to anyone who asks: bids are
// public. A bid is kept only if its signature is the right player's and it directly follows the
// position (chain bid + bids already kept). Memory only: after a restart the clients send again
// what they hold.
import { verifyTypedData, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import {
  BID_TYPES,
  bidDomain,
  bidMessage,
  bidProblem,
  bidderOf,
  position,
  type Position,
  type SignedBid,
} from "@/game/onchain/signedBids";
import { gameAddress } from "./config";
import { Status, type TableView } from "./core";

const MAX_TABLES = 500;
const domain = bidDomain(sepolia.id, gameAddress);

export type SubmitResult = { ok: true } | { ok: false; reason: string };

export function makeRelay(readTable: (id: bigint) => Promise<TableView>) {
  /** `${tableId}:${round}` → bids by number. */
  const store = new Map<string, Map<number, SignedBid>>();
  const key = (id: bigint, round: number) => `${id}:${round}`;

  function list(id: bigint, round: number): SignedBid[] {
    const m = store.get(key(id, round));
    return m ? [...m.values()].sort((a, b) => a.seq - b.seq) : [];
  }

  function positionOf(id: bigint, t: TableView): Position {
    return position({ ...t, round: Number(t.round), bidSeq: Number(t.bidSeq) }, list(id, Number(t.round)));
  }

  function keep(id: bigint, round: number, b: SignedBid): void {
    const k = key(id, round);
    let m = store.get(k);
    if (!m) {
      if (store.size >= MAX_TABLES) store.delete(store.keys().next().value as string);
      m = new Map();
      store.set(k, m);
    }
    if (!m.has(b.seq)) m.set(b.seq, b);
  }

  /** Checks and keeps one bid. `t` is the table as the chain has it now. */
  async function submit(id: bigint, round: number, b: SignedBid, t?: TableView): Promise<SubmitResult> {
    const table = t ?? (await readTable(id));
    if (table.status !== Status.Active) return { ok: false, reason: "not-active" };
    if (Number(table.round) !== round) return { ok: false, reason: "wrong-round" };
    const have = store.get(key(id, round))?.get(b.seq);
    if (have) return have.signature === b.signature ? { ok: true } : { ok: false, reason: "already-have-another" };
    if (b.seq <= Number(table.bidSeq)) return { ok: true }; // the chain is already past it
    const chainState = { ...table, round, bidSeq: Number(table.bidSeq) };
    const problem = bidProblem(chainState, positionOf(id, table), b);
    if (problem) return { ok: false, reason: problem };
    const signer = table.players[bidderOf(table.starter, b.seq)] as Address;
    const valid = await verifyTypedData({
      address: signer,
      domain,
      types: BID_TYPES,
      primaryType: "Bid",
      message: bidMessage(id, round, b),
      signature: b.signature,
    }).catch(() => false);
    if (!valid) return { ok: false, reason: "bad-signature" };
    keep(id, round, b);
    return { ok: true };
  }

  return { list, positionOf, keep, submit, domain };
}

export type Relay = ReturnType<typeof makeRelay>;

/** Parses the body of POST /bids. Returns null when it is not a well-formed bid. */
export function parseSubmission(raw: string): { tableId: bigint; round: number; bid: SignedBid } | null {
  try {
    const o = JSON.parse(raw) as { tableId?: unknown; round?: unknown; bid?: Record<string, unknown> };
    const b = o.bid;
    if (typeof o.tableId !== "string" || !/^\d{1,12}$/.test(o.tableId) || !b) return null;
    const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1_000_000 ? v : null);
    const round = n(o.round);
    const quantity = n(b.quantity);
    const face = n(b.face);
    const seq = n(b.seq);
    const prevQuantity = n(b.prevQuantity);
    const prevFace = n(b.prevFace);
    if (round === null || quantity === null || face === null || seq === null || prevQuantity === null || prevFace === null)
      return null;
    if (typeof b.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(b.signature)) return null;
    return {
      tableId: BigInt(o.tableId),
      round,
      bid: { quantity, face, seq, prevQuantity, prevFace, signature: b.signature as Hex },
    };
  } catch {
    return null;
  }
}
