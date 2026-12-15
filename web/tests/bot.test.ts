import { describe, expect, it } from "vitest";
import { decide, probabilityTrue } from "@/bot/brain";
import { noviceMove } from "@/bot/novice";
import { BOT_INPUT_KEYS, type BotInput, type BotParams } from "@/bot/types";
import { isRaise, isValidBid } from "@/game/rules";
import { rollDice, seededBytes, seededRng } from "@/practice/random";
import type { Bid, BidFace } from "@/game-screen/types";

const PARAMS: BotParams = { threshold: 0.4, noise: 0.1, bluffRate: 1 / 6, readStrength: 0.5 };

function input(over: Partial<BotInput>): BotInput {
  return {
    ownDice: [2, 3, 4, 5, 6],
    opponentDiceCount: 5,
    lossLimit: 3,
    myLostCount: 0,
    opponentLostCount: 0,
    history: [],
    ...over,
  };
}

function binomTail(n: number, need: number, p: number): number {
  let sum = 0;
  for (let k = need; k <= n; k++) {
    let c = 1;
    for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
    sum += c * p ** k * (1 - p) ** (n - k);
  }
  return sum;
}

describe("bot brain", () => {
  it("BotInput has exactly the documented keys, none for the opponent's dice", () => {
    expect(Object.keys(input({})).sort()).toEqual([...BOT_INPUT_KEYS].sort());
    expect(BOT_INPUT_KEYS.some((k) => /opponentDice$|theirDice|otherDice/.test(k))).toBe(false);
  });

  it("probabilityTrue is the binomial tail over the unknown dice", () => {
    // Own: two 4s and a wild one = 3 matches. Bid 5×4 needs 2 of 5 unknown dice.
    expect(probabilityTrue({ quantity: 5, face: 4 }, [4, 4, 1, 2, 6], 5, 1 / 3)).toBeCloseTo(
      binomTail(5, 2, 1 / 3),
      12,
    );
    expect(probabilityTrue({ quantity: 3, face: 4 }, [4, 4, 1, 2, 6], 5, 1 / 3)).toBe(1);
    expect(probabilityTrue({ quantity: 9, face: 4 }, [4, 4, 1, 2, 6], 5, 1 / 3)).toBe(0);
    expect(probabilityTrue({ quantity: 1, face: 2 }, [], 1, 0.5)).toBeCloseTo(0.5, 12);
  });

  it("decide always returns a legal move (10 000 random states)", () => {
    const rng = seededRng(7);
    const bytes = seededBytes(8);
    for (let i = 0; i < 10_000; i++) {
      const own = rollDice(1 + Math.floor(rng() * 5), bytes);
      const opp = 1 + Math.floor(rng() * 5);
      const total = own.length + opp;
      let history: BotInput["history"] = [];
      if (rng() < 0.8) {
        const quantity = 1 + Math.floor(rng() * total);
        const face = (2 + Math.floor(rng() * 5)) as BidFace;
        history = [{ by: "opponent", bid: { quantity, face } }];
      }
      const move = decide(input({ ownDice: own, opponentDiceCount: opp, history }), PARAMS, rng);
      const current: Bid | null = history.at(-1)?.bid ?? null;
      if (move.kind === "challenge") {
        expect(current).not.toBeNull();
      } else {
        expect(isValidBid(move.bid, total)).toBe(true);
        expect(isRaise(current, move.bid)).toBe(true);
      }
    }
  });

  it("is reproducible with the same input, params and RNG", () => {
    const i = input({ history: [{ by: "opponent", bid: { quantity: 3, face: 5 } }] });
    const a = Array.from({ length: 50 }, (_, k) => decide(i, PARAMS, seededRng(k)));
    const b = Array.from({ length: 50 }, (_, k) => decide(i, PARAMS, seededRng(k)));
    expect(a).toEqual(b);
  });

  it("challenges an impossible bid and never challenges a certain one", () => {
    const rng = seededRng(3);
    const impossible = input({
      history: [{ by: "opponent", bid: { quantity: 10, face: 6 } }],
      ownDice: [2, 3, 4, 5, 2],
    });
    const certain = input({
      history: [{ by: "opponent", bid: { quantity: 2, face: 3 } }],
      ownDice: [3, 3, 1, 5, 2],
    });
    for (let k = 0; k < 200; k++) {
      expect(decide(impossible, PARAMS, rng).kind).toBe("challenge");
      expect(decide(certain, PARAMS, rng).kind).toBe("bid");
    }
  });
});

describe("reference novice (FR-013)", () => {
  it("bids its most common face (ones wild, ties to the higher face) with the smallest raise", () => {
    expect(noviceMove(input({ ownDice: [3, 3, 5, 5, 1] }))).toEqual({
      kind: "bid",
      bid: { quantity: 1, face: 5 },
    });
    expect(
      noviceMove(
        input({ ownDice: [4, 4, 4, 2, 6], history: [{ by: "opponent", bid: { quantity: 2, face: 5 } }] }),
      ),
    ).toEqual({ kind: "bid", bid: { quantity: 3, face: 4 } });
  });

  it("challenges when quantity > own matches + opponent dice / 2", () => {
    // Own matches for 6: one 6 + one wild = 2; opponent has 4 dice → limit 4.
    const own = [6, 1, 2, 3, 4] as const;
    expect(
      noviceMove(
        input({
          ownDice: [...own],
          opponentDiceCount: 4,
          history: [{ by: "opponent", bid: { quantity: 5, face: 6 } }],
        }),
      ).kind,
    ).toBe("challenge");
    expect(
      noviceMove(
        input({
          ownDice: [...own],
          opponentDiceCount: 4,
          history: [{ by: "opponent", bid: { quantity: 4, face: 6 } }],
        }),
      ).kind,
    ).toBe("bid");
  });
});
