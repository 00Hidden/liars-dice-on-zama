// On-chain table driver.
// State always comes from getTable; events only trigger a refetch. Decryption: only the player's
// own dice, after "Throw your dice" in the first round and automatically in later rounds.
import { BaseError, ContractFunctionRevertedError, type Address, type Hex, type WalletClient } from "viem";
import type { Face, GameScreenProps } from "@/game-screen/types";
import type { DriverStatus, TableDriver } from "@/game/driver";
import { chain, fastFees, gameAddress, liarsDiceAbi, publicClient, tokenAddress } from "@/chain/config";
import {
  createSession,
  decryptOwn,
  getInstance,
  publicDecrypt,
  sessionValid,
  type DecryptionSession,
} from "@/chain/fhe";
import { botAddress } from "./actions";
import { toScreenProps, seatOf, type OnchainSnapshot } from "./toScreenProps";
import { Status, type Resolved, type TableView } from "./types";
import { fetchBids, postBid, relayConfigured } from "./relay";
import {
  BID_TYPES,
  bidDomain,
  bidMessage,
  nextBid,
  position,
  toCall,
  type Position,
  type SignedBid,
} from "./signedBids";

const POLL_MS = 2_000; // owner decision 2026-12-15: the table updates within ~2 s of a block
const RESULT_MS = 4_500;
const LOG_WINDOW = 900n; // blocks (~3 h) searched for the last round's events; public RPCs cap a search at 1000
const STUCK_AFTER_S = 24 * 3_600;
const RELAY_POLL_MS = 1_000;
/** The manual "Finish the reveal" button appears only if the automatic one took this long. */
const REVEAL_BUTTON_AFTER_MS = 25_000;
const DICE_ERROR = "Your dice could not be decrypted.";
/** An own bid nobody answered for this long is posted on-chain: it starts the opponent's clock. */
const POST_AFTER_MS = 30_000;
/** Mirrors `LiarsDice.REFUTE_WINDOW`, plus a margin for block time. */
const REFUTE_WINDOW_S = 60 + 10;

type Write = {
  functionName:
    | "bid"
    | "challenge"
    | "resolve"
    | "confirmStakes"
    | "claimTimeout"
    | "refundStuck"
    | "bidSigned"
    | "challengeSigned"
    | "refute";
  args: readonly unknown[];
};

function friendly(err: unknown): { message: string; fix: string } {
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName ?? "a contract rule";
      return {
        message: `The contract refused this move (${name}).`,
        fix: "The table changed meanwhile. Wait a moment and try again.",
      };
    }
    if (/rejected|denied/i.test(err.shortMessage)) {
      return { message: "You rejected the request in your wallet.", fix: "Try again and approve it." };
    }
    if (/insufficient funds/i.test(err.shortMessage)) {
      return { message: "Your wallet has no Sepolia ETH for gas.", fix: "Get test ETH, then try again." };
    }
    return { message: err.shortMessage, fix: "Check your connection and try again." };
  }
  // Say what failed: a bare "something went wrong" cannot be acted on or reported.
  const detail = err instanceof Error ? err.message.split("\n")[0]!.slice(0, 160) : String(err).slice(0, 160);
  console.error("Liar's Dice:", err);
  return { message: detail ? `Something went wrong: ${detail}` : "Something went wrong.", fix: "Try again." };
}

export class OnchainDriver implements TableDriver {
  private view: TableView | null = null;
  private session: DecryptionSession | null = null;
  private looked = false;
  private myDice: { round: number; dice: Face[] } | null = null;
  private decrypting = false;
  private pendingTx = false;
  private optimistic: OnchainSnapshot["optimistic"] = null;
  private reveal: { handle: Hex; count: number; proof: Hex } | null = null;
  private stakeCheck: { ok0: boolean; ok1: boolean; proof: Hex } | null = null;
  private lastResolved: Resolved | null = null;
  private showingResult = false;
  private lastSeenRound = 0;
  private error: { message: string; fix: string } | null = null;
  private listeners = new Set<() => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private poll: ReturnType<typeof setInterval> | null = null;
  private unwatch: (() => void) | null = null;
  private disposed = false;
  /** Signed bids of the current round, own and the opponent's (public information). */
  private relayed: { round: number; bids: SignedBid[] } = { round: 0, bids: [] };
  private relayPoll: ReturnType<typeof setInterval> | null = null;
  private theirChallenge = false;
  /** When the player signed their latest bid (ms), to post it if nobody answers. */
  private signedAt = 0;
  private signing = false;
  private readFailed = false;
  private preparing = false;
  private diceFailures = 0;
  private revealAt = 0;
  /** Count handles already resolved or refuted by this client. */
  private settledReveal: Hex | null = null;
  private snapshot: GameScreenProps | null = null;
  private statusSnapshot: DriverStatus = { kind: "ok" };

  constructor(
    readonly tableId: bigint,
    private readonly me: Address,
    private wallet: WalletClient,
  ) {
    // Load the decryption SDK now: the stake check and the first throw then start without its
    // download and set-up (several seconds).
    void getInstance().catch(() => undefined);
    void this.refresh();
    this.poll = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void this.refresh();
    }, POLL_MS);
    if (relayConfigured) {
      this.relayPoll = setInterval(() => {
        if (typeof document === "undefined" || document.visibilityState === "visible") void this.syncRelay();
      }, RELAY_POLL_MS);
    }
    this.unwatch = publicClient.watchContractEvent({
      address: gameAddress,
      abi: liarsDiceAbi,
      onLogs: (logs) => {
        if (logs.some((l) => "args" in l && (l.args as { tableId?: bigint }).tableId === this.tableId))
          void this.refresh();
      },
      onError: () => undefined, // the poll keeps the table moving
    });
  }

  // ------------------------------------------------------------------ TableDriver

  props(): GameScreenProps {
    if (!this.snapshot) this.snapshot = this.build();
    return this.snapshot;
  }

  status(): DriverStatus {
    return this.statusSnapshot;
  }

  /** The raw public table, for the page around the screen (stake, invitee, players). */
  table(): TableView | null {
    return this.view;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    if (this.poll) clearInterval(this.poll);
    if (this.relayPoll) clearInterval(this.relayPoll);
    this.unwatch?.();
    for (const t of this.timers) clearTimeout(t);
    this.listeners.clear();
  }

  // ------------------------------------------------------------------ actions outside the screen

  confirmStakes(): void {
    if (!this.stakeCheck) return;
    const { ok0, ok1, proof } = this.stakeCheck;
    // Anyone may send this step; when the other player was first, that is not an error.
    void this.write({ functionName: "confirmStakes", args: [this.tableId, ok0, ok1, proof] }, true);
  }

  /**
   * Fallback for the stake check when the bot service has not sent it: the player who joined
   * sends it after a while, then the creator. Against the bot neither does.
   */
  private autoConfirmStakes(): void {
    const v = this.view;
    if (!v || v.status !== Status.Funding || !this.stakeCheck) return;
    const bot = botAddress()?.toLowerCase();
    if (bot && v.players.some((p) => p.toLowerCase() === bot)) return;
    const send = () => {
      if (this.view?.status !== Status.Funding || !this.stakeCheck || this.pendingTx) return;
      const { ok0, ok1, proof } = this.stakeCheck;
      void this.write({ functionName: "confirmStakes", args: [this.tableId, ok0, ok1, proof] }, true);
    };
    // The bot service normally sends this check within a block of the second stake (its decryption
    // SDK is warm). The players' clients are the fallback, one after the other.
    this.later(seatOf(v, this.me) === 1 ? 20_000 : 35_000, send);
  }

  claimTimeout(): void {
    void this.write({ functionName: "claimTimeout", args: [this.tableId] });
  }

  refundStuck(): void {
    void this.write({ functionName: "refundStuck", args: [this.tableId] });
  }

  /** The wallet client can change identity between renders; the session and state stay. */
  setWallet(wallet: WalletClient): void {
    this.wallet = wallet;
  }

  dismissError(): void {
    this.error = null;
    this.emit();
  }

  // ------------------------------------------------------------------ internals

  private emit(): void {
    if (this.disposed) return;
    this.snapshot = this.build();
    this.statusSnapshot = this.buildStatus();
    for (const l of this.listeners) l();
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  private async refresh(): Promise<void> {
    if (this.disposed) return;
    let view: TableView;
    try {
      view = (await publicClient.readContract({
        address: gameAddress,
        abi: liarsDiceAbi,
        functionName: "getTable",
        args: [this.tableId],
      })) as TableView;
    } catch (err) {
      this.error = friendly(err);
      this.readFailed = true;
      this.emit();
      return;
    }
    if (this.readFailed) {
      // The connection is back: the note about it goes away by itself.
      this.readFailed = false;
      this.error = null;
    }
    const prev = this.view;
    this.view = view;

    // A new round (or the end) after a reveal: fetch the result once and show it for a moment.
    const roundAdvanced = prev !== null && view.round > this.lastSeenRound && this.lastSeenRound > 0;
    const finishedNow = prev !== null && prev.status !== Status.Finished && view.status === Status.Finished;
    if (roundAdvanced || finishedNow) void this.loadResolved(view);
    this.lastSeenRound = view.round;

    if (this.relayed.round !== view.round) {
      this.relayed = { round: view.round, bids: [] };
      this.signedAt = 0;
    }
    if (view.status !== Status.Active) this.theirChallenge = false;
    if (view.status !== Status.Revealing) this.reveal = null;
    if (view.status !== Status.Funding) this.stakeCheck = null;

    if (view.status === Status.Funding && !this.stakeCheck) void this.prepareStakeCheck(view);
    if (view.status === Status.Revealing && (!this.reveal || this.reveal.handle !== view.countHandle))
      void this.prepareReveal(view);
    if (view.status === Status.Active && this.looked && this.myDice?.round !== view.round)
      void this.decryptMyDice(view);

    this.settleReveal();
    this.emit();
  }

  // ------------------------------------------------------------------ bids signed off-chain

  /** The round as it stands counting signed bids the chain has not seen. */
  private pos(): Position | null {
    const v = this.view;
    if (!v || (v.status !== Status.Active && v.status !== Status.Revealing)) return null;
    return position(v, this.relayed.round === v.round ? this.relayed.bids : []);
  }

  private adopt(round: number, bids: SignedBid[], challenging: boolean): void {
    if (this.view?.round !== round) return;
    // Keep what this client holds and the relay lacks (the relay forgets on a restart).
    const have = new Map(this.relayed.round === round ? this.relayed.bids.map((b) => [b.seq, b]) : []);
    for (const b of bids) have.set(b.seq, b);
    this.relayed = { round, bids: [...have.values()].sort((a, b) => a.seq - b.seq) };
    this.theirChallenge = challenging;
  }

  private async syncRelay(): Promise<void> {
    const v = this.view;
    if (this.disposed || !v || v.status !== Status.Active) return;
    const round = v.round;
    const state = await fetchBids(this.tableId, round);
    if (!state || this.view?.round !== round) return;
    const known = new Set(state.bids.map((b) => b.seq));
    const missing = this.relayed.round === round ? this.relayed.bids.filter((b) => !known.has(b.seq)) : [];
    const before = JSON.stringify([this.relayed.bids.map((b) => b.seq), this.theirChallenge]);
    this.adopt(round, state.bids, state.challenging);
    // Hand back, in order, what the relay lost.
    for (const b of missing) if (b.seq > v.bidSeq) await postBid(this.tableId, round, b);
    this.postIfUnanswered();
    if (before !== JSON.stringify([this.relayed.bids.map((b) => b.seq), this.theirChallenge])) this.emit();
  }

  /** Posts the player's unanswered bid on-chain, preceded by the opponent's bid it answered. */
  private postIfUnanswered(): void {
    const v = this.view;
    const p = this.pos();
    if (!v || !p?.latest || !p.latestSigned || this.pendingTx) return;
    if (p.latest.by !== seatOf(v, this.me)) return;
    if (this.signedAt === 0 || Date.now() - this.signedAt < POST_AFTER_MS) return;
    this.signedAt = 0;
    void this.postOnChain(p.latestSigned);
  }

  private async postOnChain(mine: SignedBid): Promise<void> {
    const v = this.view;
    if (!v) return;
    const before = this.relayed.bids.find((b) => b.seq === mine.seq - 1);
    if (before && before.seq > v.bidSeq)
      await this.write({ functionName: "bidSigned", args: [this.tableId, toCall(before)] }, true);
    await this.write({ functionName: "bidSigned", args: [this.tableId, toCall(mine)] }, true);
  }

  /**
   * After a challenge on the player's own bid: resolve it at once (only the challenged bidder may,
   * inside the refute window), or refute it when the challenger had already answered that bid.
   * Anyone else resolves once the window has passed.
   */
  private settleReveal(): void {
    const v = this.view;
    if (!v || v.status !== Status.Revealing || !this.reveal || this.pendingTx) return;
    if (this.reveal.handle !== v.countHandle || this.settledReveal === v.countHandle) return;
    const mine = seatOf(v, this.me);
    const isPlayer = v.players[mine].toLowerCase() === this.me.toLowerCase();
    if (!isPlayer) return;
    const iAmBidder = v.bidder === mine;
    const windowOver = Date.now() / 1000 > Number(v.statusSince) + REFUTE_WINDOW_S;
    if (!iAmBidder && !windowOver) return;
    this.settledReveal = v.countHandle;
    const answer = this.relayed.bids.find(
      (b) => b.seq === v.bidSeq + 1 && b.prevQuantity === v.bidQty && b.prevFace === v.bidFace,
    );
    if (iAmBidder && answer && this.relayed.round === v.round) {
      void this.write({ functionName: "refute", args: [this.tableId, toCall(answer)] }, true);
      return;
    }
    void this.write(
      { functionName: "resolve", args: [this.tableId, this.reveal.count, this.reveal.proof] },
      true,
    );
  }

  private async loadResolved(view: TableView, attempt = 0): Promise<void> {
    // The round that just ended: the node that answers may not have its events yet, so ask again
    // a few times instead of showing nothing (or an older round's result).
    const ended = view.status === Status.Finished ? view.round : view.round - 1;
    const again = () => {
      if (attempt < 4) this.later(1_500, () => void this.loadResolved(view, attempt + 1));
    };
    try {
      const latest = await publicClient.getBlockNumber();
      const fromBlock = latest > LOG_WINDOW ? latest - LOG_WINDOW : 0n;
      const [resolved, bids] = await Promise.all([
        publicClient.getContractEvents({
          address: gameAddress,
          abi: liarsDiceAbi,
          eventName: "Resolved",
          args: { tableId: this.tableId },
          fromBlock,
        }),
        publicClient.getContractEvents({
          address: gameAddress,
          abi: liarsDiceAbi,
          eventName: "BidPlaced",
          args: { tableId: this.tableId },
          fromBlock,
        }),
      ]);
      const last = resolved.filter((r) => Number(r.args.round) === ended).at(-1);
      if (!last) return again();
      const bid = bids.filter((b) => b.blockNumber <= last.blockNumber).at(-1);
      if (!bid) return again();
      if (this.lastResolved?.round === ended) return; // already shown
      this.lastResolved = {
        round: Number(last.args.round),
        count: Number(last.args.count),
        bidWasTrue: Boolean(last.args.bidWasTrue),
        loser: Number(last.args.loser) === 1 ? 1 : 0,
        bid: { quantity: Number(bid.args.quantity), face: Number(bid.args.face) as 2 | 3 | 4 | 5 | 6 },
      };
      this.showingResult = view.status !== Status.Finished;
      this.emit();
      if (this.showingResult) {
        this.later(RESULT_MS, () => {
          this.showingResult = false;
          this.emit();
        });
      }
    } catch {
      // The result is decoration; the game goes on without it.
      again();
    }
  }

  private async prepareStakeCheck(view: TableView): Promise<void> {
    // One request at a time: the poll must not stack decryptions while the first is still out.
    if (this.preparing) return;
    this.preparing = true;
    try {
      const { values, proof } = await publicDecrypt([...view.stakeOkHandles]);
      if (this.view?.status !== Status.Funding) return;
      this.stakeCheck = { ok0: values[0] === true, ok1: values[1] === true, proof };
      this.emit();
      this.autoConfirmStakes();
    } catch {
      // Not ready yet: the next poll tries again.
    } finally {
      this.preparing = false;
    }
  }

  private async prepareReveal(view: TableView): Promise<void> {
    const handle = view.countHandle;
    if (this.preparing) return;
    this.preparing = true;
    try {
      const { values, proof } = await publicDecrypt([handle]);
      if (this.view?.countHandle !== handle) return;
      this.reveal = { handle, count: Number(values[0]), proof };
      this.revealAt = Date.now();
      this.later(REVEAL_BUTTON_AFTER_MS + 200, () => this.emit());
      this.settleReveal();
      this.emit();
    } catch {
      // Not ready yet: the next poll tries again.
    } finally {
      this.preparing = false;
    }
  }

  private async decryptMyDice(view: TableView): Promise<void> {
    if (this.decrypting || !sessionValid(this.session)) return;
    this.decrypting = true;
    this.emit();
    const round = view.round;
    try {
      // The table and the handles are read at one and the same block. Public endpoints answer from
      // several nodes, and one a block behind would hand out last round's dice (found by the
      // two-browser test: a player who lost a die got five old handles and no dice at all).
      const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
      const [table, handles] = await Promise.all([
        publicClient.readContract({
          address: gameAddress,
          abi: liarsDiceAbi,
          functionName: "getTable",
          args: [this.tableId],
          blockNumber,
        }) as Promise<TableView>,
        publicClient.readContract({
          address: gameAddress,
          abi: liarsDiceAbi,
          functionName: "myDice",
          args: [this.tableId],
          account: this.me,
          blockNumber,
        }) as Promise<readonly Hex[]>,
      ]);
      // Not this round's dice yet: the next poll asks again.
      if (table.round !== round || handles.length !== table.diceLeft[seatOf(table, this.me)]) return;
      const values = await decryptOwn(this.session, handles, gameAddress);
      if (this.view?.round === round) this.myDice = { round, dice: values.map((v) => Number(v) as Face) };
      this.diceFailures = 0;
      if (this.error?.message === DICE_ERROR) this.error = null; // the retry worked
    } catch (err) {
      // It retries on the next poll; only a failure that keeps coming back is worth a note.
      if (++this.diceFailures >= 4)
        this.error = { message: DICE_ERROR, fix: "Wait a few seconds; it retries by itself." };
      void err;
    } finally {
      this.decrypting = false;
      this.emit();
    }
  }

  /** `quiet`: a background step (posting a bid, resolving); a lost race is not shown as an error. */
  private async write(call: Write, quiet = false): Promise<void> {
    const account = this.wallet.account;
    if (!account || this.pendingTx) return;
    this.pendingTx = true;
    if (!quiet) this.error = null;
    this.emit();
    let failed = false;
    try {
      const hash = await this.wallet.writeContract({
        account,
        chain,
        address: gameAddress,
        abi: liarsDiceAbi,
        functionName: call.functionName,
        args: call.args,
        ...(await fastFees()),
      } as Parameters<WalletClient["writeContract"]>[0]);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Transaction reverted");
    } catch (err) {
      failed = true;
      if (!quiet) this.error = friendly(err);
    } finally {
      this.pendingTx = false;
      await this.refresh();
      // The table now shows the move from the chain (or the error). A challenge that went through
      // may still read as "your move" for a moment when the answering node is a block behind:
      // keep "counting" on screen until the chain shows the reveal.
      const sentChallenge = this.optimistic?.kind === "challenge" && !failed;
      if (sentChallenge && this.view?.status === Status.Active) {
        this.later(8_000, () => {
          this.optimistic = null;
          this.emit();
        });
      } else {
        this.optimistic = null;
      }
      this.emit();
    }
  }

  private readonly onLook = () => {
    if (this.looked || this.decrypting) return;
    void (async () => {
      try {
        this.decrypting = true;
        this.emit();
        this.session = await createSession(this.wallet, [gameAddress, tokenAddress]);
        this.looked = true;
      } catch (err) {
        this.error = friendly(err);
      } finally {
        this.decrypting = false;
        this.emit();
      }
      if (this.looked && this.view) void this.decryptMyDice(this.view);
    })();
  };

  private readonly onBid = (quantity: number, face: 2 | 3 | 4 | 5 | 6) => {
    const v = this.view;
    const p = this.pos();
    if (this.pendingTx || this.signing || !v || !p) return;
    this.optimistic = { kind: "bid", bid: { quantity, face } };
    if (!relayConfigured) {
      void this.write({ functionName: "bid", args: [this.tableId, quantity, face] });
      return;
    }
    // A bid is a signed message handed to the relay: no transaction, and in a bot game the
    // answer comes back in the same request.
    this.signing = true;
    this.emit();
    void (async () => {
      const round = v.round;
      try {
        const account = this.wallet.account;
        if (!account) throw new Error("No wallet account");
        const unsigned = nextBid(p, quantity, face);
        const signature = await this.wallet.signTypedData({
          account,
          domain: bidDomain(chain.id, gameAddress),
          types: BID_TYPES,
          primaryType: "Bid",
          message: bidMessage(this.tableId, round, unsigned),
        });
        const bid: SignedBid = { ...unsigned, signature };
        this.adopt(round, [bid], false);
        this.signedAt = Date.now();
        const sent = await postBid(this.tableId, round, bid);
        if (sent.state) this.adopt(round, sent.state.bids, sent.state.challenging);
        // The relay is unreachable or refused: the chain takes the bid instead.
        if (!sent.ok) await this.postOnChain(bid);
      } catch (err) {
        this.error = friendly(err);
      } finally {
        this.signing = false;
        this.optimistic = null;
        this.emit();
      }
    })();
  };

  private readonly onChallenge = () => {
    const p = this.pos();
    if (this.pendingTx || this.signing || !p?.latest) return;
    this.optimistic = { kind: "challenge" };
    // The opponent's bid may exist only as a signed message: it goes on-chain with the challenge.
    void this.write(
      p.latestSigned
        ? { functionName: "challengeSigned", args: [this.tableId, toCall(p.latestSigned)] }
        : { functionName: "challenge", args: [this.tableId] },
    );
  };

  private readonly onFinishReveal = () => {
    if (!this.reveal) return;
    void this.write(
      { functionName: "resolve", args: [this.tableId, this.reveal.count, this.reveal.proof] },
      true,
    );
  };

  private build(): GameScreenProps {
    const handlers = {
      onLook: this.onLook,
      onBid: this.onBid,
      onChallenge: this.onChallenge,
      onFinishReveal: this.onFinishReveal,
    };
    if (!this.view) {
      return {
        phase: "waiting",
        round: 0,
        myDiceCount: 5,
        opponentDiceCount: 5,
        lossLimit: 3,
        myDice: null,
        currentBid: null,
        lastBidder: null,
        turn: "none",
        pending: true,
        canFinishReveal: false,
        deadline: null,
        roundResult: null,
        matchResult: null,
        ...handlers,
      };
    }
    // The screen shows the round counting signed bids the chain has not seen yet.
    const p = this.view.status === Status.Active ? this.pos() : null;
    const view: TableView =
      p?.latest && p.latest.seq > this.view.bidSeq
        ? {
            ...this.view,
            bidQty: p.latest.quantity,
            bidFace: p.latest.face,
            bidder: p.latest.by,
            turn: p.turn,
          }
        : this.view;
    const mineSeat = seatOf(view, this.me);
    const windowOver = Date.now() / 1000 > Number(view.statusSince) + REFUTE_WINDOW_S;
    const snap: OnchainSnapshot = {
      view,
      theirChallenge: this.theirChallenge,
      me: this.me,
      looked: this.looked,
      myDice: this.myDice,
      decrypting: this.decrypting,
      pendingTx: this.pendingTx || this.signing,
      // Inside the refute window only the challenged bidder may resolve; this client does it itself.
      // The reveal is finished by this client or the bot without a click; the button shows only
      // when that has not happened for a while.
      revealReady:
        this.reveal !== null &&
        (view.bidder === mineSeat || windowOver) &&
        Date.now() - this.revealAt > REVEAL_BUTTON_AFTER_MS,
      lastResolved: this.lastResolved,
      showingResult: this.showingResult,
      optimistic: this.optimistic,
    };
    return toScreenProps(snap, handlers);
  }

  private buildStatus(): DriverStatus {
    if (this.error) return { kind: "error", ...this.error };
    const v = this.view;
    if (!v) return { kind: "ok" };
    const now = Math.floor(Date.now() / 1000);
    if (v.status === Status.Cancelled) return { kind: "cancelled", refunded: v.settled };
    if (
      (v.status === Status.Funding || v.status === Status.Revealing) &&
      now > Number(v.statusSince) + STUCK_AFTER_S
    ) {
      return { kind: "stuck", canRefund: true };
    }
    if (v.status === Status.Funding && this.stakeCheck)
      return { kind: "needs-action", action: "confirm-stakes" };
    if (v.status === Status.Active && v.turn !== seatOf(v, this.me) && now > Number(v.deadline)) {
      return { kind: "needs-action", action: "claim-win" };
    }
    return { kind: "ok" };
  }
}
