"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useWallet } from "@/chain/wallet";
import styles from "./start.module.css";

const INTRO = "/assets/plates/intro.mp4";
/** The intro's last frame: /play opens on it, blurred. */
const AFTER_INTRO = "/assets/plates/intro-last.jpg";
/** If the clip stalls, the next screen still opens. */
const INTRO_LIMIT_MS = 20_000;
/** The short flicker between the clip and the table. */
const FLASH_MS = 450;
/** When the visitor last pressed a sign-in button on the card (ms; 0 = not). Memory only. */
let askedAt = 0;
const ASKED_FOR_MS = 2 * 60_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The corner index of the playing card: a five and a die. */
function Index({ flip }: { flip?: boolean }) {
  return (
    <span className={flip ? `${styles.index} ${styles.indexFlip}` : styles.index} aria-hidden="true">
      5
      <svg width="16" height="16" viewBox="0 0 16 16">
        <rect x="1" y="1" width="14" height="14" rx="3" fill="currentColor" />
        <circle cx="5" cy="5" r="1.4" fill="#f8f1df" />
        <circle cx="8" cy="8" r="1.4" fill="#f8f1df" />
        <circle cx="11" cy="11" r="1.4" fill="#f8f1df" />
      </svg>
    </span>
  );
}

type Props = {
  /** The line under the title. */
  lead?: ReactNode;
  /** The red italic heading over the sign-in. */
  heading?: string;
  /** Label of the button a signed-in visitor presses. */
  enterLabel?: string;
  /**
   * What opens after the clip. Default: the table choice at /play. When given, the card is an
   * invitation: the clip ends with a short flicker and then calls this.
   */
  onFinish?: () => void;
  /** False while what comes after the clip is not ready yet; the last frame stays until it is. */
  ready?: boolean;
  /** Shown over the last frame while waiting for `ready`. */
  waitText?: string | null;
  error?: string | null;
  onRetry?: () => void;
  /** Called once the visitor is signed in and has asked to go on (the clip starts). */
  onStart?: () => void;
};

/** Sign in on a playing card; once signed in, the intro plays and the next screen opens. */
export default function StartCard({
  lead,
  heading = "Start the game",
  enterLabel = "Sit down at the table",
  onFinish,
  ready = true,
  waitText = null,
  error = null,
  onRetry,
  onStart,
}: Props) {
  const w = useWallet();
  const router = useRouter();
  const [email, setEmail] = useState("");
  // "The visitor asked to go on" survives a remount of the card: the page around it can re-render
  // from scratch while Privy signs the visitor in, and the intro must still start afterwards. It is
  // kept in memory only (the app writes nothing to browser storage).
  const [asked, setAskedState] = useState(() => askedAt !== 0 && Date.now() - askedAt < ASKED_FOR_MS);
  const setAsked = useCallback((v: boolean) => {
    askedAt = v ? Date.now() : 0;
    setAskedState(v);
  }, []);
  const [clipOver, setClipOver] = useState(false);
  const [flash, setFlash] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const playing = asked && w.authenticated;
  const invitation = onFinish !== undefined;

  const endClip = useCallback(() => setClipOver(true), []);

  useEffect(() => {
    if (playing) onStart?.();
  }, [playing, onStart]);

  useEffect(() => {
    if (!playing) return;
    // Warm the picture /play opens on, so the cut from the clip is seamless.
    new Image().src = AFTER_INTRO;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- no clip with reduced motion
      setClipOver(true);
      return;
    }
    void video.current?.play().catch(() => setClipOver(true));
    const timer = setTimeout(endClip, INTRO_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [playing, endClip]);

  // The clip is over and what follows is ready: go on (an invitation flickers first).
  useEffect(() => {
    if (!playing || !clipOver || !ready) return;
    askedAt = 0;
    if (!invitation) {
      router.push("/play");
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the flicker starts when both are ready
    setFlash(true);
    const timer = setTimeout(onFinish, FLASH_MS);
    return () => clearTimeout(timer);
  }, [playing, clipOver, ready, invitation, onFinish, router]);

  if (playing) {
    const waiting = clipOver && !ready;
    return (
      <div className={styles.intro}>
        <video
          ref={video}
          className={styles.clip}
          src={INTRO}
          poster={clipOver ? AFTER_INTRO : undefined}
          muted
          playsInline
          autoPlay
          preload="auto"
          aria-label="The guest walks in and shakes your hand"
          onEnded={endClip}
          onError={endClip}
        />
        {!clipOver && (
          <button type="button" className={styles.skip} onClick={endClip}>
            Skip intro
          </button>
        )}
        {waiting && (
          <div className={styles.wait} aria-live="polite">
            {error ? (
              <>
                <p role="alert">{error}</p>
                {onRetry && (
                  <button type="button" className={styles.waitButton} onClick={onRetry}>
                    Try again
                  </button>
                )}
              </>
            ) : (
              <p>{waitText ?? "One moment…"}</p>
            )}
          </div>
        )}
        {flash && <div className={styles.flash} aria-hidden="true" />}
      </div>
    );
  }

  const withEmail = (e: React.FormEvent) => {
    e.preventDefault();
    setAsked(true);
    if (w.authenticated) return;
    const value = email.trim();
    w.login({ loginMethods: ["email"], prefill: EMAIL.test(value) ? { type: "email", value } : undefined });
  };

  return (
    <>
      <section className={styles.card} aria-labelledby="start-title">
        <div className={styles.inner}>
          <Index />
          <Index flip />
          {/* eslint-disable-next-line @next/next/no-img-element -- a small static picture */}
          <img className={styles.logo} src="/assets/dice-logo.png" alt="" width={70} height={70} />
          <h1 className={styles.name}>Liar&apos;s Dice</h1>
          <p className={styles.lead}>
            {lead ?? (
              <>
                Two players, five dice each, and a bid you can call a lie. Your dice stay encrypted on-chain:
                nobody sees them but you, not even the bot.
              </>
            )}
          </p>
          <h2 id="start-title" className={styles.start}>
            {heading}
          </h2>

          {w.authenticated ? (
            <>
              <p className={styles.signed}>
                Signed in{w.address ? ` as ${w.address.slice(0, 6)}…${w.address.slice(-4)}` : ""}.
              </p>
              <button type="button" className={styles.primary} onClick={() => setAsked(true)}>
                {enterLabel}
              </button>
              <button type="button" className={styles.secondary} onClick={() => void w.logout()}>
                Log out
              </button>
            </>
          ) : (
            <>
              <form className={styles.form} onSubmit={withEmail}>
                <label htmlFor="start-email" className={styles.label}>
                  Email
                </label>
                <input
                  id="start-email"
                  className={styles.input}
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <button type="submit" className={styles.primary} disabled={!w.ready}>
                  Continue with email
                </button>
              </form>
              <button
                type="button"
                className={styles.secondary}
                disabled={!w.ready}
                onClick={() => {
                  setAsked(true);
                  w.login({ loginMethods: ["wallet"] });
                }}
              >
                Or connect a wallet
              </button>
            </>
          )}
        </div>
      </section>
      <p className={styles.foot}>Sepolia testnet. Free test tokens, no real money.</p>
    </>
  );
}
