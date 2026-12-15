import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { dieView, sceneModel } from "@/game-screen/scene3d/model";
import type { Face, GameScreenProps } from "@/game-screen/types";

// Spec 004 tests: with myDice = null no face value is ever drawn, and no code path reads or draws
// opponent dice values. The scene renders from sceneModel/dieView only, so these are tested as data.

const noop = () => undefined;
function props(over: Partial<GameScreenProps>): GameScreenProps {
  return {
    phase: "bidding",
    round: 1,
    myDiceCount: 5,
    opponentDiceCount: 4,
    lossLimit: 3,
    myDice: null,
    currentBid: null,
    lastBidder: null,
    turn: "me",
    pending: false,
    canFinishReveal: false,
    deadline: null,
    roundResult: null,
    matchResult: null,
    onLook: noop,
    onBid: noop,
    onChallenge: noop,
    onFinishReveal: noop,
    ...over,
  };
}

describe("scene model privacy", () => {
  it("draws no pip while myDice is null, in every phase", () => {
    for (const phase of [
      "waiting",
      "rolling",
      "locked",
      "bidding",
      "revealing",
      "roundResult",
      "finished",
    ] as const) {
      const p = props({ phase });
      for (let i = 0; i < 5; i++) {
        for (let top = 0; top < 6; top++) {
          const d = dieView(p, i, top);
          expect(d.labels).toBeNull();
          expect(d.pipCount).toBe(0);
          expect(d.highlight).toBe(false);
        }
      }
    }
  });

  it("shows exactly myDice[i] on the top face once the values are known", () => {
    const myDice: Face[] = [5, 2, 3, 1, 6];
    const p = props({ myDice });
    for (let i = 0; i < 5; i++) {
      for (let top = 0; top < 6; top++) {
        const d = dieView(p, i, top);
        expect(d.labels![top]).toBe(myDice[i]);
        expect(d.labels![top ^ 1]).toBe(7 - myDice[i]!);
        expect(d.pipCount).toBe(21);
      }
    }
  });

  it("stays blank while the top face is unknown", () => {
    const myDice: Face[] = [5, 2, 3, 1, 6];
    expect(dieView(props({ myDice }), 0, null).labels).toBeNull();
  });

  it("puts no die of the player on the lawn until the values are known", () => {
    for (const phase of ["waiting", "rolling", "locked", "bidding", "revealing", "roundResult"] as const) {
      expect(sceneModel(props({ phase })).diceCount).toBe(0);
    }
    expect(sceneModel(props({ myDice: [1, 2, 3], myDiceCount: 5 })).diceCount).toBe(0);
    expect(sceneModel(props({ myDice: [5, 2, 3, 1, 6] })).diceCount).toBe(5);
  });

  it("shows blank dice when myDice does not match myDiceCount", () => {
    const p = props({ myDice: [1, 2, 3], myDiceCount: 5 });
    for (let i = 0; i < 5; i++) expect(dieView(p, i, 0).labels).toBeNull();
  });

  it("highlights only own dice matching the bid face or showing 1, and only in the round result", () => {
    const myDice: Face[] = [5, 2, 3, 1, 5];
    const bid = { quantity: 3, face: 5 as const };
    const result = { count: 4, bid, bidWasTrue: true, loser: "opponent" as const };
    const p = props({ myDice, phase: "roundResult", roundResult: result, currentBid: bid });
    expect([0, 1, 2, 3, 4].map((i) => dieView(p, i, 0).highlight)).toEqual([true, false, false, true, true]);
    const q = props({ myDice, phase: "bidding", currentBid: bid });
    expect([0, 1, 2, 3, 4].some((i) => dieView(q, i, 0).highlight)).toBe(false);
  });

  it("offers the throw button only when no decryption is already on its way", () => {
    expect(sceneModel(props({ phase: "locked" })).canLook).toBe(true);
    expect(sceneModel(props({ phase: "locked", pending: true })).canLook).toBe(false);
    expect(sceneModel(props({ phase: "bidding" })).canLook).toBe(false);
  });

  it("the scene model holds the opponent only as a silhouette count", () => {
    const m = sceneModel(props({ opponentDiceCount: 3, myDice: [1, 2, 3, 4, 5] }));
    expect(Object.keys(m).sort()).toEqual(["canLook", "diceCount", "resultText", "silhouettes", "view"]);
    expect(m.silhouettes).toBe(3);
    expect(m.diceCount).toBe(5);
    expect(typeof m.silhouettes).toBe("number");
  });
});

describe("source tree privacy", () => {
  const root = path.resolve(__dirname, "../src");
  const files: string[] = [];
  (function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name)) files.push(full);
    }
  })(root);

  it("never names opponent dice as anything but a count", () => {
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      const bad = text.match(/opponentDice(?!Count)\w*/gi) ?? [];
      expect(bad, f).toEqual([]);
      expect(/localStorage|sessionStorage|indexedDB/.test(text), `${f} uses browser storage`).toBe(false);
      expect(/console\.(log|info|debug)\(/.test(text), `${f} logs to the console`).toBe(false);
    }
  });

  it("the demo driver creates no per-die value for the opponent", () => {
    const text = readFileSync(path.join(root, "game-screen/demo/DemoDriver.tsx"), "utf8");
    // The only opponent-derived number is one random integer bounded by the opponent's dice count.
    expect(text.match(/Math\.random\(\)/g)?.length).toBe(1);
    expect(text).toContain("Math.floor(Math.random() * (p.oppCount + 1))");
    expect(/opp(onent)?(Values|Faces|Dice\b)/i.test(text)).toBe(false);
  });
});
