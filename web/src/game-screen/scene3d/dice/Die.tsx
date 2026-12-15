"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { type Mesh, MeshStandardMaterial } from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { Face } from "../../types";
import { dieFace } from "../materials/card";
import { RADIUS, SIZE } from "./faces";

// One die: a rigid cube of matte red card with crisp bevelled edges, a folded strip along every edge and printed cream
// dots (reference/paper/dice-blank.png). It is blank unless `labels` is given; labels exist only
// once the player's own values are decrypted. No squash, no glow.

const CARD = "#d62a24";
const DOT = "#f1e8d6";

const geometry = new RoundedBoxGeometry(SIZE, SIZE, SIZE, 8, RADIUS);
/** BoxGeometry groups (+x, -x, +y, -y, +z, -z) to FACES indices in faces.ts. */
const GROUP_TO_FACE = [4, 5, 0, 1, 2, 3] as const;

const plain = new Map<number, MeshStandardMaterial>();
const lit = new Map<number, MeshStandardMaterial>();

function material(value: Face | 0, highlight: boolean): MeshStandardMaterial {
  const cache = highlight ? lit : plain;
  let m = cache.get(value);
  if (!m) {
    const maps = dieFace(value, CARD, DOT);
    m = new MeshStandardMaterial({
      ...maps,
      roughness: 0.95,
      metalness: 0,
      envMapIntensity: 0.35,
      emissive: highlight ? "#ff6a32" : "#000000",
      emissiveIntensity: 0,
    });
    cache.set(value, m);
  }
  return m;
}

type Props = { labels: Face[] | null; highlight: boolean; reducedMotion: boolean };

export default function Die({ labels, highlight, reducedMotion }: Props) {
  const materials = useMemo(
    () => GROUP_TO_FACE.map((face) => material(labels ? labels[face]! : 0, highlight)),
    [labels, highlight],
  );

  // The round result marks matching dice with a calm warm tint; nothing moves.
  const mesh = useRef<Mesh>(null);
  useFrame((state) => {
    if (!highlight || !mesh.current) return;
    const k = reducedMotion ? 0.22 : 0.12 + 0.1 * Math.sin(state.clock.elapsedTime * 2.2);
    for (const m of mesh.current.material as MeshStandardMaterial[]) m.emissiveIntensity = k;
  });

  return <mesh ref={mesh} geometry={geometry} material={materials} castShadow receiveShadow />;
}
