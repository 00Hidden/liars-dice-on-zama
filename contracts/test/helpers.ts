import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { ethers, fhevm } from "hardhat";
import type { DiceHarness, LiarsDice, TestStakeToken } from "../types";

// Privacy rule for every test helper: a die is only ever decrypted by its owner.
// The only exceptions are the explicit negative tests in privacy.test.ts, which expect failure.

export type Signers = {
  deployer: HardhatEthersSigner;
  alice: HardhatEthersSigner; // creator, player index 0
  bob: HardhatEthersSigner; // opponent, player index 1
  carol: HardhatEthersSigner; // third party
};

export const SHORT = 3;
export const CLASSIC = 5;
export const PRESET = 10;

export async function getSigners(): Promise<Signers> {
  const s = await ethers.getSigners();
  return { deployer: s[0], alice: s[1], bob: s[2], carol: s[3] };
}

/** Whole test tokens every player starts a test with. */
export const START_TOKENS = 1000n;
/** Base units per whole token (the test token has 6 decimals, like cUSDTMock). */
export const UNIT = 1_000_000n;

export type Deployed = { game: LiarsDice; gameAddress: string; token: TestStakeToken; tokenAddress: string };

/**
 * Deploys the test token and the game. Alice and Bob get START_TOKENS each and make the game their
 * operator; Carol gets nothing.
 */
export async function deployGame(): Promise<Deployed> {
  const token = (await (await ethers.getContractFactory("TestStakeToken")).deploy()) as unknown as TestStakeToken;
  await token.waitForDeployment();
  const tokenAddress = await token.getAddress();
  const factory = await ethers.getContractFactory("LiarsDice");
  const game = (await factory.deploy(tokenAddress)) as unknown as LiarsDice;
  await game.waitForDeployment();
  const gameAddress = await game.getAddress();
  const s = await getSigners();
  for (const player of [s.alice, s.bob]) await fund(token, gameAddress, player, START_TOKENS);
  return { game, gameAddress, token, tokenAddress };
}

/** Mints whole tokens to `player` and makes the game their operator for a day. */
export async function fund(
  token: TestStakeToken,
  gameAddress: string,
  player: HardhatEthersSigner,
  wholeTokens: bigint,
): Promise<void> {
  if (wholeTokens > 0n) await (await token.mint(player.address, wholeTokens * UNIT)).wait();
  const until = (await latestTimestamp()) + 86_400n;
  await (await token.connect(player).setOperator(gameAddress, until)).wait();
}

/** The owner's own token balance in base units, decrypted by the owner. */
export async function balanceOf(token: TestStakeToken, owner: HardhatEthersSigner): Promise<bigint> {
  const tokenAddress = await token.getAddress();
  const handle = await token.confidentialBalanceOf(owner.address);
  if (BigInt(handle) === 0n) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint64, handle, tokenAddress, owner);
}

/** Public decryption of both stake flags, then confirmStakes sent by `caller`. Returns the flags. */
export async function confirmStakes(
  game: LiarsDice,
  tableId: bigint,
  caller: HardhatEthersSigner,
): Promise<[boolean, boolean]> {
  const t = await game.getTable(tableId);
  const handles = [...t.stakeOkHandles];
  const res = await fhevm.publicDecrypt(handles);
  const ok0 = Boolean(res.clearValues[handles[0] as `0x${string}`]);
  const ok1 = Boolean(res.clearValues[handles[1] as `0x${string}`]);
  await (await game.connect(caller).confirmStakes(tableId, ok0, ok1, res.decryptionProof)).wait();
  return [ok0, ok1];
}

export async function increaseTime(seconds: number): Promise<void> {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

export async function deployHarness(): Promise<{ harness: DiceHarness; harnessAddress: string }> {
  const factory = await ethers.getContractFactory("DiceHarness");
  const harness = (await factory.deploy()) as unknown as DiceHarness;
  await harness.waitForDeployment();
  return { harness, harnessAddress: await harness.getAddress() };
}

/** Creates a table as `creator` and returns its id. */
export async function createTable(
  game: LiarsDice,
  creator: HardhatEthersSigner,
  lossLimit = SHORT,
  preset = PRESET,
  invitee: string = ethers.ZeroAddress,
): Promise<bigint> {
  const tx = await game.connect(creator).createTable(preset, lossLimit, invitee);
  const receipt = await tx.wait();
  for (const log of receipt!.logs) {
    const parsed = game.interface.parseLog(log);
    if (parsed?.name === "TableCreated") return parsed.args.tableId as bigint;
  }
  throw new Error("TableCreated not emitted");
}

export async function createAndJoin(game: LiarsDice, s: Signers, lossLimit = SHORT, preset = PRESET): Promise<bigint> {
  const id = await createTable(game, s.alice, lossLimit, preset);
  await (await game.connect(s.bob).joinTable(id)).wait();
  await confirmStakes(game, id, s.bob);
  return id;
}

export async function latestTimestamp(): Promise<bigint> {
  const block = await ethers.provider.getBlock("latest");
  return BigInt(block!.timestamp);
}

/**
 * One user-decryption session for one signer: one keypair and one EIP-712 signature,
 * reused for batched decryption of that signer's own handles.
 */
export class OwnerSession {
  private constructor(
    private readonly signer: HardhatEthersSigner,
    private readonly contracts: string[],
    private readonly keypair: { publicKey: string; privateKey: string },
    private readonly signature: string,
    private readonly start: number,
    private readonly days: number,
  ) {}

  static async open(signer: HardhatEthersSigner, contracts: string[]): Promise<OwnerSession> {
    const keypair = fhevm.generateKeypair();
    const start = Math.floor(Date.now() / 1000);
    const days = 1;
    const eip712 = fhevm.createEIP712(keypair.publicKey, contracts, start, days);
    const signature = await signer.signTypedData(
      eip712.domain,
      { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
      eip712.message,
    );
    return new OwnerSession(signer, contracts, keypair, signature, start, days);
  }

  /** Decrypts handles of one contract in batches. Rejects if the signer is not allowed. */
  async decrypt(handles: string[], contractAddress: string, batch = 10): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < handles.length; i += batch) {
      const chunk = handles.slice(i, i + batch);
      const res = await fhevm.userDecrypt(
        chunk.map((handle) => ({ handle, contractAddress })),
        this.keypair.privateKey,
        this.keypair.publicKey,
        this.signature,
        this.contracts,
        this.signer.address,
        this.start,
        this.days,
      );
      for (const h of chunk) out.push(Number(res[h as `0x${string}`]));
    }
    return out;
  }
}

/** The caller's own dice for the current round, decrypted by the caller. */
export async function ownDice(game: LiarsDice, tableId: bigint, owner: HardhatEthersSigner): Promise<number[]> {
  const gameAddress = await game.getAddress();
  const handles = await game.connect(owner).myDice(tableId);
  const session = await OwnerSession.open(owner, [gameAddress]);
  return session.decrypt([...handles], gameAddress);
}

/** Skips the window in which only the challenged bidder may resolve (REFUTE_WINDOW). */
export async function passRefuteWindow(): Promise<void> {
  await ethers.provider.send("evm_increaseTime", [61]);
  await ethers.provider.send("evm_mine", []);
}

/** Public decryption of the challenge count, then resolve sent by `resolver`. Returns the count. */
export async function resolveWithProof(
  game: LiarsDice,
  tableId: bigint,
  resolver: HardhatEthersSigner,
): Promise<number> {
  const t = await game.getTable(tableId);
  const res = await fhevm.publicDecrypt([t.countHandle]);
  const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
  await passRefuteWindow();
  await (await game.connect(resolver).resolve(tableId, count, res.decryptionProof)).wait();
  return count;
}

export function signerFor(s: Signers, index: number | bigint): HardhatEthersSigner {
  return Number(index) === 0 ? s.alice : s.bob;
}

export const STATUS = { None: 0, Waiting: 1, Funding: 2, Active: 3, Revealing: 4, Finished: 5, Cancelled: 6 } as const;

/**
 * Plays one round blindly (no die values used): the player on turn bids (1, 2) if there is no bid,
 * the other player challenges, then `resolver` (default: the challenger) resolves.
 * Returns the public result of the round.
 */
export async function playBlindRound(
  game: LiarsDice,
  tableId: bigint,
  s: Signers,
  resolver?: HardhatEthersSigner,
): Promise<{ count: number; loser: number; bidWasTrue: boolean }> {
  let t = await game.getTable(tableId);
  await (await game.connect(signerFor(s, t.turn)).bid(tableId, 1, 2)).wait();
  t = await game.getTable(tableId);
  const challenger = signerFor(s, t.turn);
  await (await game.connect(challenger).challenge(tableId)).wait();
  t = await game.getTable(tableId);
  const res = await fhevm.publicDecrypt([t.countHandle]);
  const count = Number(res.clearValues[t.countHandle as `0x${string}`]);
  await passRefuteWindow();
  const tx = await game.connect(resolver ?? challenger).resolve(tableId, count, res.decryptionProof);
  const receipt = await tx.wait();
  for (const log of receipt!.logs) {
    const parsed = game.interface.parseLog(log);
    if (parsed?.name === "Resolved") {
      return { count, loser: Number(parsed.args.loser), bidWasTrue: parsed.args.bidWasTrue as boolean };
    }
  }
  throw new Error("Resolved not emitted");
}

/** Plays blind rounds until the table is Finished. */
export async function playToFinish(game: LiarsDice, tableId: bigint, s: Signers): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const t = await game.getTable(tableId);
    if (Number(t.status) === STATUS.Finished) return;
    await playBlindRound(game, tableId, s);
  }
  throw new Error("match did not finish in 20 rounds");
}
