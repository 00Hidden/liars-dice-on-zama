"use client";

import { useState } from "react";
import type { BidFace, GameScreenProps } from "../types";
import styles from "./hud.module.css";
import type { SceneModel } from "./model";

// Ordinary DOM over the canvas: every action is keyboard reachable, and dice values are repeated
// as text (DESIGN.md accessibility). It shows only the player's own values.

const NUMBER = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const FACE_PLURAL: Record<BidFace, string> = { 2: "twos", 3: "threes", 4: "fours", 5: "fives", 6: "sixes" };
const FACE_SINGLE: Record<BidFace, string> = { 2: "two", 3: "three", 4: "four", 5: "five", 6: "six" };
const BID_FACES: BidFace[] = [2, 3, 4, 5, 6];

export function bidText(quantity: number, face: BidFace): string {
  const n = NUMBER[quantity] ?? String(quantity);
  return `${n} ${quantity === 1 ? FACE_SINGLE[face] : FACE_PLURAL[face]}`;
}

type Props = {
  game: GameScreenProps;
  model: SceneModel;
  settled: boolean;
  /** Hide the dock for a moment (an intro is playing). Purely visual. */
  hold?: boolean;
};

export default function Hud({ game, model, settled, hold = false }: Props) {
  const total = game.myDiceCount + game.opponentDiceCount;
  // The controls start each new position (a new round, a new bid on the table) at the smallest bid
  // that is allowed there: "one two" to open, otherwise one die more of the same face. What the
  // player then picks is kept only for that position.
  const position = `${game.round}:${game.currentBid?.quantity ?? 0}:${game.currentBid?.face ?? 0}`;
  const cb = game.currentBid;
  const start: { quantity: number; face: BidFace } = !cb
    ? { quantity: 1, face: 2 }
    : cb.quantity < total
      ? { quantity: cb.quantity + 1, face: cb.face }
      : { quantity: cb.quantity, face: (cb.face < 6 ? cb.face + 1 : 6) as BidFace };
  const [rules, setRules] = useState(false);
  const [picked, setPicked] = useState<{ position: string; quantity: number; face: BidFace } | null>(null);
  const current = picked?.position === position ? picked : { position, ...start };
  const quantity = current.quantity;
  const face = current.face;
  const setQuantity = (n: number) => setPicked({ ...current, quantity: n });
  const setFace = (f: BidFace) => setPicked({ ...current, face: f });
  const q = Math.min(Math.max(1, quantity), Math.max(1, total));

  const myTurn = game.phase === "bidding" && game.turn === "me" && !game.pending && settled;
  const higher =
    !game.currentBid ||
    q > game.currentBid.quantity ||
    (q === game.currentBid.quantity && face > game.currentBid.face);
  const canChallenge = myTurn && game.currentBid !== null && game.lastBidder === "opponent";

  const waitingForDice = (game.phase === "rolling" || game.phase === "locked") && game.myDice === null;
  const turnText = waitingForDice
    ? model.canLook
      ? "Your dice are ready"
      : "Shaking the cup"
    : !settled
      ? "Dice in the air"
      : game.phase === "bidding"
        ? game.turn === "me"
          ? "Your move"
          : game.turn === "opponent"
            ? "Waiting for your opponent"
            : ""
        : "";
  const chips = Math.max(0, Math.min(5, Math.floor(game.myDiceCount)));

  // Dice left, drawn as pips: a red one is still in play, a dashed one is lost.
  const pips = (left: number) =>
    Array.from({ length: 5 }, (_, i) => <span key={i} className={i < left ? styles.pip : styles.pipLost} />);
  // One line of state under the bid: the round's result when there is one, else whose move it is.
  const status = model.resultText || turnText;

  return (
    <div className={styles.hud}>
      <header className={styles.corner}>
        <div className={styles.card}>
          <div className={styles.cardInner}>
            <div className={styles.cardHead}>
              <h1 className={styles.title}>Liar&apos;s Dice</h1>
              <span className={styles.round}>Round {Math.max(1, game.round)}</span>
            </div>
            <p className={styles.seat}>
              <span>You</span>
              <span className={styles.pips} aria-hidden="true">
                {pips(game.myDiceCount)}
              </span>
              <b aria-label={`${game.myDiceCount} dice left`}>{game.myDiceCount}</b>
            </p>
            <p className={styles.seat}>
              <span>Opponent</span>
              <span className={styles.pips} aria-hidden="true">
                {pips(game.opponentDiceCount)}
              </span>
              <b aria-label={`${game.opponentDiceCount} dice left`}>{game.opponentDiceCount}</b>
            </p>
          </div>
        </div>
        <button
          type="button"
          className={styles.help}
          aria-expanded={rules}
          aria-controls="how-to-play"
          onClick={() => setRules(!rules)}
        >
          How to play
        </button>
      </header>

      {rules && (
        <section
          id="how-to-play"
          className={styles.rules}
          role="dialog"
          aria-labelledby="how-to-play-title"
          onKeyDown={(e) => e.key === "Escape" && setRules(false)}
        >
          <div className={styles.rulesInner}>
            <h2 id="how-to-play-title" className={styles.rulesTitle}>
              How to play
            </h2>
            <ol className={styles.rulesList}>
              <li>You each have five dice. Only you can see yours.</li>
              <li>
                Take turns bidding how many dice of one face there are on the whole table, yours and theirs
                together: “three fives”. Ones are wild and count as any face.
              </li>
              <li>Every bid must be higher: more dice, or the same number of a higher face.</li>
              <li>
                Think the bid is too high? Say “I don&apos;t believe you”. The dice are counted. If the bid
                was true, you lose a die; if it was a bluff, the bidder does.
              </li>
              <li>
                Whoever loses {game.lossLimit === 5 ? "all five" : "three"} dice loses the match and the
                stake.
              </li>
            </ol>
            <p className={styles.rulesNote}>
              Your dice stay encrypted on-chain. A challenge reveals one number only: how many dice match the
              bid. Nobody ever sees your other dice, not even after the match.
            </p>
            <button type="button" className={styles.pill} autoFocus onClick={() => setRules(false)}>
              Got it
            </button>
          </div>
        </section>
      )}

      <div className={styles.center} aria-live="polite">
        {/* The line of state sits above the bid, clear of the dice (owner 2026-12-15). */}
        {status && <p className={styles.status}>{status}</p>}
        {game.currentBid && game.phase !== "roundResult" && (
          <p className={styles.bid}>
            <span className={styles.bidBy}>
              {game.lastBidder === "me" ? "You bid" : "Your opponent bids"}
            </span>
            {bidText(game.currentBid.quantity, game.currentBid.face)}
          </p>
        )}
      </div>

      <footer className={styles.dock} style={hold ? { visibility: "hidden" } : undefined}>
        <ul className={styles.chips} aria-label="Your dice" aria-live="polite">
          {Array.from({ length: chips }, (_, i) => {
            const v = settled ? game.myDice?.[i] : undefined;
            return (
              <li
                key={i}
                className={styles.chip}
                aria-label={v ? `Die ${i + 1}: ${v}` : `Die ${i + 1}: hidden`}
              >
                {v ?? "·"}
              </li>
            );
          })}
        </ul>

        {model.canLook && (
          <button type="button" className={styles.pill} onClick={game.onLook}>
            Throw your dice
          </button>
        )}

        {game.phase === "bidding" && (
          <div className={styles.tray}>
            <div className={styles.stepper} role="group" aria-label="Quantity">
              <button
                type="button"
                onClick={() => setQuantity(Math.max(1, q - 1))}
                aria-label="Fewer dice"
                disabled={q <= 1}
              >
                −
              </button>
              <output aria-live="polite">{q}</output>
              <button
                type="button"
                onClick={() => setQuantity(Math.min(total, q + 1))}
                aria-label="More dice"
                disabled={q >= total}
              >
                +
              </button>
            </div>
            <div className={styles.faces} role="radiogroup" aria-label="Face">
              {BID_FACES.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={face === f}
                  className={face === f ? styles.faceOn : styles.face}
                  onClick={() => setFace(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={styles.pill}
              onClick={() => game.onBid(q, face)}
              disabled={!myTurn || !higher}
            >
              Raise
            </button>
            <button
              type="button"
              className={styles.pillGhost}
              onClick={game.onChallenge}
              disabled={!canChallenge}
            >
              I don&apos;t believe you
            </button>
          </div>
        )}

        {game.canFinishReveal && (
          <button type="button" className={styles.pill} onClick={game.onFinishReveal}>
            Finish the reveal
          </button>
        )}
      </footer>
    </div>
  );
}
