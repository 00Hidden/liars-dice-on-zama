import { describe, expect, it } from "vitest";
import { toScreenProps, type OnchainSnapshot } from "@/game/onchain/toScreenProps";
import { Status, type TableView } from "@/game/onchain/types";
import type { Face } from "@/game-screen/types";

const ALICE = "0x00000000000000000000000000000000000000a1" as const;
const BOB = "0x00000000000000000000000000000000000000b0" as const;
const ZERO = "0x0000000000000000000000000000000000000000" as const;
const H0 = `0x${"0".repeat(64)}` as const;

function view(over: Partial<TableView>): TableView {
  return {
    players: [ALICE, BOB],
    status: Status.Active,
    statusSince: 0n,
    stakePreset: 10,
    lossLimit: 3,
    diceLeft: [5, 4],
    round: 2,
    starter: 0,
    turn: 0,
    bidQty: 0,
    bidFace: 0,
    bidder: 0,
    deadline: 1_000n,
    challenger: 0,
    countHandle: H0,
    winner: ZERO,
    settled: false,
    stakeOkHandles: [H0, H0],
    invitee: ZERO,
    bidSeq: 0,
    ...over,
  };
}

const noop = () => undefined;
const handlers = { onLook: noop, onBid: noop, onChallenge: noop, onFinishReveal: noop };
const dice5: Face[] = [2, 3, 3, 5, 1];

function snap(over: Partial<OnchainSnapshot>): OnchainSnapshot {
  return {
    view: view({}),
    me: ALICE,
    looked: true,
    myDice: { round: 2, dice: dice5 },
    decrypting: false,
    pendingTx: false,
    revealReady: false,
    lastResolved: null,
    showingResult: false,
    ...over,
  };
}

describe("toScreenProps", () => {
  it("Waiting and Funding map to waiting with no turn", () => {
    for (const status of [Status.Waiting, Status.Funding]) {
      const p = toScreenProps(
        snap({ view: view({ status, round: 0 }), looked: false, myDice: null }),
        handlers,
      );
      expect(p.phase).toBe("waiting");
      expect(p.turn).toBe("none");
      expect(p.deadline).toBeNull();
    }
  });

  it("first round before the throw is locked with no dice", () => {
    const p = toScreenProps(snap({ view: view({ round: 1 }), looked: false, myDice: null }), handlers);
    expect(p.phase).toBe("locked");
    expect(p.myDice).toBeNull();
  });

  it("while the player's dice are being decrypted the phase is rolling and pending", () => {
    const p = toScreenProps(snap({ myDice: null, decrypting: true }), handlers);
    expect(p.phase).toBe("rolling");
    expect(p.pending).toBe(true);
    expect(p.myDice).toBeNull();
  });

  it("dice of an older round are never shown", () => {
    const p = toScreenProps(snap({ myDice: { round: 1, dice: dice5 } }), handlers);
    expect(p.myDice).toBeNull();
  });

  it("own dice known → bidding, with myDice.length === myDiceCount", () => {
    const p = toScreenProps(snap({}), handlers);
    expect(p.phase).toBe("bidding");
    expect(p.myDice).toEqual(dice5);
    expect(p.myDice!.length).toBe(p.myDiceCount);
    expect(p.opponentDiceCount).toBe(4);
    expect(p.turn).toBe("me");
    expect(p.deadline).toBe(1000);
  });

  it("resolves 'me' for the second seat too", () => {
    const p = toScreenProps(
      snap({
        me: BOB,
        view: view({ turn: 0, bidQty: 2, bidFace: 4, bidder: 1 }),
        myDice: { round: 2, dice: [6, 6, 2, 1] },
      }),
      handlers,
    );
    expect(p.myDiceCount).toBe(4);
    expect(p.opponentDiceCount).toBe(5);
    expect(p.turn).toBe("opponent");
    expect(p.currentBid).toEqual({ quantity: 2, face: 4 });
    expect(p.lastBidder).toBe("me");
  });

  it("Revealing → revealing; canFinishReveal only when the public decryption is ready", () => {
    const v = view({ status: Status.Revealing, bidQty: 3, bidFace: 5, bidder: 1 });
    expect(toScreenProps(snap({ view: v }), handlers).phase).toBe("revealing");
    expect(toScreenProps(snap({ view: v }), handlers).canFinishReveal).toBe(false);
    expect(toScreenProps(snap({ view: v, revealReady: true }), handlers).canFinishReveal).toBe(true);
    expect(toScreenProps(snap({ view: v }), handlers).deadline).toBeNull();
  });

  it("a Resolved seen this session shows the round result with the loser from my side", () => {
    const lastResolved = {
      round: 1,
      count: 3,
      bidWasTrue: false,
      loser: 1 as const,
      bid: { quantity: 4, face: 2 as const },
    };
    const p = toScreenProps(snap({ lastResolved, showingResult: true }), handlers);
    expect(p.phase).toBe("roundResult");
    expect(p.roundResult).toEqual({
      count: 3,
      bid: { quantity: 4, face: 2 },
      bidWasTrue: false,
      loser: "opponent",
    });
  });

  it("Finished → finished with the winner from my side", () => {
    const p = toScreenProps(snap({ view: view({ status: Status.Finished, winner: BOB }) }), handlers);
    expect(p.phase).toBe("finished");
    expect(p.matchResult).toEqual({ winner: "opponent" });
    expect(p.turn).toBe("none");
  });

  it("shows the player's own bid at once while its transaction is pending", () => {
    const p = toScreenProps(
      snap({ pendingTx: true, optimistic: { kind: "bid", bid: { quantity: 2, face: 3 } } }),
      handlers,
    );
    expect(p.currentBid).toEqual({ quantity: 2, face: 3 });
    expect(p.lastBidder).toBe("me");
    expect(p.turn).toBe("opponent");
    expect(p.pending).toBe(true);
  });

  it("shows the player's own challenge at once as revealing", () => {
    const p = toScreenProps(
      snap({
        pendingTx: true,
        view: view({ bidQty: 2, bidFace: 4, bidder: 1 }),
        optimistic: { kind: "challenge" },
      }),
      handlers,
    );
    expect(p.phase).toBe("revealing");
    expect(p.canFinishReveal).toBe(false);
  });

  it("ignores a sent move once the chain has moved on (not our turn any more)", () => {
    const p = toScreenProps(
      snap({
        view: view({ turn: 1, bidQty: 2, bidFace: 3, bidder: 0 }),
        optimistic: { kind: "bid", bid: { quantity: 5, face: 6 } },
      }),
      handlers,
    );
    expect(p.currentBid).toEqual({ quantity: 2, face: 3 });
  });

  it("never carries a key for the opponent's dice", () => {
    const p = toScreenProps(snap({}), handlers);
    expect(Object.keys(p).filter((k) => /opponent/i.test(k))).toEqual(["opponentDiceCount"]);
  });
});
