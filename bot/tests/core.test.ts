import { describe, expect, it } from "vitest";
import {
  botInput,
  nextAction,
  Status,
  syncHistory,
  type TableView,
  type TrackedTable,
} from "../src/core";

const BOT = "0x00000000000000000000000000000000000000b0" as const;
const ME = "0x00000000000000000000000000000000000000a1" as const;
const OTHER = "0x00000000000000000000000000000000000000c2" as const;
const ZERO = "0x0000000000000000000000000000000000000000" as const;
const H = `0x${"00".repeat(32)}` as const;

function table(p: Partial<TableView> = {}): TableView {
  return {
    players: [ME, BOT],
    status: Status.Active,
    statusSince: 1000n,
    stakePreset: 10,
    lossLimit: 3,
    diceLeft: [5, 5],
    round: 1,
    starter: 0,
    turn: 1,
    bidQty: 2,
    bidFace: 4,
    bidder: 0,
    deadline: 1600n,
    challenger: 0,
    countHandle: H,
    winner: ZERO,
    settled: false,
    stakeOkHandles: [H, H],
    invitee: BOT,
    bidSeq: 1,
    ...p,
  };
}

function tracked(p: Partial<TrackedTable> = {}): TrackedTable {
  return {
    id: 1n,
    creator: ME,
    diceRound: 1,
    ownDice: [1, 4, 4, 6, 2],
    history: [],
    historyRound: 1,
    thinkKey: "1:2:4",
    thinkUntil: 1005,
    ...p,
  };
}

const ctx = (p: Partial<Parameters<typeof nextAction>[2]> = {}) => ({
  bot: BOT,
  now: 1010,
  busyCreators: new Set<string>(),
  canStake: true,
  ...p,
});

describe("nextAction (research R4)", () => {
  it("joins its own private table when eligible", () => {
    const t = table({ status: Status.Waiting, players: [ME, ZERO] });
    expect(nextAction(t, null, ctx())).toEqual({ kind: "join" });
  });

  it("ignores a table that invites someone else, and open tables", () => {
    expect(nextAction(table({ status: Status.Waiting, players: [ME, ZERO], invitee: OTHER }), null, ctx())).toBeNull();
    expect(nextAction(table({ status: Status.Waiting, players: [ME, ZERO], invitee: ZERO }), null, ctx())).toBeNull();
  });

  it("FR-002: one active table per player", () => {
    const t = table({ status: Status.Waiting, players: [ME, ZERO] });
    expect(nextAction(t, null, ctx({ busyCreators: new Set([ME.toLowerCase()]) }))).toBeNull();
  });

  it("drops an invitation older than 5 minutes instead of joining it", () => {
    const t = table({ status: Status.Waiting, players: [ME, ZERO], statusSince: 1000n });
    expect(nextAction(t, null, ctx({ now: 1300 }))).toEqual({ kind: "join" });
    expect(nextAction(t, null, ctx({ now: 1301 }))).toEqual({ kind: "drop" });
  });

  it("does not join without stake tokens", () => {
    const t = table({ status: Status.Waiting, players: [ME, ZERO] });
    expect(nextAction(t, null, ctx({ canStake: false }))).toBeNull();
  });

  it("Funding: confirms stakes at once (the player's client no longer does it)", () => {
    const t = table({ status: Status.Funding, statusSince: 1005n });
    expect(nextAction(t, tracked(), ctx({ now: 1005 }))).toEqual({ kind: "confirmStakes" });
  });

  it("Revealing, the bot's bid was challenged: resolves at once, or refutes a stale challenge", () => {
    const t = table({ status: Status.Revealing, statusSince: 1005n, bidder: 1 });
    expect(nextAction(t, tracked(), ctx({ now: 1005 }))).toEqual({ kind: "resolve" });
    expect(nextAction(t, tracked(), ctx({ now: 1005, canRefute: true }))).toEqual({ kind: "refute" });
  });

  it("Revealing, the bot challenged: leaves the refute window to the player, then resolves", () => {
    const t = table({ status: Status.Revealing, statusSince: 1005n, bidder: 0 });
    expect(nextAction(t, tracked(), ctx({ now: 1030 }))).toBeNull();
    expect(nextAction(t, tracked(), ctx({ now: 1005 + 70 }))).toEqual({ kind: "resolve" });
  });

  it("bids signed off-chain decide whose turn it is", () => {
    const ready = tracked({ ownDice: [1, 2, 3, 4, 5], diceRound: 1 });
    // the chain says the bot's turn, but the bot already answered off-chain
    expect(nextAction(table({ turn: 1 }), ready, ctx({ turn: 0 }))).toBeNull();
    // the chain says the player's turn, but the player already bid off-chain
    expect(nextAction(table({ turn: 0 }), ready, ctx({ turn: 1 }))).toEqual({ kind: "move" });
  });

  it("posts its unanswered bid when due, and claims only on the chain's clock", () => {
    const ready = tracked({ ownDice: [1, 2, 3, 4, 5], diceRound: 1 });
    expect(nextAction(table({ turn: 1 }), ready, ctx({ turn: 0, postDue: true }))).toEqual({ kind: "post" });
    // the chain's clock is still the bot's own: no claim, however late
    expect(nextAction(table({ turn: 1, deadline: 1600n }), ready, ctx({ turn: 0, now: 5000 }))).toBeNull();
    expect(nextAction(table({ turn: 0, deadline: 1600n }), ready, ctx({ turn: 0, now: 5000 }))).toEqual({
      kind: "claimTimeout",
    });
  });

  it("decrypts its own dice once per round, even while the player moves", () => {
    expect(nextAction(table({ round: 2 }), tracked(), ctx())).toEqual({ kind: "decryptOwnDice" });
    expect(nextAction(table({ round: 2, turn: 0 }), tracked(), ctx())).toEqual({ kind: "decryptOwnDice" });
    expect(nextAction(table(), tracked({ ownDice: null }), ctx())).toEqual({ kind: "decryptOwnDice" });
  });

  it("moves at once when its dice are known (no thinking pause)", () => {
    expect(nextAction(table(), tracked({ thinkKey: null, thinkUntil: null }), ctx())).toEqual({ kind: "move" });
  });

  it("works when the bot is player 0", () => {
    const t = table({ players: [BOT, ME], turn: 0 });
    expect(nextAction(t, tracked(), ctx())).toEqual({ kind: "move" });
  });

  it("claims the win when the player's move deadline has passed", () => {
    const t = table({ turn: 0, deadline: 1600n });
    expect(nextAction(t, tracked(), ctx({ now: 1600 }))).toBeNull();
    expect(nextAction(t, tracked(), ctx({ now: 1616 }))).toEqual({ kind: "claimTimeout" });
  });

  it("drops finished and cancelled tables", () => {
    expect(nextAction(table({ status: Status.Finished }), tracked(), ctx())).toEqual({ kind: "drop" });
    expect(nextAction(table({ status: Status.Cancelled }), tracked(), ctx())).toEqual({ kind: "drop" });
  });
});

describe("round history and BotInput", () => {
  it("records each new bid once, with who made it, and resets on a new round", () => {
    let tr = tracked({ history: [], historyRound: 1 });
    tr = syncHistory(tr, table({ bidQty: 2, bidFace: 4, bidder: 0 }), 1);
    tr = syncHistory(tr, table({ bidQty: 2, bidFace: 4, bidder: 0 }), 1);
    tr = syncHistory(tr, table({ bidQty: 3, bidFace: 4, bidder: 1 }), 1);
    expect(tr.history).toEqual([
      { by: "opponent", bid: { quantity: 2, face: 4 } },
      { by: "bot", bid: { quantity: 3, face: 4 } },
    ]);
    tr = syncHistory(tr, table({ round: 2, bidQty: 0, bidFace: 0 }), 1);
    expect(tr.history).toEqual([]);
    expect(tr.historyRound).toBe(2);
  });

  it("builds BotInput from the bot's own dice and public state only", () => {
    const input = botInput(table({ diceLeft: [4, 3] }), tracked({ ownDice: [2, 2, 5] }), 1);
    expect(input).toEqual({
      ownDice: [2, 2, 5],
      opponentDiceCount: 4,
      lossLimit: 3,
      myLostCount: 2,
      opponentLostCount: 1,
      history: [],
    });
  });
});
