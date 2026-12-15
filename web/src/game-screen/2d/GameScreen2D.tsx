"use client";

import { useEffect, useMemo, useState } from "react";
import { BID_FACES, isRaise, legalRaises } from "@/game/rules";
import type { BidFace, Face, GameScreenProps } from "../types";
import styles from "./GameScreen2D.module.css";

// The 2D game screen. It draws only from GameScreenProps: the player's own dice when known, and
// the opponent only as a count of covered dice. It never decides a value.

const PIPS: Record<Face, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function Die({ value }: { value: Face }) {
  return (
    <span className={styles.die} role="img" aria-label={`${value}`}>
      {Array.from({ length: 9 }, (_, cell) =>
        PIPS[value].includes(cell) ? <span key={cell} className={styles.pip} /> : <span key={cell} />,
      )}
    </span>
  );
}

function useSecondsLeft(deadline: number | null): number | null {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (deadline === null) return;
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [deadline]);
  return deadline === null ? null : Math.max(0, deadline - now);
}

function dice(n: number): string {
  return `${n} ${n === 1 ? "die" : "dice"}`;
}

export default function GameScreen2D(props: GameScreenProps) {
  const {
    phase,
    round,
    myDiceCount,
    opponentDiceCount,
    myDice,
    currentBid,
    lastBidder,
    turn,
    roundResult,
    matchResult,
  } = props;
  const total = myDiceCount + opponentDiceCount;
  const myTurn = phase === "bidding" && turn === "me" && !props.pending;
  const raises = useMemo(() => legalRaises(currentBid, total), [currentBid, total]);
  const first = raises[0] ?? null;

  const [quantity, setQuantity] = useState<number>(first?.quantity ?? 1);
  const [face, setFace] = useState<BidFace>(first?.face ?? 2);
  // Move the picker to the lowest legal raise whenever the current bid changes.
  useEffect(() => {
    if (!first) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the picker when the bid changes
    setQuantity(first.quantity);
    setFace(first.face);
  }, [first?.quantity, first?.face]); // eslint-disable-line react-hooks/exhaustive-deps

  const choice = { quantity, face };
  const choiceLegal = quantity <= total && isRaise(currentBid, choice);
  const secondsLeft = useSecondsLeft(phase === "bidding" ? props.deadline : null);
  const showDice = myDice !== null && myDice.length === myDiceCount;

  let status = "";
  if (phase === "waiting") status = "Waiting for the other player.";
  else if (phase === "locked") status = "Your dice are ready. Throw them to see your hand.";
  else if (phase === "rolling") status = "Throwing the dice…";
  else if (phase === "revealing") status = "Counting under the cups…";
  else if (phase === "bidding")
    status = turn === "me" ? "Your move: raise the bid or call it a lie." : "Your opponent is thinking…";

  return (
    <section aria-label="Game" className={styles.screen}>
      <header>
        <h1 className={styles.title}>Liar&apos;s Dice</h1>
        <p className={styles.meta}>
          Round {round} · a player is out after losing {props.lossLimit} dice
          {secondsLeft !== null &&
            ` · ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")} left`}
        </p>
      </header>

      <div className={styles.table}>
        <div className={styles.side}>
          <span className={styles.label}>Opponent: {dice(opponentDiceCount)} under the cup</span>
          <div className={styles.dice} aria-hidden="true">
            {Array.from({ length: opponentDiceCount }, (_, i) => (
              <span key={i} className={styles.covered} />
            ))}
          </div>
        </div>

        <p className={styles.bid} aria-live="polite">
          {currentBid
            ? `${lastBidder === "me" ? "You bid" : "Opponent bids"}: at least ${currentBid.quantity} × ${currentBid.face}`
            : "No bid yet this round."}
        </p>

        <div className={styles.side}>
          <span className={styles.label}>Your dice ({myDiceCount})</span>
          <div className={styles.dice}>
            {showDice ? myDice.map((v, i) => <Die key={`${round}-${i}`} value={v} />) : null}
          </div>
          <span aria-live="polite" className={styles.label}>
            {showDice ? `Your dice: ${myDice.join(", ")}` : "Hidden until you throw."}
          </span>
        </div>
      </div>

      <p className={styles.status} aria-live="polite">
        {status}
      </p>

      {roundResult && (phase === "roundResult" || phase === "finished") && (
        <p aria-live="polite">
          The table shows {roundResult.count} {roundResult.count === 1 ? "match" : "matches"} for{" "}
          {roundResult.bid.quantity} × {roundResult.bid.face}: the bid was{" "}
          {roundResult.bidWasTrue ? "true" : "a lie"}.{" "}
          {roundResult.loser === "me" ? "You lose a die." : "Your opponent loses a die."}
        </p>
      )}

      {matchResult && (
        <p aria-live="assertive" className={styles.title} style={{ fontSize: 32 }}>
          {matchResult.winner === "me" ? "You won the match." : "You lost the match."}
        </p>
      )}

      <div className={styles.controls}>
        {phase === "locked" && (
          <div className={styles.row}>
            <button
              type="button"
              className={`${styles.button} ${styles.primary}`}
              onClick={props.onLook}
              disabled={props.pending}
            >
              Throw your dice
            </button>
          </div>
        )}

        {phase === "bidding" && (
          <>
            <div className={styles.row} role="group" aria-label="Quantity">
              <button
                type="button"
                className={styles.button}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                disabled={!myTurn || quantity <= 1}
                aria-label="Fewer dice"
              >
                −
              </button>
              <span className={styles.quantity} aria-live="polite">
                {quantity}
              </span>
              <button
                type="button"
                className={styles.button}
                onClick={() => setQuantity((q) => Math.min(total, q + 1))}
                disabled={!myTurn || quantity >= total}
                aria-label="More dice"
              >
                +
              </button>
              <span>×</span>
              {BID_FACES.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={styles.face}
                  aria-pressed={face === f}
                  aria-label={`face ${f}`}
                  onClick={() => setFace(f)}
                  disabled={!myTurn || !isRaise(currentBid, { quantity, face: f })}
                >
                  {f}
                </button>
              ))}
            </div>
            <div className={styles.row}>
              <button
                type="button"
                className={`${styles.button} ${styles.primary}`}
                onClick={() => props.onBid(quantity, face)}
                disabled={!myTurn || !choiceLegal}
              >
                Bid {quantity} × {face}
              </button>
              <button
                type="button"
                className={styles.button}
                onClick={props.onChallenge}
                disabled={!myTurn || !currentBid}
              >
                I don&apos;t believe you
              </button>
            </div>
          </>
        )}

        {phase === "revealing" && props.canFinishReveal && (
          <div className={styles.row}>
            <button type="button" className={styles.button} onClick={props.onFinishReveal}>
              Finish the reveal
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
