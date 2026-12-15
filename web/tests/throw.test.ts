import { beforeAll, describe, expect, it } from "vitest";
import RAPIER from "@dimforge/rapier3d-compat";
import { Quaternion } from "three";
import { labelsFor, topFaceIndex, topFaceUpness } from "@/game-screen/scene3d/dice/faces";
import {
  FRAME_STRIDE,
  FLAT_UPNESS,
  layoutFor,
  mulberry32,
  sampleTargets,
  recordThrow,
  simulateThrow,
} from "@/game-screen/scene3d/dice/throw";
import type { Face } from "@/game-screen/types";

// Spec 004 test: over 500 simulated throws, after labelling, the top face shows exactly the
// decrypted value, the opposite face 7 - value, and all six labels are distinct.
// The simulation uses the same functions and constants as the browser scene (dice/throw.ts).

const THROWS = 500;

describe("throw", () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it(`${THROWS} single-die throws come to rest flat, inside the zone, with no forced face and no push`, () => {
    const rng = mulberry32(20261118);
    const layout = layoutFor(1456 / 816);
    const tops = [0, 0, 0, 0, 0, 0];
    let rejected = 0;
    for (let i = 0; i < THROWS; i++) {
      const rec = simulateThrow(RAPIER, layout, 1, rng);
      if (rec === null) {
        rejected++;
        continue;
      }
      const f = rec.frames;
      const o = (rec.steps - 1) * FRAME_STRIDE;
      const q = new Quaternion(f[o + 3], f[o + 4], f[o + 5], f[o + 6]);
      expect(topFaceUpness(q)).toBeGreaterThanOrEqual(FLAT_UPNESS);
      expect(topFaceIndex(q)).toBe(rec.tops[0]);
      tops[rec.tops[0]!]! += 1;
      expect(Math.abs(f[o]!)).toBeLessThanOrEqual(layout.zone.rx + 1.2);
      const value = (1 + Math.floor(rng() * 6)) as Face;
      const labels = labelsFor(rec.tops[0]!, value);
      expect(labels[rec.tops[0]!]).toBe(value);
      expect(labels[rec.tops[0]! ^ 1]).toBe(7 - value);
      expect(new Set(labels).size).toBe(6);
    }
    console.log(`single-die throws rejected: ${rejected}/${THROWS}, top faces ${tops.join(", ")}`);
    expect(rejected).toBeLessThan(THROWS / 10);
    // Nothing forces a result: every face ends up on top sometimes.
    for (const n of tops) expect(n).toBeGreaterThan(THROWS / 30);
  });

  it("a recorded die never moves upward after it first came to rest (no kicks)", () => {
    const rng = mulberry32(99);
    const layout = layoutFor(1456 / 816);
    for (let k = 0; k < 60; k++) {
      const n = 1 + (k % 5);
      const rec = recordThrow(RAPIER, layout, n, rng);
      expect(rec).not.toBeNull();
      if (!rec) continue;
      for (let i = 0; i < n; i++) {
        let calmSince = -1;
        for (let s = 1; s < rec.steps; s++) {
          const o = (s * n + i) * FRAME_STRIDE;
          const p = ((s - 1) * n + i) * FRAME_STRIDE;
          const dy = rec.frames[o + 1]! - rec.frames[p + 1]!;
          const near = Math.abs(rec.frames[o + 1]! - 0.75) < 0.02;
          if (near && Math.abs(dy) < 1e-3) calmSince = calmSince < 0 ? s : calmSince;
          else if (!near) calmSince = -1;
          // A die lying flat on the felt is never thrown up into the air again by itself.
          if (calmSince > 0 && s - calmSince > 30) expect(dy).toBeLessThan(0.05);
        }
      }
    }
  });

  it("200 recorded throws of 1 to 5 dice end flat on the recorded top face, inside the zone", () => {
    const rng = mulberry32(20261119);
    const layout = layoutFor(1456 / 816);
    let repeated = 0;
    for (let k = 0; k < 200; k++) {
      const n = 1 + (k % 5);
      if (simulateThrow(RAPIER, layout, n, rng) === null) repeated++;
      const rec = recordThrow(RAPIER, layout, n, rng);
      expect(rec).not.toBeNull();
      if (rec === null) continue;
      expect(rec.tops).toHaveLength(n);
      expect(rec.frames.length).toBe(rec.steps * n * FRAME_STRIDE);
      for (let i = 0; i < n; i++) {
        const o = ((rec.steps - 1) * n + i) * FRAME_STRIDE;
        const f = rec.frames;
        const q = new Quaternion(f[o + 3], f[o + 4], f[o + 5], f[o + 6]);
        // The face named before the throw is the face the playback ends on.
        expect(topFaceIndex(q)).toBe(rec.tops[i]);
        expect(topFaceUpness(q)).toBeGreaterThanOrEqual(FLAT_UPNESS - 1e-3);
        expect(Math.abs(f[o]!)).toBeLessThanOrEqual(layout.zone.rx + 1.2);
        expect(f[o + 2]!).toBeLessThanOrEqual(layout.zone.cz + layout.zone.rz + 1.2);
        expect(f[o + 1]!).toBeLessThan(1.2);
      }
      expect(rec.frames.every(Number.isFinite)).toBe(true);
    }
    // Repeats are expected (dice collide in the air); what matters is that a throw is always found.
    expect(repeated).toBeLessThan(120);
  });

  it("sampleTargets keeps dice apart and inside the zone", () => {
    const rng = mulberry32(7);
    for (const aspect of [1456 / 816, 390 / 844, 1]) {
      const layout = layoutFor(aspect);
      for (let n = 1; n <= 5; n++) {
        const pts = sampleTargets(n, layout, rng);
        expect(pts).toHaveLength(n);
        for (let a = 0; a < n; a++) {
          expect(Math.abs(pts[a]!.x)).toBeLessThanOrEqual(layout.zone.rx + 1e-6);
          for (let b = a + 1; b < n; b++) {
            expect(Math.hypot(pts[a]!.x - pts[b]!.x, pts[a]!.z - pts[b]!.z)).toBeGreaterThanOrEqual(1.9);
          }
        }
      }
    }
  });
});
