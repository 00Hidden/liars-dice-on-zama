import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import type { ContractTransactionResponse } from "ethers";
import {
  createAndJoin,
  createTable,
  deployGame,
  deployHarness,
  getSigners,
  increaseTime,
  PRESET,
  SHORT,
  signerFor,
  Signers,
  STATUS,
  passRefuteWindow,
} from "./helpers";
import type { DiceHarness, LiarsDice } from "../types";

// Spike S5 (local): HCU and gas of the expensive calls. Limits per transaction:
// 20 000 000 HCU in total and 5 000 000 HCU of sequential depth.
const GLOBAL_LIMIT = 20_000_000;
const DEPTH_LIMIT = 5_000_000;

type Cost = { label: string; gas: bigint; hcu: number; depth: number };

async function measure(label: string, txp: Promise<ContractTransactionResponse>): Promise<Cost> {
  const receipt = (await (await txp).wait())!;
  const info = fhevm.computeTransactionHCU(receipt);
  return { label, gas: receipt.gasUsed, hcu: Number(info.globalHCU), depth: Number(info.maxHCUDepth) };
}

describe("hcu", function () {
  this.timeout(5 * 60 * 1000);
  let s: Signers;
  let game: LiarsDice;
  let harness: DiceHarness;
  let harnessAddress: string;
  const costs: Cost[] = [];

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
    ({ game } = await deployGame());
    ({ harness, harnessAddress } = await deployHarness());
  });

  after(function () {
    if (costs.length === 0) return;
    console.log("      label | gas | HCU | HCU depth");
    for (const c of costs) console.log(`      ${c.label} | ${c.gas} | ${c.hcu} | ${c.depth}`);
  });

  it("stakes, confirmStakes (rolls 10 dice), challenge (10 dice) and resolve (rolls 9 dice) fit the limits", async function () {
    const created = await measure(
      "createTable, collect stake",
      game.connect(s.alice).createTable(PRESET, SHORT, ethers.ZeroAddress),
    );
    costs.push(created);
    const id = await game.tableCount();
    costs.push(await measure("joinTable, collect stake", game.connect(s.bob).joinTable(id)));
    const funding = await game.getTable(id);
    const flags = await fhevm.publicDecrypt([...funding.stakeOkHandles]);
    costs.push(
      await measure(
        "confirmStakes, roll 10 dice",
        game.connect(s.carol).confirmStakes(id, true, true, flags.decryptionProof),
      ),
    );
    await (await game.connect(s.alice).bid(id, 1, 2)).wait();
    costs.push(await measure("challenge, count 10 dice", game.connect(s.bob).challenge(id)));
    const t = await game.getTable(id);
    const res = await fhevm.publicDecrypt([t.countHandle]);
    const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
    await passRefuteWindow();
    costs.push(await measure("resolve, roll 9 dice", game.connect(s.carol).resolve(id, count, res.decryptionProof)));
    for (const c of costs) {
      expect(c.hcu, c.label).to.be.lessThan(GLOBAL_LIMIT);
      expect(c.depth, c.label).to.be.lessThan(DEPTH_LIMIT);
    }
  });

  it("payouts fit the limits: last-round resolve, claimTimeout, cancelTable", async function () {
    const local: Cost[] = [];
    // Timeout payout.
    let id = await createAndJoin(game, s);
    await increaseTime(601);
    local.push(await measure("claimTimeout, pay bank", game.connect(s.bob).claimTimeout(id)));
    // Cancel refund.
    id = await createTable(game, s.alice);
    local.push(await measure("cancelTable, refund", game.connect(s.alice).cancelTable(id)));
    // Last round of a short match: resolve pays the bank.
    id = await createAndJoin(game, s);
    for (let i = 0; i < 20; i++) {
      let t = await game.getTable(id);
      await (await game.connect(signerFor(s, t.turn)).bid(id, 1, 2)).wait();
      t = await game.getTable(id);
      await (await game.connect(signerFor(s, t.turn)).challenge(id)).wait();
      t = await game.getTable(id);
      const res = await fhevm.publicDecrypt([t.countHandle]);
      const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
      await passRefuteWindow();
      const cost = await measure("resolve", game.connect(s.carol).resolve(id, count, res.decryptionProof));
      if (Number((await game.getTable(id)).status) === STATUS.Finished) {
        local.push({ ...cost, label: "resolve, last round, pay bank" });
        break;
      }
    }
    expect(local).to.have.length(3);
    for (const c of local) {
      costs.push(c);
      expect(c.hcu, c.label).to.be.lessThan(GLOBAL_LIMIT);
      expect(c.depth, c.label).to.be.lessThan(DEPTH_LIMIT);
    }
  });

  it("tree-shaped sum vs linear sum over 10 dice", async function () {
    const values = [1, 2, 3, 4, 5, 6, 1, 2, 3, 4];
    const encrypt = async () => {
      const input = fhevm.createEncryptedInput(harnessAddress, s.alice.address);
      for (const v of values) input.add8(v);
      return input.encrypt();
    };
    const a = await encrypt();
    const tree = await measure(
      "count 10, tree sum",
      harness.connect(s.alice).countFor([...a.handles], a.inputProof, 3),
    );
    const b = await encrypt();
    const linear = await measure(
      "count 10, linear sum",
      harness.connect(s.alice).countLinearFor([...b.handles], b.inputProof, 3),
    );
    costs.push(tree, linear);
    expect(tree.depth).to.be.at.most(linear.depth);
  });
});
