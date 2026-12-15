import { ethers, fhevm, network } from "hardhat";
import type { LiarsDice } from "../types";
import {
  fundEphemeralPlayer,
  gameAt,
  log,
  ownBalance,
  playBlindMatch,
  prepareStakes,
  refund,
  Samples,
} from "./lib/match";

// Full short match on the selected network: A = deployer, B = an ephemeral in-memory wallet.
// Usage: npx hardhat deploy --network sepolia && npx hardhat run scripts/smoke-match.ts --network sepolia
// (or --network localhost against `npx hardhat node`, which runs the FHEVM mock)
// Prints only public data (addresses, tx hashes, public counts, status).
async function main(): Promise<void> {
  // The FHEVM CLI API supports a Hardhat node (--network localhost, mock) or Sepolia.
  await fhevm.initializeCLIApi();
  const [a] = await ethers.getSigners();
  log(`network ${network.name}, player A ${a.address}`);

  const game: LiarsDice = await gameAt();
  log(`LiarsDice at ${await game.getAddress()}`);

  const b = await fundEphemeralPlayer(a, 25_000_000n);
  const samples: Samples = { publicDecryptSecs: [], userDecryptSecs: [], costs: [] };
  try {
    // Stakes: 10 whole test tokens each. Each player reads only their own balance.
    await prepareStakes(game, a, 10n);
    await prepareStakes(game, b, 10n);
    const before = [await ownBalance(game, a), await ownBalance(game, b)];
    const result = await playBlindMatch(game, a, b, samples);
    if (!result.finished) throw new Error(`table ${result.tableId} did not finish`);
    const after = [await ownBalance(game, a), await ownBalance(game, b)];
    const stake = 10n * (await game.UNIT());
    const aWon = result.winner === (await a.getAddress());
    const delta = [after[0] - before[0], after[1] - before[1]];
    log(`balance change: A ${delta[0]}, B ${delta[1]} (stake ${stake})`);
    const expected = aWon ? [stake, -stake] : [-stake, stake];
    if (delta[0] !== expected[0] || delta[1] !== expected[1]) throw new Error("balances did not change as expected");
    log(`SMOKE OK: table ${result.tableId} Finished, winner ${result.winner}, bank paid`);
  } finally {
    await refund(b, a);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
