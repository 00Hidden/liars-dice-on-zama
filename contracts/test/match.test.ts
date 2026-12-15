import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  CLASSIC,
  createAndJoin,
  createTable,
  deployGame,
  getSigners,
  latestTimestamp,
  playBlindRound,
  SHORT,
  Signers,
  signerFor,
  STATUS,
} from "./helpers";
import type { LiarsDice } from "../types";

// User story 1: two players play a full match.
// Constitution I: this file never decrypts any die. Round outcomes are checked against the
// public count and the public bid only; counting correctness is spec-T7 (fairness.test.ts).
describe("match", function () {
  let s: Signers;
  let game: LiarsDice;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
  });

  beforeEach(async function () {
    ({ game } = await deployGame());
  });

  it("lists a table as open until someone joins", async function () {
    const id = await createTable(game, s.alice);
    let [ids, total] = await game.openTables(0, 10);
    expect(total).to.eq(1n);
    expect(ids).to.deep.eq([id]);
    await (await game.connect(s.bob).joinTable(id)).wait();
    [ids, total] = await game.openTables(0, 10);
    expect(total).to.eq(0n);
    expect(ids).to.deep.eq([]);
    expect(await game.tableCount()).to.eq(1n);
  });

  it("pages the open table list and removes the right entry", async function () {
    const a = await createTable(game, s.alice);
    const b = await createTable(game, s.alice);
    const c = await createTable(game, s.alice);
    await (await game.connect(s.bob).joinTable(a)).wait();
    const [ids, total] = await game.openTables(0, 10);
    expect(total).to.eq(2n);
    expect([...ids].sort()).to.deep.eq([b, c].sort());
    const [page] = await game.openTables(1, 1);
    expect(page.length).to.eq(1);
    const [empty] = await game.openTables(5, 10);
    expect(empty).to.deep.eq([]);
  });

  it("starts round 1 once the stakes are confirmed: creator on turn, 5 dice each, deadline = now + 600", async function () {
    const id = await createTable(game, s.alice);
    await expect(game.connect(s.bob).joinTable(id)).to.emit(game, "Joined");
    const funding = await game.getTable(id);
    const flags = await fhevm.publicDecrypt([...funding.stakeOkHandles]);
    await expect(game.connect(s.bob).confirmStakes(id, true, true, flags.decryptionProof))
      .to.emit(game, "StakesConfirmed")
      .and.to.emit(game, "RoundStarted");
    const t = await game.getTable(id);
    expect(Number(t.status)).to.eq(STATUS.Active);
    expect(t.round).to.eq(1n);
    expect(t.starter).to.eq(0n);
    expect(t.turn).to.eq(0n);
    expect(t.bidQty).to.eq(0n);
    expect(t.diceLeft).to.deep.eq([5n, 5n]);
    expect(t.deadline).to.eq((await latestTimestamp()) + 600n);
    expect((await game.connect(s.alice).myDice(id)).length).to.eq(5);
    expect((await game.connect(s.bob).myDice(id)).length).to.eq(5);
  });

  it("a bid flips the turn and resets the deadline", async function () {
    const id = await createAndJoin(game, s);
    await (await game.connect(s.alice).bid(id, 2, 3)).wait();
    const t = await game.getTable(id);
    expect(t.turn).to.eq(1n);
    expect(t.bidder).to.eq(0n);
    expect([t.bidQty, t.bidFace]).to.deep.eq([2n, 3n]);
    expect(t.deadline).to.eq((await latestTimestamp()) + 600n);
  });

  for (const lossLimit of [SHORT, CLASSIC]) {
    it(`plays a full match to Finished (loss limit ${lossLimit})`, async function () {
      const id = await createAndJoin(game, s, lossLimit);
      const lost = [0, 0];
      for (let round = 1; round <= 2 * lossLimit; round++) {
        const before = await game.getTable(id);
        expect(Number(before.status)).to.eq(STATUS.Active);
        expect(before.round).to.eq(BigInt(round));
        // dice counts 1..5 per player
        expect((await game.connect(s.alice).myDice(id)).length).to.eq(5 - lost[0]);
        expect((await game.connect(s.bob).myDice(id)).length).to.eq(5 - lost[1]);

        const starter = Number(before.starter);
        const r = await playBlindRound(game, id, s);
        // Bid by the starter was (1, 2); the other player challenged.
        const bidder = starter;
        const challenger = 1 - starter;
        expect(r.bidWasTrue).to.eq(r.count >= 1);
        expect(r.loser).to.eq(r.bidWasTrue ? challenger : bidder);
        expect(r.count).to.be.within(0, 10 - lost[0] - lost[1]);
        lost[r.loser] += 1;

        const after = await game.getTable(id);
        expect(after.diceLeft).to.deep.eq([BigInt(5 - lost[0]), BigInt(5 - lost[1])]);
        if (lost[r.loser] === lossLimit) {
          expect(Number(after.status)).to.eq(STATUS.Finished);
          expect(after.winner).to.eq(signerFor(s, 1 - r.loser).address);
          return;
        }
        expect(Number(after.status)).to.eq(STATUS.Active);
        expect(after.starter).to.eq(BigInt(r.loser));
        expect(after.turn).to.eq(BigInt(r.loser));
        expect(after.bidQty).to.eq(0n);
      }
      expect.fail("match did not finish");
    });
  }

  it("emits MatchFinished with the winner exactly once", async function () {
    const id = await createAndJoin(game, s, SHORT);
    let finished = 0;
    for (let i = 0; i < 10; i++) {
      const t = await game.getTable(id);
      if (Number(t.status) === STATUS.Finished) break;
      await playBlindRound(game, id, s);
    }
    const logs = await game.queryFilter(game.filters.MatchFinished(id));
    finished = logs.length;
    expect(finished).to.eq(1);
    const t = await game.getTable(id);
    expect(logs[0].args.winner).to.eq(t.winner);
  });
});
