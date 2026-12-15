// Bids signed off-chain (EIP-712 `Bid`), shared by the web app and the bot service. Players exchange
// signed bids through a relay, so a bid needs no transaction; only a challenge goes on-chain, carrying
// the opponent's signed bid. Bids are public information: nothing here touches dice.
import type { Address, Hex } from "viem";

export type SignedBid = {
  quantity: number;
  face: number;
  /** Number of the bid within the round, from 1. Odd bids are the round starter's. */
  seq: number;
  /** The bid this one answers (0, 0 for the first bid of a round). */
  prevQuantity: number;
  prevFace: number;
  signature: Hex;
};

export const BID_TYPES = {
  Bid: [
    { name: "tableId", type: "uint256" },
    { name: "round", type: "uint32" },
    { name: "seq", type: "uint32" },
    { name: "quantity", type: "uint8" },
    { name: "face", type: "uint8" },
    { name: "prevQuantity", type: "uint8" },
    { name: "prevFace", type: "uint8" },
  ],
} as const;

export function bidDomain(chainId: number, game: Address) {
  return { name: "LiarsDice", version: "1", chainId, verifyingContract: game } as const;
}

export function bidMessage(tableId: bigint, round: number, b: Omit<SignedBid, "signature">) {
  return {
    tableId,
    round,
    seq: b.seq,
    quantity: b.quantity,
    face: b.face,
    prevQuantity: b.prevQuantity,
    prevFace: b.prevFace,
  } as const;
}

/** The on-chain view this module needs. */
export type ChainBidState = {
  round: number;
  starter: number;
  diceLeft: readonly [number, number];
  bidQty: number;
  bidFace: number;
  bidSeq: number;
};

export function bidderOf(starter: number, seq: number): 0 | 1 {
  return (seq % 2 === 1 ? starter : 1 - starter) as 0 | 1;
}

export function isHigher(prevQty: number, prevFace: number, qty: number, face: number): boolean {
  return qty > prevQty || (qty === prevQty && face > prevFace);
}

export type Position = {
  /** Latest bid of the round, on-chain or off-chain; null before the first bid. */
  latest: { quantity: number; face: number; seq: number; by: 0 | 1 } | null;
  /** The signed form of `latest` when the chain does not have it yet. */
  latestSigned: SignedBid | null;
  /** Who moves next. */
  turn: 0 | 1;
  /** Every known bid of the round, oldest first. */
  bids: { quantity: number; face: number; seq: number; by: 0 | 1 }[];
};

/**
 * Merges the chain's bid with the relayed signed bids of the same round. Relayed bids at or below
 * the chain's bid number are history; those above it continue the round.
 */
export function position(t: ChainBidState, relayed: readonly SignedBid[]): Position {
  const bids: Position["bids"] = [];
  const sorted = [...relayed].sort((a, b) => a.seq - b.seq);
  for (const b of sorted) {
    if (b.seq < t.bidSeq)
      bids.push({ quantity: b.quantity, face: b.face, seq: b.seq, by: bidderOf(t.starter, b.seq) });
  }
  if (t.bidSeq > 0)
    bids.push({ quantity: t.bidQty, face: t.bidFace, seq: t.bidSeq, by: bidderOf(t.starter, t.bidSeq) });
  let latestSigned: SignedBid | null = null;
  for (const b of sorted) {
    if (b.seq <= t.bidSeq) continue;
    const last = bids.at(-1);
    // Only a bid that directly continues what is known counts; anything else is ignored.
    if (b.seq !== (last?.seq ?? 0) + 1) continue;
    if (last && !isHigher(last.quantity, last.face, b.quantity, b.face)) continue;
    bids.push({ quantity: b.quantity, face: b.face, seq: b.seq, by: bidderOf(t.starter, b.seq) });
    latestSigned = b;
  }
  const latest = bids.at(-1) ?? null;
  return { latest, latestSigned, turn: bidderOf(t.starter, (latest?.seq ?? 0) + 1), bids };
}

/** Why a new bid cannot follow the position, or null when it can. */
export function bidProblem(t: ChainBidState, pos: Position, b: Omit<SignedBid, "signature">): string | null {
  const last = pos.latest;
  if (b.seq !== (last?.seq ?? 0) + 1) return "out-of-order";
  if (b.prevQuantity !== (last?.quantity ?? 0) || b.prevFace !== (last?.face ?? 0)) return "wrong-previous";
  if (!Number.isInteger(b.face) || b.face < 2 || b.face > 6) return "bad-face";
  if (!Number.isInteger(b.quantity) || b.quantity < 1 || b.quantity > t.diceLeft[0] + t.diceLeft[1])
    return "bad-quantity";
  if (last && !isHigher(last.quantity, last.face, b.quantity, b.face)) return "not-higher";
  return null;
}

/** The unsigned bid that follows the position. */
export function nextBid(pos: Position, quantity: number, face: number): Omit<SignedBid, "signature"> {
  return {
    quantity,
    face,
    seq: (pos.latest?.seq ?? 0) + 1,
    prevQuantity: pos.latest?.quantity ?? 0,
    prevFace: pos.latest?.face ?? 0,
  };
}

/** The tuple `challengeSigned`, `bidSigned` and `refute` take. */
export function toCall(b: SignedBid) {
  return {
    quantity: b.quantity,
    face: b.face,
    seq: b.seq,
    prevQuantity: b.prevQuantity,
    prevFace: b.prevFace,
    signature: b.signature,
  } as const;
}
