import { describe, expect, it } from "vitest";
import { bidProblem, bidderOf, nextBid, position, type ChainBidState, type SignedBid } from "@/game/onchain/signedBids";

const chain = (over: Partial<ChainBidState> = {}): ChainBidState => ({
  round: 1,
  starter: 0,
  diceLeft: [5, 5],
  bidQty: 0,
  bidFace: 0,
  bidSeq: 0,
  ...over,
});
const sb = (seq: number, quantity: number, face: number, prevQuantity = 0, prevFace = 0): SignedBid => ({
  seq,
  quantity,
  face,
  prevQuantity,
  prevFace,
  signature: "0x",
});

describe("signed bids", () => {
  it("odd bids are the starter's", () => {
    expect(bidderOf(0, 1)).toBe(0);
    expect(bidderOf(0, 2)).toBe(1);
    expect(bidderOf(1, 1)).toBe(1);
    expect(bidderOf(1, 4)).toBe(0);
  });

  it("no bids: the starter moves", () => {
    const p = position(chain({ starter: 1 }), []);
    expect(p.latest).toBeNull();
    expect(p.turn).toBe(1);
  });

  it("relayed bids continue the round past the chain", () => {
    const p = position(chain(), [sb(1, 1, 2), sb(2, 2, 3, 1, 2)]);
    expect(p.latest).toEqual({ quantity: 2, face: 3, seq: 2, by: 1 });
    expect(p.latestSigned?.seq).toBe(2);
    expect(p.turn).toBe(0);
    expect(p.bids).toHaveLength(2);
  });

  it("a bid already on-chain needs no signature; older relayed bids are history", () => {
    const p = position(chain({ bidSeq: 2, bidQty: 2, bidFace: 3 }), [sb(1, 1, 2), sb(2, 2, 3, 1, 2)]);
    expect(p.latest?.seq).toBe(2);
    expect(p.latestSigned).toBeNull();
    expect(p.bids.map((b) => b.seq)).toEqual([1, 2]);
  });

  it("ignores a relayed bid that skips a number or is not higher", () => {
    expect(position(chain(), [sb(2, 2, 3)]).latest).toBeNull();
    const p = position(chain(), [sb(1, 3, 3), sb(2, 2, 3, 3, 3)]);
    expect(p.latest?.seq).toBe(1);
    expect(p.turn).toBe(1);
  });

  it("nextBid links to the latest bid, and bidProblem accepts it", () => {
    const t = chain();
    const p = position(t, [sb(1, 1, 2)]);
    const b = nextBid(p, 2, 2);
    expect(b).toEqual({ quantity: 2, face: 2, seq: 2, prevQuantity: 1, prevFace: 2 });
    expect(bidProblem(t, p, b)).toBeNull();
  });

  it("bidProblem names what is wrong", () => {
    const t = chain();
    const p = position(t, [sb(1, 2, 4)]);
    expect(bidProblem(t, p, { seq: 3, quantity: 3, face: 4, prevQuantity: 2, prevFace: 4 })).toBe("out-of-order");
    expect(bidProblem(t, p, { seq: 2, quantity: 3, face: 4, prevQuantity: 1, prevFace: 4 })).toBe("wrong-previous");
    expect(bidProblem(t, p, { seq: 2, quantity: 3, face: 7, prevQuantity: 2, prevFace: 4 })).toBe("bad-face");
    expect(bidProblem(t, p, { seq: 2, quantity: 11, face: 4, prevQuantity: 2, prevFace: 4 })).toBe("bad-quantity");
    expect(bidProblem(t, p, { seq: 2, quantity: 2, face: 3, prevQuantity: 2, prevFace: 4 })).toBe("not-higher");
  });
});
