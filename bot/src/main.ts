// Bot opponent service (spec 006): wiring, the 3-second loop and /health.
import { gameAddress, loadConfig, tokenAddress } from "./config";
import { makeChain } from "./chain";
import { makeFhe } from "./fhe";
import { makeFunding } from "./funding";
import { makeDrip } from "./drip";
import { serveHealth } from "./health";
import { errorText, log } from "./log";
import { makeLoop, newState } from "./loop";
import { makeRelay } from "./relay";

/** Block number is checked this often; a full pass runs on a new block or when a table is busy. */
const LOOP_MS = 2_000;

async function main(): Promise<void> {
  const cfg = loadConfig();
  const chain = makeChain(cfg);
  const fhe = makeFhe(cfg.rpcUrl, chain.account, [gameAddress, tokenAddress]);
  const funding = makeFunding(chain, fhe);
  const state = newState();
  const relay = makeRelay(chain.readTable);
  const loop = makeLoop(chain, fhe, funding, state, relay);

  const drip =
    cfg.dripKey && cfg.privyAppId ? makeDrip({ rpcUrl: cfg.rpcUrl, key: cfg.dripKey, privyAppId: cfg.privyAppId }) : null;
  if (!drip) log("warn", { action: "drip off (DRIP_PRIVATE_KEY or PRIVY_APP_ID missing)" });
  const server = serveHealth(cfg.port, cfg.allowedOrigins, () => ({
    address: chain.address,
    lastLoopAt: state.lastLoopAt,
    lastLoopOk: state.lastLoopOk,
    eth: state.eth,
    tokens: state.tokens,
    activeTables: state.joined.size,
  }), drip, { relay, readTable: chain.readTable, react: loop.react, isChallenging: loop.isChallenging });
  log("info", { action: `start ${chain.address} port ${cfg.port}` });

  for (let attempt = 1; ; attempt++) {
    try {
      await loop.recover();
      break;
    } catch (e) {
      log("error", { action: `recover ${attempt}`, error: errorText(e) });
      await new Promise((r) => setTimeout(r, Math.min(30_000, 2_000 * attempt)));
    }
  }

  // Lets the contract seat the bot inside createTable; retried by the tick's balance refresh path
  // only through a restart, so failures are logged loudly.
  loop.ensureAutoJoin().catch((e: unknown) => log("error", { action: "autoJoin", error: errorText(e) }));

  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  // Sepolia changes state once per block (~12 s): a cheap eth_blockNumber every 2 s, and a full pass
  // (tableCount, getTable per table) only on a new block or while a table needs the bot. This reacts
  // within ~2 s of a block and keeps RPC use low while nobody plays.
  let lastBlock = -1n;
  let busy = true;
  const tick = async () => {
    try {
      const block = await chain.pub.getBlockNumber({ cacheTime: 0 });
      if (busy || block !== lastBlock) {
        lastBlock = block;
        busy = await loop.pass();
      } else {
        state.lastLoopAt = Math.floor(Date.now() / 1000);
      }
    } catch (e) {
      state.lastLoopOk = false;
      busy = true;
      log("error", { action: "tick", error: errorText(e) });
    }
    if (!stopping) timer = setTimeout(() => void tick(), LOOP_MS);
  };
  const stop = () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    server.close();
    log("info", { action: "stop" });
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  void tick();
}

main().catch((e: unknown) => {
  log("error", { action: "fatal", error: errorText(e) });
  process.exit(1);
});
