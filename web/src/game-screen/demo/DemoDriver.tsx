"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Bid, BidFace, Face, GameScreen, GameScreenProps, Phase, Side } from "../types";
import styles from "./demo.module.css";

// Demo mode: a fake state machine that produces GameScreenProps without any chain.
// Privacy: the opponent exists here only as a dice count. The only opponent-derived number is one
// random integer added to the public count at a challenge; no per-die value is ever created.

const FACES: Face[] = [1, 2, 3, 4, 5, 6];
/** Stand-in for the on-chain roll (the transaction that starts a round). */
const ROLL_MS = 1200;
/** Stand-in for the decryption time (measured on Sepolia: about 6.5 s; shortened for the demo). */
const DECRYPT_MS = 2200;

type State = {
  phase: Phase;
  round: number;
  myCount: number;
  oppCount: number;
  values: Face[];
  myDice: Face[] | null;
  bid: Bid | null;
  lastBidder: Side | null;
  turn: Side | "none";
  result: GameScreenProps["roundResult"];
  winner: Side | null;
  /** True once the player has thrown once (signed the permit) in this session. */
  permit: boolean;
  pending: boolean;
};

const initial: State = {
  phase: "waiting",
  round: 0,
  myCount: 5,
  oppCount: 5,
  values: [5, 2, 3, 1, 6],
  myDice: null,
  bid: null,
  lastBidder: null,
  turn: "none",
  result: null,
  winner: null,
  permit: false,
  pending: false,
};

export default function DemoDriver({ screen: Screen }: { screen: GameScreen }) {
  const [s, setS] = useState<State>(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const throwDice = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setS((p) => ({
      ...p,
      phase: "rolling",
      round: p.round + 1,
      myDice: null,
      bid: null,
      lastBidder: null,
      turn: "none",
      result: null,
    }));
    // The driver never listens to the screen: like the real game, the phase comes from "outside".
    timer.current = setTimeout(() => {
      setS((p) => (p.phase === "rolling" ? { ...p, phase: "locked", pending: p.permit } : p));
      // With a permit from an earlier round the values arrive by themselves and the dice fly.
      timer.current = setTimeout(() => {
        setS((p) =>
          p.phase === "locked" && p.permit
            ? { ...p, phase: "bidding", myDice: p.values.slice(0, p.myCount), turn: "me", pending: false }
            : p,
        );
      }, DECRYPT_MS);
    }, ROLL_MS);
  }, []);

  // "Throw your dice" in the first round: the permit, then the same wait for the values.
  const look = useCallback(() => {
    setS((p) => (p.phase === "locked" && !p.pending ? { ...p, permit: true, pending: true } : p));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setS((p) =>
        p.phase === "locked" && p.pending
          ? { ...p, phase: "bidding", myDice: p.values.slice(0, p.myCount), turn: "me", pending: false }
          : p,
      );
    }, DECRYPT_MS);
  }, []);

  const bid = useCallback((quantity: number, face: BidFace) => {
    setS((p) =>
      p.phase === "bidding" ? { ...p, bid: { quantity, face }, lastBidder: "me", turn: "opponent" } : p,
    );
  }, []);

  const opponentBids = useCallback(() => {
    setS((p) => {
      if (p.phase !== "bidding") return p;
      const next: Bid = p.bid ? { quantity: p.bid.quantity + 1, face: p.bid.face } : { quantity: 2, face: 3 };
      return { ...p, bid: next, lastBidder: "opponent", turn: "me" };
    });
  }, []);

  const challenge = useCallback((challenger: Side) => {
    setS((p) => {
      if (p.phase !== "bidding" || !p.bid || p.lastBidder === challenger) return p;
      return { ...p, phase: "revealing", turn: "none" };
    });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setS((p) => {
        if (p.phase !== "revealing" || !p.bid) return p;
        const own = (p.myDice ?? p.values.slice(0, p.myCount)).filter(
          (v) => v === p.bid!.face || v === 1,
        ).length;
        const count = own + Math.floor(Math.random() * (p.oppCount + 1));
        const bidWasTrue = count >= p.bid.quantity;
        const loser: Side = bidWasTrue ? challenger : challenger === "me" ? "opponent" : "me";
        return { ...p, phase: "roundResult", result: { count, bid: p.bid, bidWasTrue, loser } };
      });
    }, 1800);
  }, []);

  const nextRound = useCallback(() => {
    setS((p) => {
      if (p.phase !== "roundResult" || !p.result) return p;
      const myCount = p.myCount - (p.result.loser === "me" ? 1 : 0);
      const oppCount = p.oppCount - (p.result.loser === "opponent" ? 1 : 0);
      if (myCount <= 2 || oppCount <= 2) {
        return { ...p, myCount, oppCount, phase: "finished", winner: myCount <= 2 ? "opponent" : "me" };
      }
      return {
        ...p,
        myCount,
        oppCount,
        phase: "waiting",
        result: null,
        myDice: null,
        bid: null,
        lastBidder: null,
      };
    });
  }, []);

  const props: GameScreenProps = {
    phase: s.phase,
    round: s.round,
    myDiceCount: s.myCount,
    opponentDiceCount: s.oppCount,
    lossLimit: 3,
    myDice: s.myDice,
    currentBid: s.bid,
    lastBidder: s.lastBidder,
    turn: s.turn,
    pending: s.pending,
    canFinishReveal: false,
    deadline: null,
    roundResult: s.result,
    matchResult: s.winner ? { winner: s.winner } : null,
    onLook: look,
    onBid: bid,
    onChallenge: () => challenge("me"),
    onFinishReveal: () => undefined,
  };

  const idle = s.phase === "waiting" || s.phase === "roundResult" || s.phase === "finished";

  return (
    <>
      <Screen {...props} />
      <details className={styles.panel} open>
        <summary>Demo controls</summary>
        <div className={styles.row}>
          <label>
            My dice
            <select
              value={s.myCount}
              disabled={!idle}
              onChange={(e) => setS((p) => ({ ...p, myCount: Number(e.target.value) }))}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            Opponent dice
            <select
              value={s.oppCount}
              disabled={!idle}
              onChange={(e) => setS((p) => ({ ...p, oppCount: Number(e.target.value) }))}
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>
        <div className={styles.row} role="group" aria-label="Values my dice will show">
          {s.values.slice(0, s.myCount).map((v, i) => (
            <select
              key={i}
              aria-label={`Value of die ${i + 1}`}
              value={v}
              disabled={s.myDice !== null}
              onChange={(e) =>
                setS((p) => ({
                  ...p,
                  values: p.values.map((x, j) => (j === i ? (Number(e.target.value) as Face) : x)),
                }))
              }
            >
              {FACES.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          ))}
        </div>
        <div className={styles.row}>
          <button
            type="button"
            onClick={throwDice}
            disabled={s.phase === "rolling" || s.phase === "revealing"}
          >
            Start a round
          </button>
          <button
            type="button"
            onClick={opponentBids}
            disabled={s.phase !== "bidding" || s.turn !== "opponent"}
          >
            Opponent raises
          </button>
          <button
            type="button"
            onClick={() => challenge("opponent")}
            disabled={s.phase !== "bidding" || s.lastBidder !== "me"}
          >
            Opponent challenges
          </button>
          <button type="button" onClick={nextRound} disabled={s.phase !== "roundResult"}>
            Take the die away
          </button>
        </div>
        <p className={styles.note}>
          Phase: {s.phase}, round {s.round}
        </p>
      </details>
    </>
  );
}
