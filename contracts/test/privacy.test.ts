import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import {
  createAndJoin,
  deployGame,
  deployHarness,
  getSigners,
  OwnerSession,
  playBlindRound,
  resolveWithProof,
  Signers,
} from "./helpers";
import type { DiceHarness, LiarsDice } from "../types";

// spec-T1..T5. These tests are never weakened, skipped or deleted.
// The only decryption attempts of someone else's dice in the whole test suite are here,
// and every one of them must FAIL.
describe("privacy", function () {
  let s: Signers;
  let game: LiarsDice;
  let gameAddress: string;
  let harness: DiceHarness; // only used to read ACL state via FHE.isAllowed / isPubliclyDecryptable

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
    ({ harness } = await deployHarness());
  });

  beforeEach(async function () {
    ({ game, gameAddress } = await deployGame());
  });

  async function handlesOf(id: bigint, owner: HardhatEthersSigner): Promise<string[]> {
    return [...(await game.connect(owner).myDice(id))];
  }

  async function expectCannotDecrypt(handles: string[], who: HardhatEthersSigner): Promise<void> {
    const session = await OwnerSession.open(who, [gameAddress]);
    for (const h of handles) {
      let decrypted = false;
      let reason = "";
      try {
        await session.decrypt([h], gameAddress);
        decrypted = true;
      } catch (e) {
        reason = (e as Error).message;
      }
      expect(decrypted, `${who.address} must not decrypt ${h}`).to.eq(false);
      // It must fail because of the ACL, not for an unrelated reason.
      expect(reason).to.match(/not authorized to user decrypt/);
    }
  }

  async function expectOwnerCanDecrypt(handles: string[], owner: HardhatEthersSigner): Promise<void> {
    const session = await OwnerSession.open(owner, [gameAddress]);
    const values = await session.decrypt(handles, gameAddress);
    for (const v of values) expect(v).to.be.within(1, 6);
  }

  async function checkAllPhasesFor(check: (id: bigint, phase: string) => Promise<void>): Promise<void> {
    const id = await createAndJoin(game, s);
    await check(id, "before any bid");
    await (await game.connect(s.alice).bid(id, 1, 2)).wait();
    await check(id, "after a bid");
    await (await game.connect(s.bob).challenge(id)).wait();
    await check(id, "during Revealing");
    await resolveWithProof(game, id, s.bob);
    await check(id, "after resolve");
  }

  it("spec-T1: the opponent cannot decrypt a player's dice in any phase", async function () {
    const seen: { alice: string[]; bob: string[] } = { alice: [], bob: [] };
    await checkAllPhasesFor(async (id) => {
      const a = await handlesOf(id, s.alice);
      const b = await handlesOf(id, s.bob);
      seen.alice.push(...a);
      seen.bob.push(...b);
      await expectOwnerCanDecrypt(a, s.alice);
      await expectOwnerCanDecrypt(b, s.bob);
      await expectCannotDecrypt(a, s.bob);
      await expectCannotDecrypt(b, s.alice);
    });
    // Old rounds' dice stay closed to the opponent after a new roll.
    await expectCannotDecrypt([...new Set(seen.alice)], s.bob);
    await expectCannotDecrypt([...new Set(seen.bob)], s.alice);
  });

  it("spec-T2: after a challenge only the count is publicly decryptable", async function () {
    const id = await createAndJoin(game, s);
    const dice = [...(await handlesOf(id, s.alice)), ...(await handlesOf(id, s.bob))];
    await (await game.connect(s.alice).bid(id, 1, 2)).wait();
    await (await game.connect(s.bob).challenge(id)).wait();
    const t = await game.getTable(id);

    expect(await harness.isPublic(t.countHandle)).to.eq(true);
    const res = await fhevm.publicDecrypt([t.countHandle]);
    expect(Number(res.clearValues[t.countHandle as `0x${string}`])).to.be.within(0, 10);

    for (const h of dice) {
      expect(await harness.isPublic(h)).to.eq(false);
      let decrypted = false;
      let reason = "";
      try {
        await fhevm.publicDecrypt([h]);
        decrypted = true;
      } catch (e) {
        reason = (e as Error).message;
      }
      expect(decrypted, `die ${h} must not be publicly decryptable`).to.eq(false);
      expect(reason).to.match(/not allowed for public decryption/);
    }

    // Still true after resolve and the next roll.
    await resolveWithProof(game, id, s.carol);
    for (const h of dice) expect(await harness.isPublic(h)).to.eq(false);
    const next = [...(await handlesOf(id, s.alice)), ...(await handlesOf(id, s.bob))];
    for (const h of next) expect(await harness.isPublic(h)).to.eq(false);
  });

  it("spec-T3: a third party cannot decrypt any die in any phase", async function () {
    await checkAllPhasesFor(async (id) => {
      await expectCannotDecrypt(await handlesOf(id, s.alice), s.carol);
      await expectCannotDecrypt(await handlesOf(id, s.bob), s.carol);
    });
  });

  it("spec-T4: every die is allowed exactly for {contract, owner}; the count for the contract and public", async function () {
    const id = await createAndJoin(game, s);
    const owners: { owner: HardhatEthersSigner; other: HardhatEthersSigner }[] = [
      { owner: s.alice, other: s.bob },
      { owner: s.bob, other: s.alice },
    ];
    const history: { h: string; owner: HardhatEthersSigner; other: HardhatEthersSigner }[] = [];
    for (let round = 0; round < 2; round++) {
      for (const { owner, other } of owners) {
        for (const h of await handlesOf(id, owner)) history.push({ h, owner, other });
      }
      if (round === 0) await playBlindRound(game, id, s);
    }
    for (const { h, owner, other } of history) {
      expect(await harness.isAllowedFor(h, gameAddress), "contract").to.eq(true);
      expect(await harness.isAllowedFor(h, owner.address), "owner").to.eq(true);
      expect(await harness.isAllowedFor(h, other.address), "opponent").to.eq(false);
      expect(await harness.isAllowedFor(h, s.carol.address), "third party").to.eq(false);
      expect(await harness.isAllowedFor(h, s.deployer.address), "deployer").to.eq(false);
      expect(await harness.isAllowedFor(h, ethers.ZeroAddress), "zero").to.eq(false);
      expect(await harness.isPublic(h), "die public").to.eq(false);
    }

    // The count (behaviour recorded by acl-probe.test.ts).
    await (await game.connect(signerOnTurn(await game.getTable(id))).bid(id, 1, 2)).wait();
    await (await game.connect(signerOnTurn(await game.getTable(id))).challenge(id)).wait();
    const { countHandle } = await game.getTable(id);
    expect(await harness.isAllowedFor(countHandle, gameAddress)).to.eq(true);
    expect(await harness.isPublic(countHandle)).to.eq(true);
    for (const a of [s.alice, s.bob, s.carol, s.deployer]) {
      expect(await harness.isAllowedFor(countHandle, a.address)).to.eq(false);
    }

    function signerOnTurn(t: { turn: bigint }): HardhatEthersSigner {
      return Number(t.turn) === 0 ? s.alice : s.bob;
    }
  });

  it("spec-T5: no event carries a value derived from dice other than the public count", async function () {
    // Static check of the ABI: the only dice-related fields allowed are Resolved.count
    // (the public count) and Challenged.countHandle (a public handle, not a value).
    // PublicDecryptionVerified is emitted by FHE.checkSignatures inside resolve; it carries the
    // count handle and the ABI-encoded public count, and is checked dynamically below.
    const allowedBytes32 = new Set(["Challenged.countHandle"]);
    const allowedBytes = new Set([
      "PublicDecryptionVerified.abiEncodedCleartexts",
      "PublicDecryptionVerified.handlesList",
    ]);
    const eventFields: string[] = [];
    for (const fragment of game.interface.fragments) {
      if (fragment.type !== "event") continue;
      const ev = fragment as unknown as { name: string; inputs: { name: string; type: string }[] };
      for (const input of ev.inputs) {
        eventFields.push(`${ev.name}.${input.name}:${input.type}`);
        if (input.type === "bytes32") expect(allowedBytes32.has(`${ev.name}.${input.name}`)).to.eq(true);
        const isDynamicBytes = input.type.startsWith("bytes") && input.type !== "bytes32";
        if (isDynamicBytes)
          expect(allowedBytes.has(`${ev.name}.${input.name}`), `${ev.name}.${input.name}`).to.eq(true);
      }
    }
    expect(eventFields.sort()).to.deep.eq(
      [
        "BidPlaced.bidder:uint8",
        "BidPlaced.deadline:uint64",
        "BidPlaced.face:uint8",
        "BidPlaced.quantity:uint8",
        "BidPlaced.tableId:uint256",
        "Challenged.challenger:uint8",
        "Challenged.countHandle:bytes32",
        "Challenged.tableId:uint256",
        "Joined.opponent:address",
        "Joined.tableId:uint256",
        "MatchFinished.tableId:uint256",
        "MatchFinished.winner:address",
        "PublicDecryptionVerified.abiEncodedCleartexts:bytes",
        "PublicDecryptionVerified.handlesList:bytes32[]",
        "Resolved.bidWasTrue:bool",
        "Resolved.count:uint8",
        "Resolved.loser:uint8",
        "Resolved.round:uint32",
        "Resolved.tableId:uint256",
        "RoundStarted.deadline:uint64",
        "RoundStarted.diceLeft0:uint8",
        "RoundStarted.diceLeft1:uint8",
        "RoundStarted.round:uint32",
        "RoundStarted.starter:uint8",
        "RoundStarted.tableId:uint256",
        "TableCreated.creator:address",
        "TableCreated.lossLimit:uint8",
        "TableCreated.stakePreset:uint8",
        "TableCreated.tableId:uint256",
        // Spec 002 stake events (owner decision 2026-11-22): table id and address only.
        "StakeCollected.tableId:uint256",
        "StakeCollected.player:address",
        "StakesConfirmed.tableId:uint256",
        "StakeRefunded.tableId:uint256",
        "StakeRefunded.player:address",
        "TableCancelled.tableId:uint256",
        "BankPaid.tableId:uint256",
        "BankPaid.winner:address",
        "TimeoutClaimed.tableId:uint256",
        "TimeoutClaimed.winner:address",
      ].sort(),
    );

    // Dynamic check over a whole match: no emitted log data contains a die handle,
    // and Resolved.count equals the public decryption of the count handle.
    const id = await createAndJoin(game, s);
    const dieHandles = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const t = await game.getTable(id);
      if (Number(t.status) === 5) break;
      for (const h of await handlesOf(id, s.alice)) dieHandles.add(h.toLowerCase().slice(2));
      for (const h of await handlesOf(id, s.bob)) dieHandles.add(h.toLowerCase().slice(2));
      await playBlindRound(game, id, s);
    }
    const logs = await ethers.provider.getLogs({ address: gameAddress, fromBlock: 0 });
    for (const log of logs) {
      const blob = (log.data + log.topics.join("")).toLowerCase();
      for (const h of dieHandles) expect(blob.includes(h), "event contains a die handle").to.eq(false);
    }
    const challenged = await game.queryFilter(game.filters.Challenged(id));
    const resolved = await game.queryFilter(game.filters.Resolved(id));
    expect(resolved.length).to.eq(challenged.length);
    const coder = ethers.AbiCoder.defaultAbiCoder();
    const allVerified = logs
      .map((l) => game.interface.parseLog(l))
      .filter((p) => p?.name === "PublicDecryptionVerified");
    // Two kinds only (owner decision 2026-11-22). Exactly one per table carries exactly that
    // table's two stake-received flags with abi.encode(true, true) (spec 002 FR-009); every
    // other one matches a Resolved one to one, as checked below.
    const stakeFlags = [...(await game.getTable(id)).stakeOkHandles].map((h) => h.toLowerCase());
    const isStakeCheck = (p: (typeof allVerified)[number]) =>
      [...p!.args.handlesList].map((h: string) => h.toLowerCase()).join() === stakeFlags.join();
    const stakeChecks = allVerified.filter(isStakeCheck);
    expect(stakeChecks.length, "one stake check per table").to.eq(1);
    expect(stakeChecks[0]!.args.abiEncodedCleartexts).to.eq(coder.encode(["bool", "bool"], [true, true]));
    const verified = allVerified.filter((p) => !isStakeCheck(p));
    expect(verified.length).to.eq(resolved.length);
    for (let i = 0; i < resolved.length; i++) {
      const handle = challenged[i].args.countHandle;
      const res = await fhevm.publicDecrypt([handle]);
      expect(BigInt(resolved[i].args.count)).to.eq(BigInt(res.clearValues[handle as `0x${string}`] as bigint));
      // The library event carries exactly [count handle] and abi.encode(count), nothing else.
      expect([...verified[i]!.args.handlesList]).to.deep.eq([handle]);
      expect(verified[i]!.args.abiEncodedCleartexts).to.eq(coder.encode(["uint256"], [resolved[i].args.count]));
    }
  });
});
