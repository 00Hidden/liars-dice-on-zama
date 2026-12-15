import { expect } from "chai";
import { fhevm } from "hardhat";
import { createAndJoin, deployGame, passRefuteWindow, getSigners, Signers, STATUS } from "./helpers";
import type { LiarsDice } from "../types";

// User story 3: nobody can stall the reveal. Anyone may finish it with a valid proof;
// forged, stale and repeated proofs fail.
describe("resolve", function () {
  let s: Signers;
  let game: LiarsDice;
  let id: bigint;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
  });

  async function challengeNow(): Promise<{ handle: string; count: number; proof: string }> {
    let t = await game.getTable(id);
    const onTurn = Number(t.turn) === 0 ? s.alice : s.bob;
    await (await game.connect(onTurn).bid(id, 1, 2)).wait();
    t = await game.getTable(id);
    const challenger = Number(t.turn) === 0 ? s.alice : s.bob;
    await (await game.connect(challenger).challenge(id)).wait();
    t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([t.countHandle]);
    await passRefuteWindow();
    return {
      handle: t.countHandle,
      count: Number(res.clearValues[t.countHandle as `0x${string}`]),
      proof: res.decryptionProof,
    };
  }

  beforeEach(async function () {
    ({ game } = await deployGame());
    id = await createAndJoin(game, s);
  });

  it("a third party finishes the reveal with a valid proof", async function () {
    const { count, proof } = await challengeNow();
    await expect(game.connect(s.carol).resolve(id, count, proof)).to.emit(game, "Resolved");
    const t = await game.getTable(id);
    expect([STATUS.Active, STATUS.Finished]).to.include(Number(t.status));
    expect(t.round).to.eq(2n);
  });

  it("rejects a wrong cleartext with the real proof", async function () {
    const { count, proof } = await challengeNow();
    await expect(game.connect(s.carol).resolve(id, (count + 1) % 256, proof)).to.be.reverted;
    expect(Number((await game.getTable(id)).status)).to.eq(STATUS.Revealing);
  });

  it("rejects an empty proof", async function () {
    const { count } = await challengeNow();
    await expect(game.connect(s.carol).resolve(id, count, "0x")).to.be.reverted;
  });

  it("rejects a second resolve with the same proof", async function () {
    const { count, proof } = await challengeNow();
    await (await game.connect(s.carol).resolve(id, count, proof)).wait();
    await expect(game.connect(s.carol).resolve(id, count, proof))
      .to.be.revertedWithCustomError(game, "WrongStatus")
      .withArgs(STATUS.Active);
  });

  it("rejects a proof of the previous round's count replayed in the next reveal", async function () {
    const first = await challengeNow();
    await (await game.connect(s.carol).resolve(id, first.count, first.proof)).wait();
    const second = await challengeNow();
    expect(second.handle).to.not.eq(first.handle);
    await expect(game.connect(s.carol).resolve(id, first.count, first.proof)).to.be.reverted;
    // the real proof still works
    await expect(game.connect(s.carol).resolve(id, second.count, second.proof)).to.emit(game, "Resolved");
  });

  it("rejects resolve while Active", async function () {
    await expect(game.connect(s.carol).resolve(id, 0, "0x"))
      .to.be.revertedWithCustomError(game, "WrongStatus")
      .withArgs(STATUS.Active);
  });
});
