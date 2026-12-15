import { describe, expect, it } from "vitest";
import { Quaternion, Vector3 } from "three";
import { FACES, labelsFor, pipPositions, topFaceIndex } from "@/game-screen/scene3d/dice/faces";
import type { Face } from "@/game-screen/types";

const VALUES: Face[] = [1, 2, 3, 4, 5, 6];
const UP = new Vector3(0, 1, 0);

describe("labelsFor", () => {
  it("puts the value on the top face, 7 - value opposite, and uses 1..6 once each", () => {
    for (let top = 0; top < 6; top++) {
      for (const value of VALUES) {
        const labels = labelsFor(top, value);
        expect(labels).toHaveLength(6);
        expect(labels[top]).toBe(value);
        expect(labels[top ^ 1]).toBe(7 - value);
        for (let i = 0; i < 6; i += 2) expect(labels[i]! + labels[i + 1]!).toBe(7);
        expect([...labels].sort()).toEqual([1, 2, 3, 4, 5, 6]);
      }
    }
  });
});

describe("topFaceIndex", () => {
  it("returns the face whose normal points up, whatever the yaw", () => {
    for (let f = 0; f < 6; f++) {
      const n = new Vector3(...FACES[f]!.n);
      const toUp = new Quaternion().setFromUnitVectors(n, UP);
      expect(topFaceIndex(toUp)).toBe(f);
      for (const yaw of [0.3, 1.7, 3.1, 5.9]) {
        const q = new Quaternion().setFromAxisAngle(UP, yaw).multiply(toUp);
        expect(topFaceIndex(q)).toBe(f);
      }
    }
  });
});

describe("pipPositions", () => {
  it("returns `value` pips lying on the given face", () => {
    for (let f = 0; f < 6; f++) {
      const n = new Vector3(...FACES[f]!.n);
      for (const value of VALUES) {
        const pips = pipPositions(f, value);
        expect(pips).toHaveLength(value);
        for (const p of pips) expect(p.dot(n)).toBeGreaterThan(0.6);
      }
    }
  });
});
