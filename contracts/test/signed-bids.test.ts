import { expect } from "chai";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { ethers, fhevm } from "hardhat";
import type { LiarsDice } from "../types";
import { createAndJoin, deployGame, fund, getSigners, passRefuteWindow, PRESET, SHORT, Signers, STATUS } from "./helpers";

// Bids signed off-chain (EIP-712): bidding needs no transaction. Only a challenge goes on-chain,
// carrying the opponent's signed bid. A challenger who had already answered that bid is refuted.

type Bid = { quantity: number; face: number; seq: number; prevQuantity: number; prevFace: number };
const TYPES = {
  Bid: [
    { name: "tableId", type: "uint256" },
    { name: "round", type: "uint32" },
    { name: "seq", type: "uint32" },
    { name: "quantity", type: "uint8" },
    { name: "face", type: "uint8" },
    { name: "prevQuantity", type: "uint8" },
    { name: "prevFace", type: "uint8" },
  ],
};

describe("signed off-chain bids", function () {
  let s: Signers;
  let game: LiarsDice;
  let gameAddress: string;
  let id: bigint;

  async function sign(signer: HardhatEthersSigner, b: Bid, round = 1, tableId = id) {
    const { chainId } = await ethers.provider.getNetwork();
    const domain = { name: "LiarsDice", version: "1", chainId, verifyingContract: gameAddress };
    const signature = await signer.signTypedData(domain, TYPES, { tableId, round, ...b });
    return { ...b, signature };
  }
  const first: Bid = { quantity: 1, face: 2, seq: 1, prevQuantity: 0, prevFace: 0 };
  const second: Bid = { quantity: 2, face: 3, seq: 2, prevQuantity: 1, prevFace: 2 };
  const third: Bid = { quantity: 3, face: 3, seq: 3, prevQuantity: 2, prevFace: 3 };

  before(async function () {
    s = await getSigners();
  });

  beforeEach(async function () {
    ({ game, gameAddress } = await deployGame());
    id = await createAndJoin(game, s); // alice starts round 1: odd bids are hers
  });

  it("the domain separator matches the EIP-712 domain the clients sign with", async function () {
    const { chainId } = await ethers.provider.getNetwork();
    const expected = ethers.TypedDataEncoder.hashDomain({
      name: "LiarsDice",
      version: "1",
      chainId,
      verifyingContract: gameAddress,
    });
    expect(await game.DOMAIN_SEPARATOR()).to.eq(expected);
  });

  it("challenges a bid that never touched the chain, in one transaction", async function () {
    const signed = await sign(s.alice, first);
    await expect(game.connect(s.bob).challengeSigned(id, signed))
      .to.emit(game, "BidPlaced")
      .and.to.emit(game, "Challenged");
    const t = await game.getTable(id);
    expect(t.status).to.eq(STATUS.Revealing);
    expect(t.bidQty).to.eq(1n);
    expect(t.bidder).to.eq(0n);
    expect(t.challenger).to.eq(1n);
    expect(t.bidSeq).to.eq(1n);
  });

  it("skips ahead: the third bid can be challenged though bids one and two stayed off-chain", async function () {
    const signed = await sign(s.alice, third);
    await (await game.connect(s.bob).challengeSigned(id, signed)).wait();
    const t = await game.getTable(id);
    expect(t.bidQty).to.eq(3n);
    expect(t.bidSeq).to.eq(3n);
  });

  it("rejects a forged signature, a wrong signer, a wrong round and another table's bid", async function () {
    const byBob = await sign(s.bob, first); // seq 1 is alice's
    await expect(game.connect(s.bob).challengeSigned(id, byBob)).to.be.revertedWithCustomError(game, "BadSignature");
    const byCarol = await sign(s.carol, first);
    await expect(game.connect(s.bob).challengeSigned(id, byCarol)).to.be.revertedWithCustomError(game, "BadSignature");
    const otherRound = await sign(s.alice, first, 2);
    await expect(game.connect(s.bob).challengeSigned(id, otherRound)).to.be.revertedWithCustomError(game, "BadSignature");
    const otherTable = await sign(s.alice, first, 1, id + 1n);
    await expect(game.connect(s.bob).challengeSigned(id, otherTable)).to.be.revertedWithCustomError(game, "BadSignature");
    const tampered = { ...(await sign(s.alice, first)), quantity: 5 };
    await expect(game.connect(s.bob).challengeSigned(id, tampered)).to.be.revertedWithCustomError(game, "BadSignature");
  });

  it("a player cannot challenge their own bid, and outsiders cannot challenge at all", async function () {
    const signed = await sign(s.alice, first);
    await expect(game.connect(s.alice).challengeSigned(id, signed)).to.be.revertedWithCustomError(game, "WrongBidder");
    await expect(game.connect(s.carol).challengeSigned(id, signed)).to.be.revertedWithCustomError(game, "NotAPlayer");
  });

  it("posts a signed bid to start the opponent's clock; anyone may post it, the bidder needs no signature", async function () {
    const signed = await sign(s.alice, first);
    await expect(game.connect(s.carol).bidSigned(id, signed)).to.emit(game, "BidPlaced");
    let t = await game.getTable(id);
    expect(t.turn).to.eq(1n);
    expect(t.bidSeq).to.eq(1n);
    // bob posts his own answer without a signature
    await (await game.connect(s.bob).bidSigned(id, { ...second, signature: "0x" })).wait();
    t = await game.getTable(id);
    expect(t.turn).to.eq(0n);
    expect(t.bidSeq).to.eq(2n);
    // but nobody else may post it unsigned
    await expect(game.connect(s.carol).bidSigned(id, { ...third, signature: "0x" })).to.be.revertedWithCustomError(
      game,
      "BadSignature",
    );
  });

  it("a posted bid may not jump over the opponent's turn", async function () {
    // bob cannot open the round by posting "bid two" as if alice had already bid
    await expect(game.connect(s.bob).bidSigned(id, await sign(s.bob, second))).to.be.revertedWithCustomError(
      game,
      "WrongBidder",
    );
    await expect(game.connect(s.bob).bidSigned(id, { ...second, signature: "0x" })).to.be.revertedWithCustomError(
      game,
      "WrongBidder",
    );
  });

  it("rejects a bid the chain is already past, and one that is not higher", async function () {
    await (await game.connect(s.alice).bidSigned(id, await sign(s.alice, first))).wait();
    await (await game.connect(s.bob).bidSigned(id, await sign(s.bob, second))).wait();
    await expect(game.connect(s.bob).bidSigned(id, await sign(s.alice, first))).to.be.revertedWithCustomError(
      game,
      "StaleBid",
    );
    const low: Bid = { quantity: 1, face: 2, seq: 3, prevQuantity: 2, prevFace: 3 };
    await expect(game.connect(s.bob).bidSigned(id, await sign(s.alice, low))).to.be.revertedWithCustomError(
      game,
      "BidNotHigher",
    );
  });

  it("on-chain bids still work and continue the same numbering", async function () {
    await (await game.connect(s.alice).bid(id, 1, 2)).wait();
    await (await game.connect(s.bob).bid(id, 2, 3)).wait();
    expect((await game.getTable(id)).bidSeq).to.eq(2n);
    await (await game.connect(s.bob).challengeSigned(id, await sign(s.alice, third))).wait();
    expect((await game.getTable(id)).status).to.eq(STATUS.Revealing);
  });

  it("only the challenged bidder may resolve inside the refute window", async function () {
    await (await game.connect(s.bob).challengeSigned(id, await sign(s.alice, first))).wait();
    const t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([t.countHandle]);
    const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
    await expect(game.connect(s.bob).resolve(id, count, res.decryptionProof)).to.be.revertedWithCustomError(
      game,
      "RefuteWindowOpen",
    );
    await expect(game.connect(s.carol).resolve(id, count, res.decryptionProof)).to.be.revertedWithCustomError(
      game,
      "RefuteWindowOpen",
    );
    await expect(game.connect(s.alice).resolve(id, count, res.decryptionProof)).to.emit(game, "Resolved");
  });

  it("after the window anyone resolves", async function () {
    await (await game.connect(s.bob).challengeSigned(id, await sign(s.alice, first))).wait();
    const t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([t.countHandle]);
    const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
    await passRefuteWindow();
    await expect(game.connect(s.carol).resolve(id, count, res.decryptionProof)).to.emit(game, "Resolved");
  });

  it("a stale challenge is refuted: the challenger had answered the bid and loses the die", async function () {
    // bob answered alice's first bid with his own second bid, then challenged the first anyway
    const bobsAnswer = await sign(s.bob, second);
    await (await game.connect(s.bob).challengeSigned(id, await sign(s.alice, first))).wait();
    await expect(game.connect(s.alice).refute(id, bobsAnswer)).to.emit(game, "Resolved").withArgs(id, 1, 0, true, 1);
    const t = await game.getTable(id);
    expect(t.status).to.eq(STATUS.Active);
    expect(t.round).to.eq(2n);
    expect(t.diceLeft[1]).to.eq(4n);
    expect(t.diceLeft[0]).to.eq(5n);
    expect(t.starter).to.eq(1n); // the loser starts
    expect(t.bidSeq).to.eq(0n);
  });

  it("a refutation must answer exactly the challenged bid and come from the challenger", async function () {
    await (await game.connect(s.bob).challengeSigned(id, await sign(s.alice, first))).wait();
    // answers a different bid (alice equivocated): not a refutation
    const other = await sign(s.bob, { ...second, prevQuantity: 1, prevFace: 3 });
    await expect(game.connect(s.alice).refute(id, other)).to.be.revertedWithCustomError(game, "NotARefutation");
    // wrong sequence number
    const wrongSeq = await sign(s.bob, { ...second, seq: 4 });
    await expect(game.connect(s.alice).refute(id, wrongSeq)).to.be.revertedWithCustomError(game, "NotARefutation");
    // signed by the bidder herself
    const forged = await sign(s.alice, second);
    await expect(game.connect(s.alice).refute(id, forged)).to.be.revertedWithCustomError(game, "BadSignature");
  });

  it("refute is closed outside a reveal", async function () {
    await expect(game.connect(s.alice).refute(id, await sign(s.bob, second))).to.be.revertedWithCustomError(
      game,
      "WrongStatus",
    );
  });

  it("a signature from one round is useless in the next", async function () {
    const old = await sign(s.alice, first, 1);
    await (await game.connect(s.bob).challengeSigned(id, old)).wait();
    const t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([t.countHandle]);
    const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
    await (await game.connect(s.alice).resolve(id, count, res.decryptionProof)).wait();
    const next = await game.getTable(id);
    if (Number(next.status) !== STATUS.Active) return;
    const challenger = Number(next.starter) === 0 ? s.bob : s.alice;
    await expect(game.connect(challenger).challengeSigned(id, old)).to.be.reverted;
  });
});

describe("auto-join for an invitee who opted in", function () {
  let s: Signers;
  before(async function () {
    s = await getSigners();
  });

  it("seats the invitee and collects both stakes in the creating transaction", async function () {
    const { game } = await deployGame();
    await (await game.connect(s.bob).setAutoJoin(true)).wait();
    await expect(game.connect(s.alice).createTable(PRESET, SHORT, s.bob.address))
      .to.emit(game, "Joined")
      .and.to.emit(game, "StakeCollected");
    const id = await game.tableCount();
    const t = await game.getTable(id);
    expect(t.status).to.eq(STATUS.Funding);
    expect(t.players[1]).to.eq(s.bob.address);
    const flags = await fhevm.publicDecrypt([...t.stakeOkHandles]);
    await (await game.connect(s.carol).confirmStakes(id, true, true, flags.decryptionProof)).wait();
    expect((await game.getTable(id)).status).to.eq(STATUS.Active);
  });

  it("leaves the table waiting when the invitee did not opt in, or opted out again", async function () {
    const { game } = await deployGame();
    await (await game.connect(s.alice).createTable(PRESET, SHORT, s.bob.address)).wait();
    expect((await game.getTable(await game.tableCount())).status).to.eq(STATUS.Waiting);
    await (await game.connect(s.bob).setAutoJoin(true)).wait();
    await (await game.connect(s.bob).setAutoJoin(false)).wait();
    await (await game.connect(s.alice).createTable(PRESET, SHORT, s.bob.address)).wait();
    expect((await game.getTable(await game.tableCount())).status).to.eq(STATUS.Waiting);
  });

  it("leaves the table waiting when the game is not the invitee's operator", async function () {
    const { game, gameAddress, token } = await deployGame();
    await (await game.connect(s.carol).setAutoJoin(true)).wait();
    await (await game.connect(s.alice).createTable(PRESET, SHORT, s.carol.address)).wait();
    expect((await game.getTable(await game.tableCount())).status).to.eq(STATUS.Waiting);
    // with operator rights but no tokens she is seated, and the stake check cancels and refunds
    await fund(token, gameAddress, s.carol, 0n);
    await (await game.connect(s.alice).createTable(PRESET, SHORT, s.carol.address)).wait();
    const id = await game.tableCount();
    const t = await game.getTable(id);
    expect(t.status).to.eq(STATUS.Funding);
    const flags = await fhevm.publicDecrypt([...t.stakeOkHandles]);
    await (await game.connect(s.alice).confirmStakes(id, true, false, flags.decryptionProof)).wait();
    expect((await game.getTable(id)).status).to.eq(STATUS.Cancelled);
  });

  it("an open table never auto-joins anyone", async function () {
    const { game } = await deployGame();
    await (await game.connect(s.bob).setAutoJoin(true)).wait();
    await (await game.connect(s.alice).createTable(PRESET, SHORT, ethers.ZeroAddress)).wait();
    expect((await game.getTable(await game.tableCount())).status).to.eq(STATUS.Waiting);
  });
});
