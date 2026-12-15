import { describe, expect, it } from "vitest";
import {
  applyBid,
  applyChallenge,
  botInput,
  newMatch,
  nextRound,
  playerView,
  type PracticeState,
} from "@/practice/engine";
import { rollDie, seededBytes, seededRng, type ByteSource } from "@/practice/random";
import { legalRaises } from "@/game/rules";
import { BOT_INPUT_KEYS } from "@/bot/types";
import type { Face } from "@/game-screen/types";

/** A byte source that replays the given bytes, then repeats the last one. */
function replay(bytes: number[]): ByteSource {
  let i = 0;
  return (n) => Uint8Array.from({ length: n }, () => bytes[Math.min(i++, bytes.length - 1)] ?? 0);
}

describe("practice engine", () => {
  it("rolls fair dice: bytes 252..255 are redrawn", () => {
    expect(rollDie(replay([252, 253, 254, 255, 0]))).toBe(1);
    expect(rollDie(replay([5]))).toBe(6);
    expect(rollDie(replay([251]))).toBe(6);
    const bytes = seededBytes(1);
    const seen = new Set<Face>();
    for (let i = 0; i < 600; i++) seen.add(rollDie(bytes));
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("starts a short match: 5 dice each, the player bids first, no bid yet", () => {
    const s = newMatch(seededBytes(2));
    expect(s.lossLimit).toBe(3);
    expect(s.hands[0]).toHaveLength(5);
    expect(s.hands[1]).toHaveLength(5);
    expect(s.round).toBe(1);
    expect(s.turn).toBe(0);
    expect(s.bid).toBeNull();
    expect(s.phase).toBe("bidding");
  });

  it("the player's view carries only a count for the bot", () => {
    const s = newMatch(seededBytes(3));
    const v = playerView(s);
    expect(v.myDice).toEqual(s.hands[0]);
    expect(v.botDiceCount).toBe(5);
    expect(JSON.stringify(v)).not.toContain("hands");
    expect(Object.keys(v)).not.toContain("botDice");
  });

  it("the bot's input has exactly the documented keys and only its own dice", () => {
    const s = applyBid(newMatch(seededBytes(4)), 0, { quantity: 2, face: 3 });
    const input = botInput(s);
    expect(Object.keys(input).sort()).toEqual([...BOT_INPUT_KEYS].sort());
    expect(input.ownDice).toEqual(s.hands[1]);
    expect(input.opponentDiceCount).toBe(5);
    expect(input.history).toEqual([{ by: "opponent", bid: { quantity: 2, face: 3 } }]);
  });

  it("enforces turn, raise order and challenge only after a bid", () => {
    const s = newMatch(seededBytes(5));
    expect(() => applyBid(s, 1, { quantity: 1, face: 2 })).toThrow(/turn/);
    expect(() => applyChallenge(s, 0)).toThrow(/bid/);
    const s1 = applyBid(s, 0, { quantity: 3, face: 4 });
    expect(s1.turn).toBe(1);
    expect(() => applyBid(s1, 1, { quantity: 3, face: 4 })).toThrow(/raise/);
    expect(() => applyBid(s1, 1, { quantity: 11, face: 6 })).toThrow(/invalid/);
    expect(applyBid(s1, 1, { quantity: 3, face: 5 }).turn).toBe(0);
  });

  it("a challenge counts wild ones, takes a die from the loser, and the loser starts next", () => {
    // Player: 1,1,3,3,3 ; bot: 2,2,4,5,6 (bytes are face - 1).
    const s = newMatch(replay([0, 0, 2, 2, 2, 1, 1, 3, 4, 5]));
    expect(s.hands).toEqual([
      [1, 1, 3, 3, 3],
      [2, 2, 4, 5, 6],
    ]);
    const bid = applyBid(s, 0, { quantity: 6, face: 3 }); // true count is 5 → false bid
    const res = applyChallenge(bid, 1);
    expect(res.phase).toBe("roundResult");
    expect(res.lastResult).toEqual({ count: 5, bid: { quantity: 6, face: 3 }, bidWasTrue: false, loser: 0 });
    expect(res.diceLeft).toEqual([4, 5]);
    const next = nextRound(res, seededBytes(9));
    expect(next.round).toBe(2);
    expect(next.turn).toBe(0);
    expect(next.hands[0]).toHaveLength(4);
    expect(next.bid).toBeNull();
    expect(next.history).toEqual([]);
  });

  it("ends the match after 3 lost dice", () => {
    let s: PracticeState = newMatch(seededBytes(11));
    for (let i = 0; i < 3; i++) {
      // The player always makes an impossible bid and the bot challenges it.
      const total = s.diceLeft[0] + s.diceLeft[1];
      s = applyChallenge(applyBid(s, 0, { quantity: total, face: 6 }), 1);
      if (s.phase !== "finished") s = nextRound(s, seededBytes(20 + i));
    }
    // An all-6 table is possible but vanishingly unlikely with these seeds; check the outcome holds.
    expect(s.phase).toBe("finished");
    expect(s.winner).toBe(1);
    expect(s.lost).toEqual([3, 0]);
  });

  it("1 000 random legal matches never reach an illegal state", () => {
    const rng = seededRng(42);
    for (let m = 0; m < 1000; m++) {
      let s = newMatch(seededBytes(1000 + m));
      for (let step = 0; step < 500 && s.phase !== "finished"; step++) {
        if (s.phase === "roundResult") {
          s = nextRound(s, seededBytes(m * 1000 + step));
          continue;
        }
        const seat = s.turn;
        const total = s.diceLeft[0] + s.diceLeft[1];
        const raises = legalRaises(s.bid, total);
        if (s.bid !== null && (raises.length === 0 || rng() < 0.3)) {
          s = applyChallenge(s, seat);
        } else {
          s = applyBid(s, seat, raises[Math.floor(rng() * Math.min(raises.length, 8))]!);
        }
        // The finished round's hands stay until nextRound rolls the remaining dice.
        if (s.phase === "bidding") {
          expect(s.hands[0]).toHaveLength(s.diceLeft[0]);
          expect(s.hands[1]).toHaveLength(s.diceLeft[1]);
        }
        expect(s.lost[0] + s.diceLeft[0]).toBe(5);
      }
      expect(s.phase).toBe("finished");
      expect(Math.max(s.lost[0], s.lost[1])).toBe(3);
    }
  });
});
