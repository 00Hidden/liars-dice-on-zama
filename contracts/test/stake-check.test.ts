import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  balanceOf,
  confirmStakes,
  createTable,
  deployGame,
  fund,
  getSigners,
  PRESET,
  Signers,
  START_TOKENS,
  STATUS,
  UNIT,
} from "./helpers";
import type { LiarsDice, TestStakeToken } from "../types";

// spec 002 FR-009: the token does not revert on a short balance, it moves 0. The game learns
// whether each stake arrived only through a publicly decryptable yes/no flag.
describe("stake-check", function () {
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

  it("a short opponent: flag false, table cancelled, the creator's stake returned", async function () {
    // Carol holds 3 tokens, less than the 10-token stake.
    await fund(token, gameAddress, s.carol, 3n);
    const id = await createTable(game, s.alice);
    await (await game.connect(s.carol).joinTable(id)).wait();
    expect(await balanceOf(token, s.carol)).to.eq(3n * UNIT);

    const t0 = await game.getTable(id);
    const res = await fhevm.publicDecrypt([...t0.stakeOkHandles]);
    const ok0 = Boolean(res.clearValues[t0.stakeOkHandles[0] as `0x${string}`]);
    const ok1 = Boolean(res.clearValues[t0.stakeOkHandles[1] as `0x${string}`]);
    expect([ok0, ok1]).to.deep.eq([true, false]);

    await expect(game.connect(s.bob).confirmStakes(id, ok0, ok1, res.decryptionProof))
      .to.emit(game, "TableCancelled")
      .withArgs(id)
      .and.to.emit(game, "StakeRefunded")
      .withArgs(id, s.alice.address)
      .and.not.to.emit(game, "RoundStarted");

    const t = await game.getTable(id);
    expect(Number(t.status)).to.eq(STATUS.Cancelled);
    expect(t.settled).to.eq(true);
    expect(t.round).to.eq(0n);
    expect(await balanceOf(token, s.alice)).to.eq(START);
    expect(await balanceOf(token, s.carol)).to.eq(3n * UNIT);
  });

  it("a short creator: flag false, table cancelled, the opponent's stake returned", async function () {
    await fund(token, gameAddress, s.carol, 0n);
    const id = await createTable(game, s.carol);
    await (await game.connect(s.bob).joinTable(id)).wait();
    expect(await balanceOf(token, s.bob)).to.eq(START - STAKE);
    const flags = await confirmStakes(game, id, s.alice);
    expect(flags).to.deep.eq([false, true]);
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Cancelled);
    expect(await balanceOf(token, s.bob)).to.eq(START);
    expect(await balanceOf(token, s.carol)).to.eq(0n);
  });

  it("rejects flipped flags with the real proof, and an empty proof", async function () {
    await fund(token, gameAddress, s.carol, 3n);
    const id = await createTable(game, s.alice);
    await (await game.connect(s.carol).joinTable(id)).wait();
    const t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([...t.stakeOkHandles]);
    // The cheat: claim both stakes arrived.
    await expect(game.connect(s.carol).confirmStakes(id, true, true, res.decryptionProof)).to.be.reverted;
    await expect(game.connect(s.carol).confirmStakes(id, true, false, "0x")).to.be.reverted;
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Funding);
  });

  it("rejects a proof made for another table's flags", async function () {
    const a = await createTable(game, s.alice);
    await (await game.connect(s.bob).joinTable(a)).wait();
    await fund(token, gameAddress, s.carol, 3n);
    const b = await createTable(game, s.alice);
    await (await game.connect(s.carol).joinTable(b)).wait();

    const ta = await game.getTable(a);
    const good = await fhevm.publicDecrypt([...ta.stakeOkHandles]);
    await expect(game.connect(s.carol).confirmStakes(b, true, true, good.decryptionProof)).to.be.reverted;
    expect(Number((await game.getTable(b)).status)).to.eq(STATUS.Funding);
  });

  it("runs once, and only in Funding", async function () {
    const id = await createTable(game, s.alice);
    await expect(game.connect(s.bob).confirmStakes(id, true, true, "0x"))
      .to.be.revertedWithCustomError(game, "WrongStatus")
      .withArgs(STATUS.Waiting);
    await (await game.connect(s.bob).joinTable(id)).wait();
    const t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([...t.stakeOkHandles]);
    await (await game.connect(s.carol).confirmStakes(id, true, true, res.decryptionProof)).wait();
    await expect(game.connect(s.carol).confirmStakes(id, true, true, res.decryptionProof))
      .to.be.revertedWithCustomError(game, "WrongStatus")
      .withArgs(STATUS.Active);
    expect((await game.getTable(id)).round).to.eq(1n);
  });
});
