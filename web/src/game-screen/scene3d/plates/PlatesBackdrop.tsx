"use client";

import { useEffect } from "react";
import styles from "./plates.module.css";

// Pre-rendered backdrop: the room and the guest are pictures, and only the dice are live 3D drawn
// on top. The backdrop is decoration and carries no game state.
//
// The handshake clip plays once, right after sign-in (start page or invitation; owner design
// 2026-12-15). The table therefore opens where that clip ended: the guest at the table, hand out.
// That picture stays while the match is set up on-chain, breathing slowly so the wait does not look
// frozen, and then dissolves into the felt seen from above when the dice are thrown. No cut, no
// second run of the clip, no jump from an empty room to the guest (owner feedback 2026-12-15).

export type PlateStage = "idle" | "intro" | "game";

const A = "/assets/plates/";

type Props = {
  stage: PlateStage;
  reducedMotion: boolean;
  /** Tells the scene that nothing is playing and the dock may show. */
  onIntroDone(done: boolean): void;
};

/** A missing plate must not show the browser's broken-image icon over the scene. */
function hideBroken(e: React.SyntheticEvent<HTMLImageElement>): void {
  e.currentTarget.style.visibility = "hidden";
}

export default function PlatesBackdrop({ stage, reducedMotion, onIntroDone }: Props) {
  useEffect(() => {
    onIntroDone(true);
  }, [onIntroDone]);

  return (
    <div className={styles.backdrop} aria-hidden="true" data-stage={stage}>
      {/* eslint-disable @next/next/no-img-element -- full-screen plates; no layout to optimise */}
      <img
        className={reducedMotion ? styles.layer : styles.layerBreathing}
        src={`${A}intro-last.jpg`}
        alt=""
        onError={hideBroken}
      />
      <img
        className={stage === "game" ? styles.layerOn : styles.layerOff}
        src={`${A}table.jpg`}
        alt=""
        onError={hideBroken}
      />
      {/* eslint-enable @next/next/no-img-element */}
    </div>
  );
}
