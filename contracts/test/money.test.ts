import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import {
  balanceOf,
  confirmStakes,
  createAndJoin,
  createTable,
  deployGame,
  getSigners,
  playToFinish,
  PRESET,
  SHORT,
  Signers,
  START_TOKENS,
  STATUS,
  UNIT,
} from "./helpers";
import type { LiarsDice, TestStakeToken } from "../types";

// spec-T10 (money): stakes are collected exactly once, the winner is paid exactly once, the creator
// gets the stake back on cancel. Every balance below is decrypted by its own owner.
describe("money", function () {
  let s: Signers;
  let game: LiarsDice;
  let gameAddress: string;
  let token: TestStakeToken;
  const START = START_TOKENS * UNIT;
  const STAKE = BigInt(PRESET) * UNIT;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
  });

  beforeEach(async function () {
    ({ game, gameAddress, token } = await deployGame());
  });

  it("knows its token and unit", async function () {
    expect(await game.TOKEN()).to.eq(await token.getAddress());
    expect(await game.UNIT()).to.eq(UNIT);
  });

  it("rejects the zero token address", async function () {
    const { ethers } = await import("hardhat");
    const factory = await ethers.getContractFactory("LiarsDice");
    await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(game, "InvalidToken");
  });

  it("createTable collects the creator's stake once", async function () {
    await expect(game.connect(s.alice).createTable(PRESET, SHORT, ethers.ZeroAddress))
      .to.emit(game, "StakeCollected")
      .withArgs(1n, s.alice.address);
    expect(await balanceOf(token, s.alice)).to.eq(START - STAKE);
    expect(await balanceOf(token, s.bob)).to.eq(START);
  });

  for (const preset of [10, 50, 100]) {
    it(`preset ${preset} moves ${preset} whole tokens from each player`, async function () {
      const id = await createTable(game, s.alice, SHORT, preset);
      await (await game.connect(s.bob).joinTable(id)).wait();
      expect(await balanceOf(token, s.alice)).to.eq(START - BigInt(preset) * UNIT);
      expect(await balanceOf(token, s.bob)).to.eq(START - BigInt(preset) * UNIT);
    });
  }

  it("joinTable collects the opponent's stake and waits in Funding without dice", async function () {
    const id = await createTable(game, s.alice);
    await expect(game.connect(s.bob).joinTable(id))
      .to.emit(game, "Joined")
      .and.to.emit(game, "StakeCollected")
      .withArgs(id, s.bob.address)
      .and.not.to.emit(game, "RoundStarted");
    const t = await game.getTable(id);
    expect(Number(t.status)).to.eq(STATUS.Funding);
    expect(t.round).to.eq(0n);
    expect(await game.connect(s.alice).myDice(id)).to.have.length(0);
    expect(await game.connect(s.bob).myDice(id)).to.have.length(0);
    expect(await balanceOf(token, s.bob)).to.eq(START - STAKE);
  });

  it("confirmStakes starts round 1 when both stakes arrived", async function () {
    const id = await createTable(game, s.alice);
    await (await game.connect(s.bob).joinTable(id)).wait();
    const flags = await confirmStakes(game, id, s.carol);
    expect(flags).to.deep.eq([true, true]);
    const t = await game.getTable(id);
    expect(Number(t.status)).to.eq(STATUS.Active);
    expect(t.round).to.eq(1n);
    expect(await game.connect(s.alice).myDice(id)).to.have.length(5);
  });

  it("the winner receives both stakes exactly once", async function () {
    const id = await createAndJoin(game, s);
    await playToFinish(game, id, s);
    const t = await game.getTable(id);
    expect(Number(t.status)).to.eq(STATUS.Finished);
    expect(t.settled).to.eq(true);
    const winner = t.winner === s.alice.address ? s.alice : s.bob;
    const loser = t.winner === s.alice.address ? s.bob : s.alice;
    expect(await balanceOf(token, winner)).to.eq(START + STAKE);
    expect(await balanceOf(token, loser)).to.eq(START - STAKE);
    expect(await game.queryFilter(game.filters.BankPaid(id))).to.have.length(1);
    // Nothing is left to pay and no call can pay again.
    await expect(game.connect(winner).claimTimeout(id)).to.be.revertedWithCustomError(game, "WrongStatus");
    await expect(game.connect(loser).refundStuck(id)).to.be.revertedWithCustomError(game, "WrongStatus");
  });

  it("two tables keep their banks apart", async function () {
    const a = await createAndJoin(game, s, SHORT, 10);
    const b = await createAndJoin(game, s, SHORT, 50);
    await playToFinish(game, a, s);
    const ta = await game.getTable(a);
    const winner = ta.winner === s.alice.address ? s.alice : s.bob;
    // The winner of table a holds +10 from it and still has 50 locked in table b.
    expect(await balanceOf(token, winner)).to.eq(START + 10n * UNIT - 50n * UNIT);
    expect((await game.getTable(b)).settled).to.eq(false);
  });

  it("reverts without operator rights", async function () {
    await (await token.mint(s.carol.address, START)).wait();
    await expect(game.connect(s.carol).createTable(PRESET, SHORT, ethers.ZeroAddress)).to.be.revertedWithCustomError(
      game,
      "OperatorNotSet",
    );
    const id = await createTable(game, s.alice);
    await expect(game.connect(s.carol).joinTable(id)).to.be.revertedWithCustomError(game, "OperatorNotSet");
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Waiting);
  });

  it("rejects a stake preset outside 10, 50, 100", async function () {
    await expect(game.connect(s.alice).createTable(20, SHORT, ethers.ZeroAddress)).to.be.revertedWithCustomError(
      game,
      "InvalidStakePreset",
    );
    expect(await balanceOf(token, s.alice)).to.eq(START);
  });

  it("the creator cannot join their own table", async function () {
    const id = await createTable(game, s.alice);
    await expect(game.connect(s.alice).joinTable(id)).to.be.revertedWithCustomError(game, "CannotJoinOwnTable");
    expect(await balanceOf(token, s.alice)).to.eq(START - STAKE);
  });

  describe("cancelTable", function () {
    it("refunds the creator while waiting", async function () {
      const id = await createTable(game, s.alice);
      await expect(game.connect(s.alice).cancelTable(id))
        .to.emit(game, "StakeRefunded")
        .withArgs(id, s.alice.address)
        .and.to.emit(game, "TableCancelled")
        .withArgs(id);
      expect(await balanceOf(token, s.alice)).to.eq(START);
      const t = await game.getTable(id);
      expect(Number(t.status)).to.eq(STATUS.Cancelled);
      expect(t.settled).to.eq(true);
      const [, total] = await game.openTables(0, 10);
      expect(total).to.eq(0n);
    });

    it("only the creator may cancel", async function () {
      const id = await createTable(game, s.alice);
      await expect(game.connect(s.bob).cancelTable(id)).to.be.revertedWithCustomError(game, "NotCreator");
    });

    it("cannot cancel after someone joined, or twice", async function () {
      const id = await createTable(game, s.alice);
      await (await game.connect(s.bob).joinTable(id)).wait();
      await expect(game.connect(s.alice).cancelTable(id)).to.be.revertedWithCustomError(game, "WrongStatus");
      await confirmStakes(game, id, s.alice);
      await expect(game.connect(s.alice).cancelTable(id)).to.be.revertedWithCustomError(game, "WrongStatus");

      const other = await createTable(game, s.alice);
      await (await game.connect(s.alice).cancelTable(other)).wait();
      await expect(game.connect(s.alice).cancelTable(other)).to.be.revertedWithCustomError(game, "WrongStatus");
      await expect(game.connect(s.bob).joinTable(other)).to.be.revertedWithCustomError(game, "WrongStatus");
      expect(await balanceOf(token, s.alice)).to.eq(START - STAKE);
    });
  });

  it("no event of a full match carries encrypted data other than the public handles", async function () {
    const id = await createAndJoin(game, s);
    await playToFinish(game, id, s);
    const logs = await game.queryFilter("*" as never);
    const allowed = new Set<string>();
    for (const log of logs) {
      if ("fragment" in log && log.fragment.name === "Challenged") allowed.add(String(log.args.countHandle));
    }
    for (const log of logs) {
      if (!("fragment" in log)) continue;
      // Emitted by Zama's library inside checkSignatures: it repeats cleartexts that are already public.
      if (log.fragment.name === "PublicDecryptionVerified") continue;
      log.fragment.inputs.forEach((input, i) => {
        if (input.type === "bytes32") expect(allowed.has(String(log.args[i])), log.fragment.name).to.eq(true);
        expect(input.type, `${log.fragment.name}.${input.name}`).to.not.match(/^bytes$/);
      });
    }
    expect(gameAddress).to.be.a("string");
  });
});
