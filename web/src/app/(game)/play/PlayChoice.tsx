"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useWallet } from "@/chain/wallet";
import { ensureGas } from "@/chain/gas";
import { enableGameOperator, getTestTokens, isOperatorSet, type TokenStep } from "@/chain/tokens";
import {
  activeBotTable,
  botAddress,
  botHealth,
  createTable,
  STAKE_PRESETS,
  type StakePreset,
} from "@/game/onchain/actions";
import styles from "./choice.module.css";

const STEP_TEXT: Record<TokenStep, string> = {
  mint: "Minting test tokens…",
  approve: "Approving the wrapper…",
  wrap: "Wrapping into confidential tokens…",
  operator: "Letting the game hold your stake…",
};

function StakePicker({ value, onChange }: { value: StakePreset; onChange(v: StakePreset): void }) {
  return (
    <div className={styles.pills} role="group" aria-label="Stake">
      {STAKE_PRESETS.map((p) => (
        <button
          key={p}
          type="button"
          className={styles.pill}
          aria-pressed={value === p}
          onClick={() => onChange(p)}
        >
          {p} tokens
        </button>
      ))}
    </div>
  );
}

/** Spec 003 FR-014: log in, then "Play with a friend" or "Play against the bot". */
export default function PlayChoice() {
  const w = useWallet();
  const router = useRouter();
  const [ready, setReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [friendStake, setFriendStake] = useState<StakePreset>(10);
  const [length, setLength] = useState<3 | 5>(3);
  const [botStake, setBotStake] = useState<StakePreset>(10);
  // Spec 006 FR-004/FR-009: the bot's health is checked when the page opens, not only on click.
  const [botOk, setBotOk] = useState<boolean | null>(null);
  // Spec 006 FR-002: one live table with the bot per player.
  // Keyed by the account it was found for, so another account never sees it.
  const [found, setFound] = useState<{ owner: string; id: bigint | null } | null>(null);
  const botTable = found && found.owner === w.address ? found.id : null;

  useEffect(() => {
    let live = true;
    const check = () =>
      botHealth()
        .then((h) => live && setBotOk(h.ok && botAddress() !== null))
        .catch(() => live && setBotOk(false));
    void check();
    const timer = setInterval(() => void check(), 15_000); // a short hiccup should not stick
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const bot = botAddress();
    const me = w.address;
    if (!me || !bot) return;
    let live = true;
    activeBotTable(me, bot)
      .then((id) => live && setFound({ owner: me, id }))
      .catch(() => live && setFound({ owner: me, id: null }));
    return () => {
      live = false;
    };
  }, [w.address]);

  useEffect(() => {
    if (!w.address) return;
    const me = w.address;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A failed read is not "the wallet is not set up": that would start the set-up again for a
    // wallet that is ready. Ask again instead.
    const ask = () =>
      isOperatorSet(me)
        .then((ok) => live && setReady(ok))
        .catch(() => {
          if (live) timer = setTimeout(ask, 2_000);
        });
    void ask();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [w.address]);

  // The sign-in lives on the start card: a logged-out visitor goes back there.
  useEffect(() => {
    if (w.ready && !w.authenticated) router.replace("/");
  }, [w.ready, w.authenticated, router]);

  // Owner decision 2026-12-15: a new game wallet is set up by itself (free test gas from our
  // drip, then test tokens), signed by the embedded wallet without pop-ups. No button to press.
  const setupFor = useRef<string | null>(null);
  useEffect(() => {
    const wallet = w.walletClient;
    const me = w.address;
    if (ready !== false || !wallet || !me || !w.onSepolia || setupFor.current === me) return;
    setupFor.current = me;
    void (async () => {
      setError(null);
      setBusy("Getting free test gas…");
      try {
        const gifted = await ensureGas(me, w.getAccessToken);
        if (gifted) {
          setBusy(STEP_TEXT.operator);
          await enableGameOperator(wallet);
        } else await getTestTokens(wallet, 200n, (step) => setBusy(STEP_TEXT[step]));
        setReady(true);
      } catch (e) {
        setError(e instanceof Error ? e.message.split("\n")[0]! : "Could not set up your game wallet.");
      } finally {
        setBusy(null);
      }
    })();
  }, [ready, w.walletClient, w.address, w.onSepolia, w.getAccessToken]);

  if (!w.ready || !w.authenticated || w.settingUp)
    return (
      <main className={styles.main}>
        <Backdrop />
        <p className={styles.wait} aria-live="polite">
          {w.authenticated ? "Preparing your game wallet…" : "Loading…"}
        </p>
      </main>
    );

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message.split("\n")[0]! : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  const wallet = w.walletClient;
  const canPlay = Boolean(wallet) && w.onSepolia && ready === true && busy === null;
  const botBusy = !canPlay || botOk !== true;
  const botNote =
    botTable !== null
      ? `Back to table #${botTable.toString()}`
      : botOk === null
        ? "Checking the bot…"
        : botOk === false
          ? "Back soon"
          : canPlay
            ? "Ready now"
            : "Getting ready…";

  const playBot = () =>
    void run("Calling the bot…", async () => {
      const health = await botHealth();
      const bot = botAddress();
      if (!health.ok || !bot) {
        setBotOk(false);
        throw new Error("The bot is having technical trouble. Try again later.");
      }
      const id = await createTable(wallet!, botStake, 3, bot);
      router.push(`/t/${id}`);
    });

  const playFriend = () =>
    void run("Creating your table…", async () => {
      const id = await createTable(wallet!, friendStake, length);
      router.push(`/t/${id}`);
    });

  return (
    <main className={styles.main}>
      <Backdrop />
      <p className={styles.account}>
        {w.address?.slice(0, 6)}…{w.address?.slice(-4)}
        <button type="button" className={styles.logout} onClick={() => void w.logout()}>
          Log out
        </button>
      </p>

      <header className={styles.head}>
        <h1 className={styles.title}>Place your chip</h1>
        <p className={styles.sub}>Who sits across from you tonight?</p>
      </header>

      <div className={styles.notes}>
        {!w.onSepolia && (
          <p className={styles.note}>
            Your wallet is on another network.{" "}
            <button type="button" className={styles.noteButton} onClick={w.switchToSepolia}>
              Switch to Sepolia
            </button>
          </p>
        )}
        {ready === false && wallet && (
          <div className={styles.note}>
            <p>
              Setting up your game wallet: free test gas and test tokens for the stake. It takes about half a
              minute and needs no confirmations. Everything here exists only on the Sepolia test network.
            </p>
            {busy === null && error !== null && (
              <button
                type="button"
                className={styles.noteButton}
                onClick={() =>
                  void run("tokens", async () => {
                    setBusy("Getting free test gas…");
                    const gifted = await ensureGas(w.address!, w.getAccessToken);
                    if (gifted) await enableGameOperator(wallet);
                    else await getTestTokens(wallet, 200n, (step) => setBusy(STEP_TEXT[step]));
                    setReady(true);
                  })
                }
              >
                Try again
              </button>
            )}
          </div>
        )}
        {busy && (
          <p className={styles.busy} aria-live="polite">
            {busy === "tokens" ? "Getting test tokens…" : busy}
          </p>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>

      <div className={styles.chips}>
        <section className={styles.col} aria-labelledby="bot">
          <button
            type="button"
            className={`${styles.chip} ${styles.red}`}
            disabled={botTable === null && botBusy}
            aria-label={botTable !== null ? "Continue your match with the bot" : "Play against the bot"}
            onClick={() => (botTable !== null ? router.push(`/t/${botTable}`) : playBot())}
          >
            <span className={styles.ring}>
              <span className={styles.face}>
                <svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" className={styles.icon}>
                  <rect x="4" y="7" width="16" height="12" rx="3" />
                  <path d="M12 7V4" />
                  <circle cx="12" cy="3.2" r="1" />
                  <circle cx="9" cy="12.5" r="1.2" />
                  <circle cx="15" cy="12.5" r="1.2" />
                  <path d="M9.5 16h5" />
                </svg>
                <span id="bot" className={styles.chipName}>
                  The bot
                </span>
                <span className={styles.chipNote}>{botNote}</span>
              </span>
            </span>
          </button>
          <p className={styles.desc}>
            A real encrypted match with a stake. The bot cannot see your dice either.
          </p>
          {botTable === null && <StakePicker value={botStake} onChange={setBotStake} />}
          {botOk === false && (
            <p className={styles.error} role="status">
              The bot is having technical trouble. Try again later.
            </p>
          )}
        </section>

        <section className={styles.col} aria-labelledby="friend">
          <button
            type="button"
            className={`${styles.chip} ${styles.green}`}
            disabled={!canPlay}
            aria-label="Create a table and play with a friend"
            onClick={playFriend}
          >
            <span className={styles.ring}>
              <span className={styles.face}>
                <svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" className={styles.icon}>
                  <circle cx="8" cy="8" r="3" />
                  <circle cx="16.5" cy="8.5" r="2.6" />
                  <path d="M2.5 19c.6-3.4 2.8-5.5 5.5-5.5s4.9 2.1 5.5 5.5" />
                  <path d="M14 14.2c.8-.5 1.6-.7 2.5-.7 2.5 0 4.4 1.9 5 5.5" />
                </svg>
                <span id="friend" className={styles.chipName}>
                  A friend
                </span>
                <span className={`${styles.chipNote} ${styles.chipNoteRed}`}>
                  {canPlay ? "Send a link" : "Getting ready…"}
                </span>
              </span>
            </span>
          </button>
          <p className={styles.desc}>
            Create a table and send your friend the link. The game starts when they sit down.
          </p>
          <StakePicker value={friendStake} onChange={setFriendStake} />
          <div className={styles.pills} role="group" aria-label="Match length">
            <button
              type="button"
              className={styles.pill}
              aria-pressed={length === 3}
              onClick={() => setLength(3)}
            >
              Short (lose 3 dice)
            </button>
            <button
              type="button"
              className={styles.pill}
              aria-pressed={length === 5}
              onClick={() => setLength(5)}
            >
              Classic (lose 5)
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}

/** The intro's last frame, blurring in: the guest has shaken hands, now pick an opponent. */
function Backdrop() {
  return (
    <div className={styles.backdrop} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element -- a full-screen plate */}
      <img src="/assets/plates/intro-last.jpg" alt="" />
    </div>
  );
}
