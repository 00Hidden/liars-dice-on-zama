import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import {
  balanceOf,
  confirmStakes,
  deployGame,
  getSigners,
  PRESET,
  SHORT,
  Signers,
  START_TOKENS,
  STATUS,
  UNIT,
} from "./helpers";
import type { LiarsDice, TestStakeToken } from "../types";

// Spec 002 FR-011: private tables. A creator may name one invitee; only that address may join and
// the table is never listed by openTables(). address(0) keeps the open table of before.
describe("private tables", function () {
  let s: Signers;
  let game: LiarsDice;
  let token: TestStakeToken;
  const OPEN = ethers.ZeroAddress;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
  });

  beforeEach(async function () {
    ({ game, token } = await deployGame());
  });

  async function create(invitee: string): Promise<bigint> {
    const receipt = await (await game.connect(s.alice).createTable(PRESET, SHORT, invitee)).wait();
    for (const log of receipt!.logs) {
      const parsed = game.interface.parseLog(log);
      if (parsed?.name === "TableCreated") return parsed.args.tableId as bigint;
    }
    throw new Error("TableCreated not emitted");
  }

  it("getTable returns the invitee, and address(0) for an open table", async function () {
    const priv = await create(s.bob.address);
    const open = await create(OPEN);
    expect((await game.getTable(priv)).invitee).to.eq(s.bob.address);
    expect((await game.getTable(open)).invitee).to.eq(OPEN);
  });

  it("only the invitee may join a private table", async function () {
    const id = await create(s.bob.address);
    await expect(game.connect(s.carol).joinTable(id)).to.be.revertedWithCustomError(game, "NotInvited");
    await expect(game.connect(s.bob).joinTable(id)).to.emit(game, "Joined").withArgs(id, s.bob.address);
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Funding);
  });

  it("a private match starts after the stake check like any other", async function () {
    const id = await create(s.bob.address);
    await (await game.connect(s.bob).joinTable(id)).wait();
    expect(await confirmStakes(game, id, s.bob)).to.deep.eq([true, true]);
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Active);
  });

  it("a private table is never listed by openTables, an open one is", async function () {
    const priv = await create(s.bob.address);
    const open = await create(OPEN);
    const [ids, total] = await game.openTables(0, 10);
    expect(total).to.eq(1n);
    expect([...ids]).to.deep.eq([open]);
    expect([...ids]).to.not.include(priv);
  });

  it("the creator cannot invite themselves", async function () {
    await expect(game.connect(s.alice).createTable(PRESET, SHORT, s.alice.address)).to.be.revertedWithCustomError(
      game,
      "CannotInviteSelf",
    );
  });

  it("address(0) keeps the open table: anyone but the creator may join", async function () {
    const id = await create(OPEN);
    await expect(game.connect(s.alice).joinTable(id)).to.be.revertedWithCustomError(game, "CannotJoinOwnTable");
    await expect(game.connect(s.bob).joinTable(id)).to.emit(game, "Joined");
    const [, total] = await game.openTables(0, 10);
    expect(total).to.eq(0n);
  });

  it("cancelling a private table refunds the creator's stake", async function () {
    const id = await create(s.bob.address);
    await expect(game.connect(s.alice).cancelTable(id)).to.emit(game, "TableCancelled").withArgs(id);
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Cancelled);
    expect(await balanceOf(token, s.alice)).to.eq(START_TOKENS * UNIT);
    await expect(game.connect(s.bob).joinTable(id)).to.be.revertedWithCustomError(game, "WrongStatus");
  });

  it("adds no event field: TableCreated still carries tableId, creator, stakePreset, lossLimit", async function () {
    const inputs = game.interface.getEvent("TableCreated")!.inputs.map((i) => i.name);
    expect(inputs).to.deep.eq(["tableId", "creator", "stakePreset", "lossLimit"]);
  });
});
