import { expect } from "chai";
import { fhevm } from "hardhat";
import { deployHarness, getSigners, OwnerSession, Signers } from "./helpers";
import type { DiceHarness } from "../types";

// spec-T6 (uniform faces) and spec-T7 (count equals a plain count) on the DiceMath library
// that LiarsDice uses. Dice rolled by the harness belong to the caller, who decrypts them.

const ROLLS = 10_000;
const PER_TX = 10;
const CHI2_CRITICAL_P01_DF5 = 15.086;

function chiSquare(counts: number[], total: number): number {
  const expected = total / counts.length;
  return counts.reduce((acc, c) => acc + (c - expected) ** 2 / expected, 0);
}

async function rollAndCount(harness: DiceHarness, s: Signers): Promise<number[]> {
  const harnessAddress = await harness.getAddress();
  const session = await OwnerSession.open(s.alice, [harnessAddress]);
  const counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < ROLLS / PER_TX; i++) {
    await (await harness.connect(s.alice).rollMany(PER_TX)).wait();
    const handles = [...(await harness.lastRolls())];
    const values = await session.decrypt(handles, harnessAddress, PER_TX);
    for (const v of values) {
      expect(v).to.be.within(1, 6);
      counts[v - 1] += 1;
    }
  }
  return counts;
}

function report(label: string, counts: number[], started: number): number {
  const chi2 = chiSquare(counts, ROLLS);
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`      ${label}: faces 1..6 = ${counts.join(", ")}; chi2 = ${chi2.toFixed(3)}; ${secs}s`);
  return chi2;
}

describe("fairness", function () {
  this.timeout(30 * 60 * 1000);
  let s: Signers;
  let harness: DiceHarness;
  let harnessAddress: string;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
    ({ harness, harnessAddress } = await deployHarness());
  });

  it(`spec-T6: ${ROLLS} rolls are uniform over 1..6 (chi-square p > 0.01)`, async function () {
    const started = Date.now();
    const counts = await rollAndCount(harness, s);
    expect(report("rollDie", counts, started)).to.be.lessThan(CHI2_CRITICAL_P01_DF5);
  });

  it("spec-T7: the encrypted count equals a plain count with ones wild", async function () {
    let seed = 20261117;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let k = 0; k < 200; k++) {
      const size = 2 + rand(9); // 2..10
      const face = 2 + rand(5); // 2..6
      const dice = Array.from({ length: size }, () => 1 + rand(6));
      const input = fhevm.createEncryptedInput(harnessAddress, s.alice.address);
      for (const d of dice) input.add8(d);
      const enc = await input.encrypt();
      await (await harness.connect(s.alice).countFor([...enc.handles], enc.inputProof, face)).wait();
      const h = await harness.lastCountHandle();
      const res = await fhevm.publicDecrypt([h]);
      const expected = dice.filter((d) => d === face || d === 1).length;
      expect(Number(res.clearValues[h as `0x${string}`]), `dice ${dice} face ${face}`).to.eq(expected);
    }
  });

  it("spec-T7: edge cases (all ones, no matches, all matches)", async function () {
    const cases: { dice: number[]; face: number; expected: number }[] = [
      { dice: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], face: 6, expected: 10 },
      { dice: [2, 3, 4, 5, 2, 3, 4, 5, 2, 3], face: 6, expected: 0 },
      { dice: [6, 6, 6, 6, 6, 6, 6, 6, 6, 6], face: 6, expected: 10 },
      { dice: [1, 2], face: 2, expected: 2 },
      { dice: [3, 4], face: 2, expected: 0 },
    ];
    for (const c of cases) {
      const input = fhevm.createEncryptedInput(harnessAddress, s.alice.address);
      for (const d of c.dice) input.add8(d);
      const enc = await input.encrypt();
      await (await harness.connect(s.alice).countFor([...enc.handles], enc.inputProof, c.face)).wait();
      const h = await harness.lastCountHandle();
      const res = await fhevm.publicDecrypt([h]);
      expect(Number(res.clearValues[h as `0x${string}`])).to.eq(c.expected);
    }
  });
});
