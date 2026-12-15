import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  balanceOf,
  createAndJoin,
  createTable,
  deployGame,
  fund,
  getSigners,
  increaseTime,
  latestTimestamp,
  PRESET,
  signerFor,
  Signers,
  START_TOKENS,
  STATUS,
  UNIT,
} from "./helpers";
import type { LiarsDice, TestStakeToken } from "../types";

// spec-T9 (timeout) and spec 002 FR-010 (emergency exit).
describe("timeout", function () {
  let s: Signers;
  let game: LiarsDice;
  let gameAddress: string;
  let token: TestStakeToken;
  const START = START_TOKENS * UNIT;
  const STAKE = BigInt(PRESET) * UNIT;
  const MOVE = 600;
  const DAY = 24 * 60 * 60;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
  });

  beforeEach(async function () {
    ({ game, gameAddress, token } = await deployGame());
  });

  async function setTimeTo(timestamp: bigint): Promise<void> {
    const { ethers } = await import("hardhat");
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
  }

  describe("claimTimeout", function () {
    it("is rejected up to the deadline and succeeds after it", async function () {
      const id = await createAndJoin(game, s);
      const t = await game.getTable(id);
      // Round 1: Alice is on turn and has made no bid; Bob waits.
      expect(t.turn).to.eq(0n);
      await expect(game.connect(s.bob).claimTimeout(id)).to.be.revertedWithCustomError(game, "DeadlineNotPassed");
      await setTimeTo(t.deadline);
      await expect(game.connect(s.bob).claimTimeout(id)).to.be.revertedWithCustomError(game, "DeadlineNotPassed");

      await setTimeTo(t.deadline + 1n);
      await expect(game.connect(s.bob).claimTimeout(id))
        .to.emit(game, "TimeoutClaimed")
        .withArgs(id, s.bob.address)
        .and.to.emit(game, "MatchFinished")
        .withArgs(id, s.bob.address)
        .and.to.emit(game, "BankPaid")
        .withArgs(id, s.bob.address);

      const after = await game.getTable(id);
      expect(Number(after.status)).to.eq(STATUS.Finished);
      expect(after.winner).to.eq(s.bob.address);
      expect(after.settled).to.eq(true);
      expect(await balanceOf(token, s.bob)).to.eq(START + STAKE);
      expect(await balanceOf(token, s.alice)).to.eq(START - STAKE);
    });

    it("only the player who is not on turn may claim", async function () {
      const id = await createAndJoin(game, s);
      await increaseTime(MOVE + 5);
      await expect(game.connect(s.alice).claimTimeout(id)).to.be.revertedWithCustomError(game, "NotYourTurn");
      await expect(game.connect(s.carol).claimTimeout(id)).to.be.revertedWithCustomError(game, "NotAPlayer");
    });

    it("a bid gives the other player a fresh 10 minutes", async function () {
      const id = await createAndJoin(game, s);
      await increaseTime(MOVE - 60);
      await (await game.connect(s.alice).bid(id, 1, 2)).wait();
      const t = await game.getTable(id);
      expect(t.deadline).to.eq((await latestTimestamp()) + BigInt(MOVE));
      // Now Bob is on turn: Alice cannot claim yet, Bob cannot claim at all.
      await expect(game.connect(s.alice).claimTimeout(id)).to.be.revertedWithCustomError(game, "DeadlineNotPassed");
      await increaseTime(MOVE + 5);
      await expect(game.connect(s.bob).claimTimeout(id)).to.be.revertedWithCustomError(game, "NotYourTurn");
      await (await game.connect(s.alice).claimTimeout(id)).wait();
      expect((await game.getTable(id)).winner).to.eq(s.alice.address);
      expect(await balanceOf(token, s.alice)).to.eq(START + STAKE);
    });

    it("never during Waiting, Funding or Revealing, and never twice", async function () {
      const waiting = await createTable(game, s.alice);
      await increaseTime(MOVE + 5);
      await expect(game.connect(s.alice).claimTimeout(waiting))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(STATUS.Waiting);
      await (await game.connect(s.bob).joinTable(waiting)).wait();
      await increaseTime(MOVE + 5);
      await expect(game.connect(s.bob).claimTimeout(waiting))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(STATUS.Funding);

      const id = await createAndJoin(game, s);
      await (await game.connect(s.alice).bid(id, 1, 2)).wait();
      await (await game.connect(s.bob).challenge(id)).wait();
      await increaseTime(MOVE + 5);
      for (const p of [s.alice, s.bob]) {
        await expect(game.connect(p).claimTimeout(id))
          .to.be.revertedWithCustomError(game, "WrongStatus")
          .withArgs(STATUS.Revealing);
      }

      const other = await createAndJoin(game, s);
      await increaseTime(MOVE + 5);
      await (await game.connect(s.bob).claimTimeout(other)).wait();
      await expect(game.connect(s.bob).claimTimeout(other))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(STATUS.Finished);
      expect(await game.queryFilter(game.filters.BankPaid(other))).to.have.length(1);
    });
  });

  describe("refundStuck", function () {
    it("Funding: rejected before 24 hours, then returns both stakes once", async function () {
      const id = await createTable(game, s.alice);
      await (await game.connect(s.bob).joinTable(id)).wait();
      await increaseTime(DAY - 60);
      await expect(game.connect(s.alice).refundStuck(id)).to.be.revertedWithCustomError(game, "NotStuckYet");
      await increaseTime(120);
      await expect(game.connect(s.carol).refundStuck(id)).to.be.revertedWithCustomError(game, "NotAPlayer");
      await expect(game.connect(s.bob).refundStuck(id)).to.emit(game, "TableCancelled").withArgs(id);
      expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Cancelled);
      expect(await balanceOf(token, s.alice)).to.eq(START);
      expect(await balanceOf(token, s.bob)).to.eq(START);
      await expect(game.connect(s.bob).refundStuck(id))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(STATUS.Cancelled);
    });

    it("Funding with one short stake: only what arrived comes back", async function () {
      await fund(token, gameAddress, s.carol, 3n);
      const id = await createTable(game, s.alice);
      await (await game.connect(s.carol).joinTable(id)).wait();
      await increaseTime(DAY + 60);
      await (await game.connect(s.alice).refundStuck(id)).wait();
      expect(await balanceOf(token, s.alice)).to.eq(START);
      expect(await balanceOf(token, s.carol)).to.eq(3n * UNIT);
    });

    it("Revealing: returns both stakes after 24 hours", async function () {
      const id = await createAndJoin(game, s);
      const t = await game.getTable(id);
      await (await game.connect(signerFor(s, t.turn)).bid(id, 1, 2)).wait();
      await (await game.connect(signerFor(s, 1n - t.turn)).challenge(id)).wait();
      await expect(game.connect(s.alice).refundStuck(id)).to.be.revertedWithCustomError(game, "NotStuckYet");
      await increaseTime(DAY + 60);
      await (await game.connect(s.alice).refundStuck(id)).wait();
      expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Cancelled);
      expect(await balanceOf(token, s.alice)).to.eq(START);
      expect(await balanceOf(token, s.bob)).to.eq(START);
    });

    it("never in Waiting or Active", async function () {
      const waiting = await createTable(game, s.alice);
      await increaseTime(DAY + 60);
      await expect(game.connect(s.alice).refundStuck(waiting))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(STATUS.Waiting);
      // A day has passed, so the one-day operator grants ran out: renew them.
      for (const p of [s.alice, s.bob]) await fund(token, gameAddress, p, 0n);
      const id = await createAndJoin(game, s);
      await increaseTime(DAY + 60);
      await expect(game.connect(s.alice).refundStuck(id))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(STATUS.Active);
    });
  });
});
