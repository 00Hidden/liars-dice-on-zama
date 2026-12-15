// One pass of the bot (spec 006 research R3, R4): discover invitations, follow its tables, act.
import { BOT_PARAMS } from "@/bot/params";
import { decide } from "@/bot/brain";
import type { Face } from "@/game-screen/types";
import { gameAddress, liarsDiceAbi, UNIT } from "./config";
import type { Chain } from "./chain";
import {
  botIndex,
  botInput,
  nextAction,
  positionKey,
  Status,
  syncHistory,
  type TableView,
  type TrackedTable,
} from "./core";
import type { Fhe } from "./fhe";
import type { Funding } from "./funding";
import { MIN_ETH } from "./health";
import { bidMessage, BID_TYPES, nextBid, toCall, type SignedBid } from "@/game/onchain/signedBids";
import type { Relay } from "./relay";
import { errorText, log } from "./log";

/** How far back a restart looks for the bot's own tables (research R3, by getTable). */
export const RECOVERY_WINDOW = 300n;
/** Balances are refreshed at most this often (seconds). */
const BALANCE_EVERY = 60;

export type BotState = {
  lastSeenTableId: bigint;
  tables: Map<string, TrackedTable>;
  /** Table ids the bot has joined (or plays in), for FR-002. */
  joined: Set<string>;
  lastLoopAt: number;
  lastLoopOk: boolean;
  eth: bigint | null;
  tokens: bigint | null;
  operator: boolean;
  balancesAt: number;
};

export function newState(): BotState {
  return {
    lastSeenTableId: 0n,
    tables: new Map(),
    joined: new Set(),
    lastLoopAt: Math.floor(Date.now() / 1000),
    lastLoopOk: true,
    eth: null,
    tokens: null,
    operator: false,
    balancesAt: 0,
  };
}

const now = () => Math.floor(Date.now() / 1000);
let lowGasWarnedAt = 0;

function track(t: TableView, id: bigint): TrackedTable {
  return {
    id,
    creator: t.players[0],
    diceRound: 0,
    ownDice: null,
    history: [],
    historyRound: t.round,
    thinkKey: null,
    thinkUntil: null,
  };
}

const isLive = (s: number) => s === Status.Funding || s === Status.Active || s === Status.Revealing;

/** Seconds the bot's off-chain bid may stay unanswered before it is posted on-chain, which starts
 *  the player's clock and makes the bid survive a restart. */
const POST_AFTER = 30;
/** After a start the relay is empty: give clients a moment to send again what they hold. */
const RESYNC_GRACE = 8;

export function makeLoop(chain: Chain, fhe: Fhe, funding: Funding, state: BotState, relay: Relay) {
  const bot = chain.address;
  const startedAt = now();
  /** `${tableId}:${round}:${seq}` → when the bot signed that bid. */
  const signedAt = new Map<string, number>();
  /** Other players' tables that still wait for an opponent or for the stake check (id → first seen).
   *  The bot sends their stake check: anyone may, and its decryption SDK is already warm, so a
   *  match between two people starts one block after the second sits down. */
  const helping = new Map<string, number>();
  const HELP_MAX_AGE = 3600;
  /** Tables where the bot's challenge is on its way to the chain (`${tableId}:${round}`). */
  const challenging = new Set<string>();

  /** After a restart: the bot's live tables and open invitations among the newest tables. */
  async function recover(): Promise<void> {
    const count = await chain.tableCount();
    const from = count > RECOVERY_WINDOW ? count - RECOVERY_WINDOW + 1n : 1n;
    const ids: bigint[] = [];
    for (let id = from; id <= count; id++) ids.push(id);
    const views = await chain.readTables(ids);
    for (const [i, id] of ids.entries()) {
      const t = views[i];
      if (!t) continue;
      const mine = botIndex(t, bot) !== null && isLive(t.status);
      const invited = t.status === Status.Waiting && t.invitee.toLowerCase() === bot.toLowerCase();
      if (mine) state.joined.add(id.toString());
      if (mine || invited) state.tables.set(id.toString(), track(t, id));
    }
    state.lastSeenTableId = count;
    log("info", { action: `recovered ${state.tables.size}` });
  }

  async function refreshBalances(force = false): Promise<void> {
    if (!force && now() - state.balancesAt < BALANCE_EVERY) return;
    state.balancesAt = now(); // also on failure: no retry storm while the relayer is down
    state.eth = await chain.ethBalance();
    if (state.eth < MIN_ETH && now() - lowGasWarnedAt > 3600) {
      lowGasWarnedAt = now(); // FR-005: the owner sees this in `fly logs`
      log("warn", { action: "low-eth: send Sepolia ETH to the bot" });
    }
    state.operator = await funding.operatorSet();
    state.tokens = await funding.stakeBalance();
    if (state.eth > 0n && (await funding.ensureStake(state.tokens))) {
      log("info", { action: "topped-up" });
      state.operator = await funding.operatorSet();
      state.tokens = await funding.stakeBalance();
    }
  }

  async function discover(): Promise<void> {
    const count = await chain.tableCount();
    for (let id = state.lastSeenTableId + 1n; id <= count; id++) {
      const t = await chain.readTable(id);
      if (t.status === Status.Waiting && t.invitee.toLowerCase() === bot.toLowerCase()) {
        state.tables.set(id.toString(), track(t, id));
        log("info", { tableId: id, action: "invited" });
      } else if (botIndex(t, bot) !== null && isLive(t.status)) {
        // Seated by the contract inside createTable (setAutoJoin).
        state.tables.set(id.toString(), track(t, id));
        state.joined.add(id.toString());
        state.balancesAt = 0;
        log("info", { tableId: id, action: "seated" });
      } else if (t.status === Status.Waiting || t.status === Status.Funding) {
        helping.set(id.toString(), now());
      }
    }
    state.lastSeenTableId = count;
  }

  function busyCreators(except: string): Set<string> {
    const s = new Set<string>();
    for (const [key, tr] of state.tables) if (key !== except && state.joined.has(key)) s.add(tr.creator.toLowerCase());
    return s;
  }

  /** Returns true when the table needs another look before the next block. */
  async function step(key: string, tracked: TrackedTable): Promise<boolean> {
    const id = tracked.id;
    const t = await chain.readTable(id);
    const me = botIndex(t, bot);
    let tr = me === null ? tracked : syncHistory(tracked, t, me);
    if (me !== null && isLive(t.status)) state.joined.add(key); // also when a join receipt timed out
    const canStake = state.operator && state.tokens !== null && state.tokens >= BigInt(t.stakePreset) * UNIT;
    const round = Number(t.round);
    const pos = t.status === Status.Active || t.status === Status.Revealing ? relay.positionOf(id, t) : null;
    const relayed = relay.list(id, round);
    // The bot's own latest off-chain bid, still unanswered and not yet on-chain.
    const mine = pos?.latest && pos.latestSigned && pos.latest.by === me ? pos.latestSigned : null;
    const mineSince = mine ? signedAt.get(`${key}:${round}:${mine.seq}`) : undefined;
    // A challenge on the bot's bid is stale when the challenger had already answered that bid.
    const answer =
      t.status === Status.Revealing
        ? relayed.find(
            (b) => b.seq === Number(t.bidSeq) + 1 && b.prevQuantity === t.bidQty && b.prevFace === t.bidFace,
          )
        : undefined;
    const action = nextAction(t, tr, {
      bot,
      now: now(),
      busyCreators: busyCreators(key),
      canStake,
      ...(pos ? { turn: pos.turn } : {}),
      postDue: mine !== null && now() - (mineSince ?? 0) >= POST_AFTER,
      canRefute: answer !== undefined,
    });

    if (t.status === Status.Waiting && t.invitee.toLowerCase() !== bot.toLowerCase()) {
      state.tables.delete(key);
      return false;
    }
    // Something for the bot to do now or in a moment (its turn, a stake check, a reveal).
    const busy =
      me !== null &&
      (t.status === Status.Funding ||
        t.status === Status.Revealing ||
        (t.status === Status.Active && (pos?.turn ?? t.turn) === me));
    if (!action) {
      state.tables.set(key, tr);
      return busy;
    }

    switch (action.kind) {
      case "drop": {
        state.tables.delete(key);
        state.joined.delete(key);
        log("info", { tableId: id, action: t.status === Status.Finished ? "finished" : t.status === Status.Waiting ? "stale-invite" : "cancelled" });
        state.balancesAt = 0; // stake moved: refresh soon
        return false;
      }
      case "join": {
        const r = await chain.send({ fn: "joinTable", args: [id] });
        state.joined.add(key);
        log("info", { tableId: id, action: "join", ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        state.balancesAt = 0;
        break;
      }
      case "confirmStakes": {
        const { values, proof } = await fhe.publicDecrypt([t.stakeOkHandles[0], t.stakeOkHandles[1]]);
        const r = await chain.send({ fn: "confirmStakes", args: [id, values[0] === true, values[1] === true, proof] });
        log("info", { tableId: id, action: `confirmStakes:${r.status}`, ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        break;
      }
      case "decryptOwnDice": {
        const handles = await chain.ownDiceHandles(id);
        const values = await fhe.decryptOwn(handles, gameAddress);
        const dice = values.map((v) => Number(v));
        if (dice.some((d) => d < 1 || d > 6)) throw new Error("Own die out of range");
        tr = { ...tr, ownDice: dice as Face[], diceRound: t.round };
        log("info", { tableId: id, action: "looked" });
        state.tables.set(key, tr);
        return step(key, tr); // move in the same pass, not two seconds later
      }
      case "think": {
        tr = { ...tr, thinkKey: positionKey(t), thinkUntil: now() + 1.5 + Math.random() * 1.5 };
        break;
      }
      case "move": {
        if (me === null) return false;
        if (!pos) return false;
        // Right after a start the relay may not know the round's bids yet.
        if (now() - startedAt < RESYNC_GRACE) return true;
        if (challenging.has(`${key}:${round}`)) return true;
        const history = pos.bids.map((b) => ({
          by: b.by === me ? ("bot" as const) : ("opponent" as const),
          bid: { quantity: b.quantity, face: b.face as 2 | 3 | 4 | 5 | 6 },
        }));
        const move = decide({ ...botInput(t, tr, me), history }, BOT_PARAMS, Math.random);
        if (move.kind === "bid") {
          // A bid is a signed message handed to the relay: no transaction, the player sees it at once.
          const unsigned = nextBid(pos, move.bid.quantity, move.bid.face);
          const signature = await chain.account.signTypedData({
            domain: relay.domain,
            types: BID_TYPES,
            primaryType: "Bid",
            message: bidMessage(id, round, unsigned),
          });
          relay.keep(id, round, { ...unsigned, signature });
          signedAt.set(`${key}:${round}:${unsigned.seq}`, now());
          log("info", { tableId: id, action: "bid:signed" });
          break;
        }
        challenging.add(`${key}:${round}`);
        try {
          const r = pos.latestSigned
            ? await chain.send({ fn: "challengeSigned", args: [id, toCall(pos.latestSigned)] })
            : await chain.send({ fn: "challenge", args: [id] });
          // The move itself is public on chain; the dice behind it are not logged.
          log("info", { tableId: id, action: `challenge:${r.status}`, ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        } finally {
          challenging.delete(`${key}:${round}`);
        }
        break;
      }
      case "post": {
        if (!pos || !mine) break;
        // The chain must first know the player's bid that the bot answered (a posted bid may not
        // jump over the other player's turn), then the bot's own.
        const before = relayed.find((b) => b.seq === mine.seq - 1);
        if (before && before.seq > Number(t.bidSeq)) await chain.send({ fn: "bidSigned", args: [id, toCall(before)] });
        const r = await chain.send({ fn: "bidSigned", args: [id, toCall(mine)] });
        signedAt.delete(`${key}:${round}:${mine.seq}`);
        log("info", { tableId: id, action: `post:${r.status}`, ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        break;
      }
      case "refute": {
        if (!answer) break;
        const r = await chain.send({ fn: "refute", args: [id, toCall(answer)] });
        log("info", { tableId: id, action: `refute:${r.status}`, ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        break;
      }
      case "resolve": {
        const { values, proof } = await fhe.publicDecrypt([t.countHandle]);
        const r = await chain.send({ fn: "resolve", args: [id, Number(values[0]), proof] });
        log("info", { tableId: id, action: `resolve:${r.status}`, ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        break;
      }
      case "claimTimeout": {
        const r = await chain.send({ fn: "claimTimeout", args: [id] });
        log("info", { tableId: id, action: `claimTimeout:${r.status}`, ...(r.status === "done" ? { txHash: r.txHash } : {}) });
        break;
      }
    }
    state.tables.set(key, tr);
    return true;
  }

  const inFlight = new Set<string>();
  let wantAgain = false;
  let balancing = false;

  /**
   * One pass; returns true when some table wants another pass before the next block. Each table's
   * step runs on its own: a table waiting for its transaction never holds up another table, and
   * the next pass skips tables whose step is still running.
   */
  async function pass(): Promise<boolean> {
    let ok = true;
    if (!balancing) {
      balancing = true;
      void refreshBalances()
        .catch((e: unknown) => {
          state.lastLoopOk = false;
          log("error", { action: "balances", error: errorText(e) });
        })
        .finally(() => {
          balancing = false;
        });
    }
    try {
      await discover();
    } catch (e) {
      ok = false;
      log("error", { action: "discover", error: errorText(e) });
    }
    for (const [key, tr] of [...state.tables]) {
      if (inFlight.has(key)) continue;
      inFlight.add(key);
      void step(key, tr)
        .then(
          (busy) => {
            if (busy) wantAgain = true;
          },
          (e: unknown) => {
            // A single table's step can fail for short-lived reasons (decryption not ready yet, a
            // lost race); it is retried next pass and does not make the whole bot unhealthy.
            wantAgain = true;
            log("error", { tableId: tr.id, action: "step", error: errorText(e) });
          },
        )
        .finally(() => {
          inFlight.delete(key);
          state.lastLoopAt = now();
        });
    }
    for (const [key, since] of [...helping]) {
      const hk = `help:${key}`;
      if (inFlight.has(hk)) continue;
      inFlight.add(hk);
      void (async () => {
        const id = BigInt(key);
        const t = await chain.readTable(id);
        if (t.status === Status.Funding) {
          const { values, proof } = await fhe.publicDecrypt([t.stakeOkHandles[0], t.stakeOkHandles[1]]);
          const r = await chain.send({ fn: "confirmStakes", args: [id, values[0] === true, values[1] === true, proof] });
          log("info", { tableId: id, action: `help-confirm:${r.status}` });
          helping.delete(key);
        } else if (t.status !== Status.Waiting || now() - since > HELP_MAX_AGE) {
          helping.delete(key);
        }
      })()
        .catch((e: unknown) => log("error", { tableId: BigInt(key), action: "help", error: errorText(e) }))
        .finally(() => inFlight.delete(hk));
    }
    const again = wantAgain || inFlight.size > 0 || !ok;
    wantAgain = false;
    state.lastLoopAt = now();
    state.lastLoopOk = ok;
    return again;
  }

  /**
   * A player handed the relay a bid: answer now, not at the next tick. Resolves once the bot has
   * signed its answer (or started its challenge); never waits for a transaction.
   */
  async function react(id: bigint): Promise<void> {
    const key = id.toString();
    const tr = state.tables.get(key);
    if (!tr || inFlight.has(key)) return;
    inFlight.add(key);
    const run = step(key, tr)
      .catch((e: unknown) => {
        wantAgain = true;
        log("error", { tableId: id, action: "react", error: errorText(e) });
      })
      .finally(() => {
        inFlight.delete(key);
        wantAgain = true;
      });
    // A signed answer is ready within milliseconds; a challenge transaction is not waited for.
    await Promise.race([run, new Promise((r) => setTimeout(r, 1500))]);
  }

  /** Makes the bot seatable inside createTable. */
  async function ensureAutoJoin(): Promise<void> {
    const on = await chain.pub.readContract({ address: gameAddress, abi: liarsDiceAbi, functionName: "autoJoin", args: [bot] });
    if (on) return;
    const r = await chain.send({ fn: "setAutoJoin", args: [true] });
    log("info", { action: `autoJoin:${r.status}` });
  }

  const isChallenging = (id: bigint, round: number) => challenging.has(`${id}:${round}`);

  return { recover, refreshBalances, pass, react, ensureAutoJoin, isChallenging };
}
