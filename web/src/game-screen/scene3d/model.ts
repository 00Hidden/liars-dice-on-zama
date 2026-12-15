import type { Face, GameScreenProps, Phase } from "../types";
import { labelsFor } from "./dice/faces";

// Pure mapping from GameScreenProps to what the scene draws. The scene renders from these
// functions only, so the privacy rules can be tested as plain data:
// - none of the player's dice is drawn until their own values are known (myDice !== null):
//   the dice wait in the hand and are thrown, pips on, once the values arrive;
// - the opponent appears only as a number of blank silhouettes.

export type ViewState = Phase;

export type DieView = {
  /** Labels of the six faces, or null for a blank die. */
  labels: Face[] | null;
  /** Number of pip meshes this die shows (0 when blank). */
  pipCount: number;
  /** Calm highlight in the round result. */
  highlight: boolean;
};

const BLANK: DieView = { labels: null, pipCount: 0, highlight: false };

/** True when myDice is present and consistent with the number of dice in play. */
export function ownValuesKnown(props: Pick<GameScreenProps, "myDice" | "myDiceCount">): boolean {
  return props.myDice !== null && props.myDice.length === props.myDiceCount;
}

/**
 * What die `index` shows. `topIdx` is the face that points up after the die came to rest
 * (null while it is still moving). The value always comes from props.myDice[index].
 */
export function dieView(props: GameScreenProps, index: number, topIdx: number | null): DieView {
  if (!ownValuesKnown(props) || topIdx === null) return BLANK;
  if (props.phase === "waiting") return BLANK;
  const value = props.myDice![index];
  if (value === undefined) return BLANK;
  const result = props.phase === "roundResult" ? props.roundResult : null;
  return {
    labels: labelsFor(topIdx, value),
    pipCount: 21,
    highlight: result !== null && (value === result.bid.face || value === 1),
  };
}

export type SceneModel = {
  view: ViewState;
  /** Player's dice on the lawn: 0 until their values are known. */
  diceCount: number;
  /** Blank dark cubes inside the opponent's cup. */
  silhouettes: number;
  canLook: boolean;
  resultText: string | null;
};

export function sceneModel(props: GameScreenProps): SceneModel {
  const r = props.roundResult;
  let resultText: string | null = null;
  if (props.matchResult) {
    resultText = props.matchResult.winner === "me" ? "You won the match" : "You lost the match";
  } else if (props.phase === "revealing") {
    resultText = "Counting under the cups";
  } else if (props.phase === "roundResult" && r) {
    const who = r.loser === "me" ? "You lose a die" : "Your opponent loses a die";
    resultText = `${r.count} on the table. The bid was ${r.bidWasTrue ? "true" : "a bluff"}. ${who}.`;
  }
  return {
    view: props.phase,
    diceCount: props.phase !== "waiting" && ownValuesKnown(props) ? clampCount(props.myDiceCount) : 0,
    silhouettes: clampCount(props.opponentDiceCount),
    // "Throw your dice" is the first permit of a session. Afterwards the game decrypts by itself:
    // `pending` is true while the values are on their way, and no button is offered.
    canLook: props.phase === "locked" && props.myDice === null && !props.pending,
    resultText,
  };
}

function clampCount(n: number): number {
  return Math.max(0, Math.min(5, Math.floor(n)));
}
