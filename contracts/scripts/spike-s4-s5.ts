import fs from "fs";
import path from "path";
import { ethers, fhevm, network } from "hardhat";
import {
  fundEphemeralPlayer,
  gameAt,
  log,
  percentile,
  playBlindMatch,
  prepareStakes,
  refund,
  Samples,
} from "./lib/match";

// Spikes S4 (decryption latency) and S5 (gas/HCU) on the selected network.
// Plays blind short matches until RUNS public decryptions were timed (default 20).
// Writes public numbers to deployments/spikes-s4-s5.<network>.json at the repository root.
async function main(): Promise<void> {
  const runs = Number(process.env.SPIKE_RUNS ?? "20");
  await fhevm.initializeCLIApi();
  const [a] = await ethers.getSigners();
  const game = await gameAt();
  log(`network ${network.name}, LiarsDice ${await game.getAddress()}, runs ${runs}`);

  const b = await fundEphemeralPlayer(a, BigInt(runs) * 4_000_000n + 5_000_000n, "0.3");
  const samples: Samples = { publicDecryptSecs: [], userDecryptSecs: [], costs: [] };
  try {
    // Enough stake tokens for every match this run can start (10 whole tokens per match).
    await prepareStakes(game, a, BigInt(runs) * 10n);
    await prepareStakes(game, b, BigInt(runs) * 10n);
    while (samples.publicDecryptSecs.length < runs) {
      await playBlindMatch(game, a, b, samples, runs - samples.publicDecryptSecs.length);
    }
  } finally {
    await refund(b, a);
  }

  const byLabel: Record<string, { gas: string; hcu: number; depth: number; n: number }> = {};
  for (const c of samples.costs) {
    const k = c.label;
    const prev = byLabel[k];
    if (!prev || c.hcu > prev.hcu)
      byLabel[k] = { gas: c.gas.toString(), hcu: c.hcu, depth: c.depth, n: (prev?.n ?? 0) + 1 };
    else prev.n += 1;
  }
  const summary = {
    network: network.name,
    measuredAt: new Date().toISOString(),
    runs,
    publicDecryptSecs: {
      median: percentile(samples.publicDecryptSecs, 50),
      p90: percentile(samples.publicDecryptSecs, 90),
      samples: samples.publicDecryptSecs,
    },
    userDecryptSecs: {
      median: percentile(samples.userDecryptSecs, 50),
      p90: percentile(samples.userDecryptSecs, 90),
      samples: samples.userDecryptSecs,
    },
    maxCostByCall: byLabel,
  };
  const out = path.resolve(__dirname, `../../deployments/spikes-s4-s5.${network.name}.json`);
  fs.writeFileSync(out, JSON.stringify(summary, null, 2) + "\n");
  log(`wrote ${out}`);
  console.log(
    JSON.stringify(
      { publicDecryptSecs: summary.publicDecryptSecs, userDecryptSecs: summary.userDecryptSecs },
      (k, v) => (k === "samples" ? undefined : v),
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
