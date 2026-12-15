import { ethers, fhevm, network } from "hardhat";
import type { Signer, TransactionReceipt, ContractTransactionResponse } from "ethers";
import type { LiarsDice } from "../../types";

// Shared by smoke-match.ts and spike-s4-s5.ts.
// Constitution I: the scripts play blind (bids never depend on dice), never decrypt player B's dice,
// and never print any die value. Only player A (the deployer) may decrypt its own dice, to time it.

export type Cost = { label: string; gas: bigint; hcu: number; depth: number };
export type Samples = { publicDecryptSecs: number[]; userDecryptSecs: number[]; costs: Cost[] };

const STATUS_FINISHED = 5;

export function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

async function send(
  label: string,
  txp: Promise<ContractTransactionResponse>,
  samples?: Samples,
): Promise<TransactionReceipt> {
  const tx = await txp;
  const receipt = (await tx.wait())!;
  let hcu = 0;
  let depth = 0;
  try {
    const info = fhevm.computeTransactionHCU(receipt);
    hcu = Number(info.globalHCU);
    depth = Number(info.maxHCUDepth);
  } catch {
    // HCU parsing is best effort
  }
  samples?.costs.push({ label, gas: receipt.gasUsed, hcu, depth });
  log(`${label}: tx ${receipt.hash} gas ${receipt.gasUsed} HCU ${hcu} depth ${depth}`);
  return receipt;
}

/** Public decryption with retries (the relayer may need some time after the challenge). */
async function publicDecryptWithRetry(
  handle: string,
  timeoutSecs = 600,
): Promise<{ count: number; proof: string; secs: number }> {
  const started = Date.now();
  let lastError = "";
  while ((Date.now() - started) / 1000 < timeoutSecs) {
    try {
      const res = await fhevm.publicDecrypt([handle]);
      return {
        count: Number(res.clearValues[handle as `0x${string}`]),
        proof: res.decryptionProof,
        secs: (Date.now() - started) / 1000,
      };
    } catch (e) {
      lastError = (e as Error).message.slice(0, 160);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(`public decryption timed out after ${timeoutSecs}s: ${lastError}`);
}

/** Public decryption of the two stake flags, with retries. */
async function publicDecryptFlags(
  handles: string[],
  timeoutSecs = 600,
): Promise<{ values: boolean[]; proof: string; secs: number }> {
  const started = Date.now();
  let lastError = "";
  while ((Date.now() - started) / 1000 < timeoutSecs) {
    try {
      const res = await fhevm.publicDecrypt(handles);
      return {
        values: handles.map((h) => Boolean(res.clearValues[h as `0x${string}`])),
        proof: res.decryptionProof,
        secs: (Date.now() - started) / 1000,
      };
    } catch (e) {
      lastError = (e as Error).message.slice(0, 160);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(`public decryption of stake flags timed out after ${timeoutSecs}s: ${lastError}`);
}

const WRAPPER_ABI = [
  "function wrap(address to, uint256 amount)",
  "function underlying() view returns (address)",
  "function decimals() view returns (uint8)",
  "function setOperator(address operator, uint48 until)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
];
const UNDERLYING_ABI = [
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

/**
 * Gives `player` `wholeTokens` stake tokens and makes the game their operator for a day.
 * Sepolia: mint the underlying test ERC-20 and wrap it (Zama's cUSDTMock). Elsewhere: the local test token.
 */
export async function prepareStakes(game: LiarsDice, player: Signer, wholeTokens: bigint): Promise<void> {
  const tokenAddress = await game.TOKEN();
  const gameAddress = await game.getAddress();
  const me = await player.getAddress();
  const amount = wholeTokens * (await game.UNIT());
  const until = Math.floor(Date.now() / 1000) + 86_400;
  if (network.name === "sepolia") {
    const wrapper = new ethers.Contract(tokenAddress, WRAPPER_ABI, player);
    const underlying = new ethers.Contract(await wrapper.underlying(), UNDERLYING_ABI, player);
    await (await underlying.mint(me, amount)).wait();
    await (await underlying.approve(tokenAddress, amount)).wait();
    await (await wrapper.wrap(me, amount)).wait();
    await (await wrapper.setOperator(gameAddress, until)).wait();
  } else {
    const token = await ethers.getContractAt("TestStakeToken", tokenAddress, player);
    await (await token.mint(me, amount)).wait();
    await (await token.setOperator(gameAddress, until)).wait();
  }
  log(`stake tokens ready for ${me}`);
}

/** The player's own stake-token balance in base units, decrypted by the player. */
export async function ownBalance(game: LiarsDice, player: Signer): Promise<bigint> {
  const tokenAddress = await game.TOKEN();
  const me = await player.getAddress();
  const token = new ethers.Contract(tokenAddress, WRAPPER_ABI, player);
  const handle = (await token.confidentialBalanceOf(me)) as string;
  if (BigInt(handle) === 0n) return 0n;
  const keypair = fhevm.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const eip712 = fhevm.createEIP712(keypair.publicKey, [tokenAddress], start, 1);
  const signature = await player.signTypedData(
    eip712.domain,
    { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
    eip712.message,
  );
  const res = await fhevm.userDecrypt(
    [{ handle, contractAddress: tokenAddress }],
    keypair.privateKey,
    keypair.publicKey,
    signature,
    [tokenAddress],
    me,
    start,
    1,
  );
  return BigInt(res[handle as `0x${string}`] as bigint);
}

/** Player A decrypts its own dice (values stay in memory and are never printed). Returns seconds. */
async function timeOwnDecrypt(game: LiarsDice, tableId: bigint, a: Signer): Promise<number> {
  const gameAddress = await game.getAddress();
  const owner = await a.getAddress();
  const handles = [...(await game.connect(a).myDice(tableId))];
  const started = Date.now();
  const keypair = fhevm.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const eip712 = fhevm.createEIP712(keypair.publicKey, [gameAddress], start, 1);
  const signature = await a.signTypedData(
    eip712.domain,
    { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
    eip712.message,
  );
  const res = await fhevm.userDecrypt(
    handles.map((handle) => ({ handle, contractAddress: gameAddress })),
    keypair.privateKey,
    keypair.publicKey,
    signature,
    [gameAddress],
    owner,
    start,
    1,
  );
  const ok = handles.every((h) => {
    const v = Number(res[h as `0x${string}`]);
    return v >= 1 && v <= 6;
  });
  if (!ok) throw new Error("own dice decrypted outside 1..6");
  return (Date.now() - started) / 1000;
}

/**
 * Plays one blind short match between A (creator) and B and returns when it is Finished
 * (or when `maxRounds` rounds were played).
 */
export async function playBlindMatch(
  game: LiarsDice,
  a: Signer,
  b: Signer,
  samples: Samples,
  maxRounds = 10,
): Promise<{ tableId: bigint; finished: boolean; winner: string }> {
  const receipt = await send("createTable", game.connect(a).createTable(10, 3, ethers.ZeroAddress), samples);
  let tableId = 0n;
  for (const l of receipt.logs) {
    const p = game.interface.parseLog(l);
    if (p?.name === "TableCreated") tableId = p.args.tableId as bigint;
  }
  log(`table ${tableId} created`);
  await send("joinTable (stake)", game.connect(b).joinTable(tableId), samples);

  // Both "stake arrived" flags are public: decrypt them and start the match.
  const funding = await game.getTable(tableId);
  const flags = await publicDecryptFlags([...funding.stakeOkHandles]);
  log(`stake flags: ${flags.values.join(", ")} (${flags.secs.toFixed(1)}s)`);
  await send(
    "confirmStakes (roll 10 dice)",
    game.connect(a).confirmStakes(tableId, flags.values[0], flags.values[1], flags.proof),
    samples,
  );

  const players = [a, b];
  for (let round = 0; round < maxRounds; round++) {
    let t = await game.getTable(tableId);
    if (Number(t.status) === STATUS_FINISHED) break;

    samples.userDecryptSecs.push(await timeOwnDecrypt(game, tableId, a));

    const bidder = players[Number(t.turn)];
    await send("bid (1, 2)", game.connect(bidder).bid(tableId, 1, 2), samples);
    t = await game.getTable(tableId);
    const challenger = players[Number(t.turn)];
    await send("challenge", game.connect(challenger).challenge(tableId), samples);
    t = await game.getTable(tableId);

    const dec = await publicDecryptWithRetry(t.countHandle);
    samples.publicDecryptSecs.push(dec.secs);
    const r = await send("resolve", game.connect(challenger).resolve(tableId, dec.count, dec.proof), samples);
    for (const l of r.logs) {
      const p = game.interface.parseLog(l);
      if (p?.name === "Resolved") {
        log(
          `round ${p.args.round}: public count ${p.args.count}, bid was ${p.args.bidWasTrue ? "true" : "false"}, loser ${p.args.loser}`,
        );
      }
    }
  }
  const t = await game.getTable(tableId);
  const finished = Number(t.status) === STATUS_FINISHED;
  log(`table ${tableId} status ${t.status}${finished ? `, winner ${t.winner}` : ""}`);
  return { tableId, finished, winner: t.winner };
}

/** Creates an in-memory player B funded by A. Its key is never printed or stored. */
export async function fundEphemeralPlayer(a: Signer, gasBudget: bigint, capEth = "0.1"): Promise<Signer> {
  const b = ethers.Wallet.createRandom().connect(ethers.provider);
  const fee = await ethers.provider.getFeeData();
  const perGas = fee.maxFeePerGas ?? fee.gasPrice ?? ethers.parseUnits("20", "gwei");
  let amount = (gasBudget * perGas * 12n) / 10n;
  const cap = ethers.parseEther(capEth);
  // Floor: Sepolia fees can be near zero and then spike mid-match.
  const floor = ethers.parseEther("0.005");
  if (amount < floor) amount = floor;
  if (amount > cap) amount = cap;
  log(`funding ephemeral player B ${b.address} with ${ethers.formatEther(amount)} ETH`);
  await (await a.sendTransaction({ to: b.address, value: amount })).wait();
  return b;
}

/** Sends what is left on B back to A. */
export async function refund(b: Signer, a: Signer): Promise<void> {
  const balance = await ethers.provider.getBalance(await b.getAddress());
  const fee = await ethers.provider.getFeeData();
  const perGas = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
  const cost = 21000n * perGas * 2n;
  if (balance <= cost) return;
  await (
    await b.sendTransaction({
      to: await a.getAddress(),
      value: balance - cost,
      gasLimit: 21000n,
      maxFeePerGas: perGas * 2n,
      maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? undefined,
    })
  ).wait();
  log(`returned ${ethers.formatEther(balance - cost)} ETH from B to A`);
}

export async function gameAt(): Promise<LiarsDice> {
  const { deployments } = await import("hardhat");
  const d = await deployments.get("LiarsDice");
  return (await ethers.getContractAt("LiarsDice", d.address)) as unknown as LiarsDice;
}

export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const sorted = [...xs].sort((x, y) => x - y);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}
