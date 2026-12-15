import { Quaternion, Vector3 } from "three";
import type { Face } from "../../types";

// Pure die geometry and labelling, ported from reference/scene-prototype.html.
// No React and no rendering here, so it can be tested headless.

export const SIZE = 1.5;
/** Softly rounded edges and corners of a card cube (reference/paper/dice-blank.png). */
export const RADIUS = 0.19;
export const HALF = SIZE / 2;
export const PIP_GAP = 0.27;
export const PIP_RADIUS = 0.105;

type Vec3 = readonly [number, number, number];

/** Six faces in opposite pairs: (0,1), (2,3), (4,5). `u` and `v` span the face. */
export const FACES: readonly { n: Vec3; u: Vec3; v: Vec3 }[] = [
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
];

/** Pip grid coordinates (in units of PIP_GAP) for each value. */
export const PIPS: Readonly<Record<Face, readonly (readonly [number, number])[]>> = {
  1: [[0, 0]],
  2: [
    [-1, 1],
    [1, -1],
  ],
  3: [
    [-1, 1],
    [0, 0],
    [1, -1],
  ],
  4: [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
  ],
  5: [
    [-1, -1],
    [-1, 1],
    [0, 0],
    [1, -1],
    [1, 1],
  ],
  6: [
    [-1, -1],
    [-1, 0],
    [-1, 1],
    [1, -1],
    [1, 0],
    [1, 1],
  ],
};

const VALPAIRS: readonly (readonly [Face, Face])[] = [
  [1, 6],
  [2, 5],
  [3, 4],
];

/**
 * Labels for the six faces so that face `topIdx` shows `value` and opposite faces sum to 7.
 * The die is thrown blank; labels are attached only after the player's own value is known,
 * so the physics never has to produce a particular face.
 */
export function labelsFor(topIdx: number, value: Face): Face[] {
  const labels = new Array<Face>(6);
  const topPair = topIdx >> 1;
  labels[topIdx] = value;
  labels[topIdx ^ 1] = (7 - value) as Face;
  const restPairs = [0, 1, 2].filter((p) => p !== topPair);
  const restVals = VALPAIRS.filter(([a, b]) => a !== value && b !== value);
  restPairs.forEach((pair, i) => {
    const vals = restVals[i]!;
    labels[pair * 2] = vals[0];
    labels[pair * 2 + 1] = vals[1];
  });
  return labels;
}

const tmp = new Vector3();

/** Index of the face whose normal points most upward for a die rotated by `q`. */
export function topFaceIndex(q: Quaternion): number {
  let best = 0;
  let bestY = -Infinity;
  FACES.forEach((face, i) => {
    const y = tmp.set(face.n[0], face.n[1], face.n[2]).applyQuaternion(q).y;
    if (y > bestY) {
      bestY = y;
      best = i;
    }
  });
  return best;
}

/** World-up component of the top face normal: 1 means the die lies perfectly flat. */
export function topFaceUpness(q: Quaternion): number {
  const face = FACES[topFaceIndex(q)]!;
  return tmp.set(face.n[0], face.n[1], face.n[2]).applyQuaternion(q).y;
}

/** Local positions of the pips of `value` on face `faceIdx`. */
export function pipPositions(faceIdx: number, value: Face): Vector3[] {
  const f = FACES[faceIdx]!;
  const d = HALF - 0.02;
  return PIPS[value].map(([a, b]) => {
    const x = a * PIP_GAP;
    const y = b * PIP_GAP;
    return new Vector3(
      f.n[0] * d + f.u[0] * x + f.v[0] * y,
      f.n[1] * d + f.u[1] * x + f.v[1] * y,
      f.n[2] * d + f.u[2] * x + f.v[2] * y,
    );
  });
}

const Z = new Vector3(0, 0, 1);

/** Rotation that turns a +Z-facing pip so it lies on face `faceIdx`. */
export function faceQuaternion(faceIdx: number): Quaternion {
  const f = FACES[faceIdx]!;
  return new Quaternion().setFromUnitVectors(Z, new Vector3(f.n[0], f.n[1], f.n[2]));
}
