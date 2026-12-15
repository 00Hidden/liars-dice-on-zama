"use client";

import RAPIER from "@dimforge/rapier3d-compat";
import { useFrame } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Group, Quaternion } from "three";
import type { GameScreenProps } from "../../types";
import { dieView } from "../model";
import Die from "./Die";
import { FRAME_STRIDE, type Layout, type RecordedThrow, recordThrow, STEP } from "./throw";

// The player's dice. Nothing lies on the lawn until the player's own values are known
// (props.myDice, from decryption). Then one throw is simulated ahead of time with real physics,
// each die is labelled so that the face it will rest on shows its value, and the recording is
// played back: the dice fly with their pips on, like ordinary dice.

type Props = {
  game: GameScreenProps;
  /** Dice to draw: 0 until the values are known. */
  count: number;
  layout: Layout;
  reducedMotion: boolean;
  /** Internal to the scene: lets the HUD wait until the dice stopped moving. */
  onSettledChange(settled: boolean): void;
};

type Shot = { key: string; rec: RecordedThrow };

let rapierReady: Promise<void> | null = null;
function initRapier(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

const qa = new Quaternion();
const qb = new Quaternion();

export default function Dice({ game, count, layout, reducedMotion, onSettledChange }: Props) {
  const [shot, setShot] = useState<Shot | null>(null);
  const [settled, setSettled] = useState(true);
  const groups = useRef<(Group | null)[]>([]);
  const clock = useRef(0);
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  });

  const key = count > 0 ? `${game.round}-${count}` : null;

  // One throw per round, started when the values arrive.
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    void initRapier().then(() => {
      if (cancelled) return;
      const rec = recordThrow(RAPIER, layoutRef.current, count, Math.random);
      if (rec === null) return;
      clock.current = 0;
      setSettled(false);
      setShot({ key, rec });
    });
    return () => {
      cancelled = true;
    };
  }, [key, count]);

  const current = shot !== null && shot.key === key ? shot : null;
  useEffect(() => {
    onSettledChange(key === null || (current !== null && settled));
  }, [key, current, settled, onSettledChange]);

  useFrame((_, dt) => {
    if (!current) return;
    const { rec } = current;
    const last = rec.steps - 1;
    clock.current = reducedMotion ? last * STEP : Math.min(last * STEP, clock.current + dt);
    const exact = clock.current / STEP;
    const a = Math.min(last, Math.floor(exact));
    const b = Math.min(last, a + 1);
    const mix = exact - a;
    for (let i = 0; i < rec.dice; i++) {
      const g = groups.current[i];
      if (!g) continue;
      const oa = (a * rec.dice + i) * FRAME_STRIDE;
      const ob = (b * rec.dice + i) * FRAME_STRIDE;
      const f = rec.frames;
      g.position.set(
        f[oa]! + (f[ob]! - f[oa]!) * mix,
        f[oa + 1]! + (f[ob + 1]! - f[oa + 1]!) * mix,
        f[oa + 2]! + (f[ob + 2]! - f[oa + 2]!) * mix,
      );
      qa.set(f[oa + 3]!, f[oa + 4]!, f[oa + 5]!, f[oa + 6]!);
      qb.set(f[ob + 3]!, f[ob + 4]!, f[ob + 5]!, f[ob + 6]!);
      g.quaternion.copy(qa.slerp(qb, mix));
      g.visible = true;
    }
    if (a >= last && !settled) setSettled(true);
  });

  if (!current) return null;
  return (
    <>
      {current.rec.tops.map((top, i) => {
        const view = dieView(game, i, top);
        return (
          <group key={`${current.key}-${i}`} ref={(g) => void (groups.current[i] = g)} visible={false}>
            <Die labels={view.labels} highlight={view.highlight} reducedMotion={reducedMotion} />
          </group>
        );
      })}
    </>
  );
}
