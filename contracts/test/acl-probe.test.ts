import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { createTable, deployGame, deployHarness, getSigners, Signers } from "./helpers";
import type { DiceHarness } from "../types";

// Regression test for the ACL behaviour that spec-T4 relies on.
describe("acl-probe", function () {
  let s: Signers;
  let harness: DiceHarness;
  let harnessAddress: string;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
    ({ harness, harnessAddress } = await deployHarness());
  });

  it("a rolled die is allowed for the harness and the caller only, and is not public", async function () {
    await (await harness.connect(s.alice).rollMany(1)).wait();
    const [h] = await harness.lastRolls();
    expect(await harness.isAllowedFor(h, harnessAddress)).to.eq(true);
    expect(await harness.isAllowedFor(h, s.alice.address)).to.eq(true);
    expect(await harness.isAllowedFor(h, s.bob.address)).to.eq(false);
    expect(await harness.isAllowedFor(h, ethers.ZeroAddress)).to.eq(false);
    expect(await harness.isPublic(h)).to.eq(false);
  });

  it("a publicly decryptable count is allowed only for the harness; public access shows only in isPublic", async function () {
    const input = await fhevm.createEncryptedInput(harnessAddress, s.alice.address).add8(1).add8(3).add8(6).encrypt();
    await (await harness.connect(s.alice).countFor([...input.handles], input.inputProof, 3)).wait();
    const h = await harness.lastCountHandle();
    const observed = {
      harness: await harness.isAllowedFor(h, harnessAddress),
      caller: await harness.isAllowedFor(h, s.alice.address),
      unrelated: await harness.isAllowedFor(h, s.carol.address),
      zero: await harness.isAllowedFor(h, ethers.ZeroAddress),
      isPublic: await harness.isPublic(h),
    };
    console.log("      observed ACL for a public handle:", JSON.stringify(observed));
    expect(observed).to.deep.eq({ harness: true, caller: false, unrelated: false, zero: false, isPublic: true });
  });

  it("a stake flag is public and allowed only for the game; a balance is readable by its owner only", async function () {
    const { game, gameAddress, token, tokenAddress } = await deployGame();
    // Handles are derived from the computation: two accounts with the same public history (same
    // mints, same stake) share a balance handle. Give Alice a history of her own.
    await (await token.mint(s.alice.address, 7n)).wait();
    const id = await createTable(game, s.alice);
    await (await game.connect(s.bob).joinTable(id)).wait();
    const t = await game.getTable(id);
    for (const h of t.stakeOkHandles) {
      expect(await harness.isPublic(h)).to.eq(true);
      expect(await harness.isAllowedFor(h, gameAddress)).to.eq(true);
      for (const a of [s.alice, s.bob, s.carol, s.deployer]) {
        expect(await harness.isAllowedFor(h, a.address)).to.eq(false);
      }
    }
    const aliceBalance = await token.confidentialBalanceOf(s.alice.address);
    expect(await harness.isPublic(aliceBalance)).to.eq(false);
    expect(await harness.isAllowedFor(aliceBalance, s.alice.address)).to.eq(true);
    for (const a of [s.bob, s.carol, s.deployer]) {
      expect(await harness.isAllowedFor(aliceBalance, a.address)).to.eq(false);
    }
    // The game holds the bank, and nobody but the game may read the game's balance.
    const bank = await token.confidentialBalanceOf(gameAddress);
    expect(await harness.isPublic(bank)).to.eq(false);
    for (const a of [s.alice, s.bob, s.carol]) {
      expect(await harness.isAllowedFor(bank, a.address)).to.eq(false);
    }
    await expect(fhevm.userDecryptEuint(FhevmType.euint64, aliceBalance, tokenAddress, s.carol)).to.be.rejected;
  });
});
