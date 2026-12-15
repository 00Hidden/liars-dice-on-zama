"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BaseError, ContractFunctionRevertedError, zeroAddress, type Address, type WalletClient } from "viem";
import { gameAddress, liarsDiceAbi, publicClient } from "@/chain/config";
import { ensureGas } from "@/chain/gas";
import { enableGameOperator, getTestTokens, isOperatorSet } from "@/chain/tokens";
import { useWallet } from "@/chain/wallet";
import GameScreenHost from "@/game-screen";
import StartCard from "../../StartCard";
import start from "../../start.module.css";
import { useDriver } from "@/game/driver";
import { botAddress, joinTable } from "@/game/onchain/actions";
import { OnchainDriver } from "@/game/onchain/OnchainDriver";
import { Status, type TableView } from "@/game/onchain/types";
import styles from "../../game.module.css";

const same = (a: Address, b: Address | undefined) => b !== undefined && a.toLowerCase() === b.toLowerCase();

function useTableView(id: bigint | null): TableView | null | "missing" {
  const [view, setView] = useState<TableView | null | "missing">(null);
  useEffect(() => {
    if (id === null) return;
    let live = true;
    const load = () =>
      publicClient
        .readContract({ address: gameAddress, abi: liarsDiceAbi, functionName: "getTable", args: [id] })
        .then((v) => live && setView(v as TableView))
        // Only the contract saying so means there is no such table. A failed request keeps what
        // is on screen: it must not tear the page down (and with it a sign-in in progress).
        .catch((e: unknown) => {
          if (live && e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError))
            setView("missing");
        });
    void load();
    const t = setInterval(load, 2_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [id]);
  return view;
}

function GameTable({ driver, view }: { driver: OnchainDriver; view: TableView }) {
  const { props, status } = useDriver(driver);
  const [copied, setCopied] = useState(false);
  const bot = botAddress();
  const vsBot = bot !== null && same(view.invitee, bot);
  const link = typeof window === "undefined" ? "" : window.location.href;

  let overlay: React.ReactNode = null;
  if (status.kind === "error") {
    overlay = (
      <>
        <p className={styles.error} role="alert">
          {status.message} {status.fix}
        </p>
        <button type="button" className={styles.link} onClick={() => driver.dismissError()}>
          Dismiss
        </button>
      </>
    );
  } else if (status.kind === "cancelled") {
    overlay = (
      <p>
        This table was cancelled{status.refunded ? " and every stake that arrived was returned" : ""}.{" "}
        <Link href="/play">Back to the tables</Link>
      </p>
    );
  } else if (status.kind === "stuck") {
    overlay = (
      <p>
        The decryption network has not answered for 24 hours.{" "}
        <button type="button" className={styles.primary} onClick={() => driver.refundStuck()}>
          Close the table and refund
        </button>
      </p>
    );
  } else if (status.kind === "needs-action" && status.action === "confirm-stakes" && vsBot) {
    // The bot finishes the stake check itself (spec 006): no button for the player.
    overlay = (
      <p aria-live="polite">The bot is checking both stakes and rolling the dice on-chain… about 15 s</p>
    );
  } else if (status.kind === "needs-action" && status.action === "confirm-stakes") {
    // The stake check is sent by itself (the player who joined sends it; the creator's client is the
    // fallback). The button stays for the case that both failed.
    overlay = (
      <p aria-live="polite">
        Both stakes are in. Rolling the dice on-chain… about 15 s{" "}
        <button
          type="button"
          className={styles.link}
          disabled={props.pending}
          onClick={() => driver.confirmStakes()}
        >
          Start now
        </button>
      </p>
    );
  } else if (status.kind === "needs-action" && status.action === "claim-win") {
    overlay = (
      <p>
        Your opponent ran out of time.{" "}
        <button
          type="button"
          className={styles.primary}
          disabled={props.pending}
          onClick={() => driver.claimTimeout()}
        >
          Claim the win
        </button>
      </p>
    );
  } else if (view.status === Status.Waiting) {
    overlay = vsBot ? (
      <p aria-live="polite">The bot is sitting down at the table… one Sepolia block, about 15 s</p>
    ) : (
      <>
        <p>Send this link to your friend. The match starts when they join.</p>
        <div className={styles.row}>
          <code style={{ wordBreak: "break-all" }}>{link}</code>
          <button
            type="button"
            className={styles.primary}
            onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      </>
    );
  } else if (view.status === Status.Funding) {
    overlay = (
      <p aria-live="polite">
        {vsBot
          ? "The bot is checking both stakes and rolling the dice on-chain… about 15 s"
          : "Checking both stakes…"}
      </p>
    );
  }

  return (
    <>
      {overlay && (
        <div className={styles.overlay}>
          <div className={styles.slip}>{overlay}</div>
        </div>
      )}
      <GameScreenHost {...props} defaultScreen="3d" />
      {props.matchResult && (
        <section className={styles.end} aria-labelledby="end-title">
          <div className={styles.endInner}>
            <h2 id="end-title" className={styles.endTitle}>
              {props.matchResult.winner === "me" ? "You won the match" : "You lost the match"}
            </h2>
            <p>
              {props.matchResult.winner === "me"
                ? `The bank of ${view.stakePreset * 2} test tokens is yours.`
                : `The bank of ${view.stakePreset * 2} test tokens went to your opponent.`}{" "}
              {props.roundResult
                ? `Last count: ${props.roundResult.count} on the table, the bid was ${props.roundResult.bidWasTrue ? "true" : "a bluff"}.`
                : ""}
            </p>
            <Link href="/play" className={styles.endButton}>
              Play again
            </Link>
          </div>
        </section>
      )}
    </>
  );
}

function PlayerTable({
  id,
  me,
  wallet,
  view,
}: {
  id: bigint;
  me: Address;
  wallet: WalletClient;
  view: TableView;
}) {
  // One driver per table and player; a new wallet client object must not reset the session.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the wallet is updated below, not a reason to rebuild
  const driver = useMemo(() => new OnchainDriver(id, me, wallet), [id, me]);
  useEffect(() => driver.setWallet(wallet), [driver, wallet]);
  useEffect(() => () => driver.dispose(), [driver]);
  return <GameTable driver={driver} view={view} />;
}

/**
 * A visitor who followed an invitation link: the closed-door room with the sign-in card; after
 * sign-in the handshake clip plays while the game wallet is prepared and the seat is taken, then
 * the screen flickers and the table opens (owner design 2026-12-15).
 */
function Invitation({
  id,
  view,
  canJoin,
  seated,
  onEnter,
}: {
  id: bigint;
  view: TableView;
  /** The table still waits for an opponent and this visitor may be it. */
  canJoin: boolean;
  seated: boolean;
  onEnter: () => void;
}) {
  const w = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  // The visitor asked to sit down (signed in from the card, or pressed "Join the table").
  const [asked, setAsked] = useState(false);
  const onStart = useCallback(() => setAsked(true), []);
  const wallet = w.walletClient;
  const me = w.address;
  const walletReady = w.authenticated && !w.settingUp && Boolean(wallet) && Boolean(me);

  const join = useCallback(async () => {
    if (!wallet || !me) return;
    setError(null);
    try {
      if (!(await isOperatorSet(me))) {
        setBusy("Getting free test gas…");
        const gifted = await ensureGas(me, w.getAccessToken);
        setBusy("Getting test tokens for the stake…");
        if (gifted) await enableGameOperator(wallet);
        else await getTestTokens(wallet, 200n, () => undefined);
      }
      setBusy("Taking your seat…");
      await joinTable(wallet, id);
      setBusy("Seated. Rolling the dice on-chain…");
    } catch (e) {
      setError(e instanceof Error ? e.message.split("\n")[0]! : "Could not join.");
    }
  }, [wallet, me, id, w.getAccessToken]);

  // The seat is taken while the clip plays, so the table is ready when it ends.
  useEffect(() => {
    if (!asked || !walletReady || !canJoin || seated || started.current) return;
    started.current = true;
    void join();
  }, [asked, walletReady, canJoin, seated, join]);

  return (
    <main className={start.main}>
      <div
        className={start.room}
        role="img"
        aria-label="A card room with a closed door and an empty green table"
      />
      <StartCard
        heading={view.status === Status.Waiting ? "You are invited" : "Back to the table"}
        lead={
          view.status === Status.Waiting ? (
            <>
              A friend is waiting at table #{id.toString()}. Stake {view.stakePreset} test tokens ·{" "}
              {view.lossLimit === 3 ? "short match" : "classic match"}. Your dice stay encrypted: only you can
              see them.
            </>
          ) : (
            <>Table #{id.toString()} is already in play. Sign in to take your seat again.</>
          )
        }
        enterLabel={view.status === Status.Waiting ? "Join the table" : "Open the table"}
        onFinish={onEnter}
        onStart={onStart}
        ready={walletReady && (seated || !canJoin)}
        waitText={!walletReady ? "Preparing your game wallet…" : (busy ?? "Taking your seat…")}
        error={error}
        onRetry={() => void join()}
      />
    </main>
  );
}

export default function TablePage({ id }: { id: string }) {
  const tableId = /^\d+$/.test(id) ? BigInt(id) : null;
  const view = useTableView(tableId);
  const w = useWallet();
  const [welcome, setWelcome] = useState(false);
  const [entered, setEntered] = useState(false);

  if (tableId === null || view === "missing") {
    return (
      <main className={styles.page}>
        <h1 className={styles.title}>Table not found</h1>
        <Link href="/play">Back to the tables</Link>
      </main>
    );
  }
  const me = w.address;
  const signedIn = w.authenticated && Boolean(me) && Boolean(w.walletClient);
  const isPlayer =
    Boolean(view) &&
    Boolean(me) &&
    (same(view!.players[0], me!) || (view!.players[1] !== zeroAddress && same(view!.players[1], me!)));
  const open = view ? view.status === Status.Waiting : false;
  const invited = view ? view.invitee === zeroAddress || (Boolean(me) && same(view.invitee, me!)) : false;
  const canJoin = open && (signedIn ? invited && !isPlayer : true);

  // A visitor who is not seated yet gets the invitation (room, sign-in, handshake). It stays up
  // until its clip has ended, also while the wallet is created and after the seat is taken.
  // A signed-in visitor whose wallet is still loading is not a guest: wait for the wallet.
  const walletLoading = w.authenticated && (w.settingUp || !signedIn);
  if (
    view &&
    w.ready &&
    !entered &&
    !welcome &&
    !walletLoading &&
    (!w.authenticated || (canJoin && !isPlayer))
  )
    setWelcome(true);
  if (view && welcome && !entered)
    return (
      <Invitation
        id={tableId}
        view={view}
        canJoin={canJoin}
        seated={isPlayer}
        onEnter={() => setEntered(true)}
      />
    );

  if (!view || !w.ready || (w.authenticated && w.settingUp))
    return <main className={styles.page}>Loading the table…</main>;
  if (!signedIn || !me || !w.walletClient) return <main className={styles.page}>Loading the table…</main>;

  if (isPlayer) return <PlayerTable id={tableId} me={me} wallet={w.walletClient} view={view} />;

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>{open ? "This table is private" : "This table is already taken"}</h1>
      <Link href="/play">Create your own table</Link>
    </main>
  );
}
