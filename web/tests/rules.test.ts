import { describe, expect, it } from "vitest";
import {
  canChallenge,
  challengeLoser,
  countMatches,
  isMatchOver,
  isRaise,
  isValidBid,
  legalRaises,
} from "@/game/rules";
import type { Bid, BidFace, Face } from "@/game-screen/types";

// Rules of docs/game-rules.md, mirrored from the contract's rule tests.
describe("rules", () => {
  it("allows faces 2..6 only", () => {
    for (const face of [2, 3, 4, 5, 6])
      expect(isValidBid({ quantity: 1, face: face as BidFace }, 10)).toBe(true);
    expect(isValidBid({ quantity: 1, face: 1 as BidFace }, 10)).toBe(false);
    expect(isValidBid({ quantity: 1, face: 7 as BidFace }, 10)).toBe(false);
  });

  it("allows quantity 1..total dice", () => {
    expect(isValidBid({ quantity: 0, face: 3 }, 10)).toBe(false);
    expect(isValidBid({ quantity: 10, face: 3 }, 10)).toBe(true);
    expect(isValidBid({ quantity: 11, face: 3 }, 10)).toBe(false);
    expect(isValidBid({ quantity: 1.5, face: 3 }, 10)).toBe(false);
  });

  it("a raise is more dice of any face, or the same quantity with a higher face", () => {
    const prev: Bid = { quantity: 3, face: 4 };
    expect(isRaise(null, { quantity: 1, face: 2 })).toBe(true);
    expect(isRaise(prev, { quantity: 4, face: 2 })).toBe(true);
    expect(isRaise(prev, { quantity: 3, face: 5 })).toBe(true);
    expect(isRaise(prev, { quantity: 3, face: 4 })).toBe(false);
    expect(isRaise(prev, { quantity: 3, face: 3 })).toBe(false);
    expect(isRaise(prev, { quantity: 2, face: 6 })).toBe(false);
  });

  it("lists exactly the legal raises", () => {
    const raises = legalRaises({ quantity: 9, face: 5 }, 10);
    expect(raises).toEqual([
      { quantity: 9, face: 6 },
      { quantity: 10, face: 2 },
      { quantity: 10, face: 3 },
      { quantity: 10, face: 4 },
      { quantity: 10, face: 5 },
      { quantity: 10, face: 6 },
    ]);
    expect(legalRaises(null, 2)).toHaveLength(10);
    expect(legalRaises({ quantity: 2, face: 6 }, 2)).toEqual([]);
  });

  it("allows a challenge only after a bid", () => {
    expect(canChallenge(null)).toBe(false);
    expect(canChallenge({ quantity: 1, face: 2 })).toBe(true);
  });

  it("counts the face and wild ones", () => {
    const dice: Face[] = [1, 3, 3, 5, 1];
    expect(countMatches(dice, 3)).toBe(4);
    expect(countMatches(dice, 5)).toBe(3);
    expect(countMatches(dice, 6)).toBe(2);
    expect(countMatches([], 2)).toBe(0);
  });

  it("a true bid costs the challenger a die, a false one the bidder", () => {
    expect(challengeLoser(4, { quantity: 4, face: 3 })).toBe("challenger");
    expect(challengeLoser(5, { quantity: 4, face: 3 })).toBe("challenger");
    expect(challengeLoser(3, { quantity: 4, face: 3 })).toBe("bidder");
  });

  it("ends the match when a side has lost lossLimit dice", () => {
    expect(isMatchOver(2, 3)).toBe(false);
    expect(isMatchOver(3, 3)).toBe(true);
    expect(isMatchOver(4, 5)).toBe(false);
    expect(isMatchOver(5, 5)).toBe(true);
  });
});
