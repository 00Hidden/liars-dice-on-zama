import type RAPIER_NS from "@dimforge/rapier3d-compat";
import { HALF, RADIUS } from "./faces";

// Throw physics shared by the browser scene (through @react-three/rapier) and the headless tests
// (through @dimforge/rapier3d-compat). Every number lives here once, so the tests cover what the
// player sees. Nothing in this file knows a die's value: dice are thrown blank.

type Rapier = typeof RAPIER_NS;

export const STEP = 1 / 60;
export const GRAVITY = -32;
export const DIE = {
  /** Half-extent of the cuboid core; the rounded border adds RADIUS on every side. */
  core: HALF - RADIUS,
  border: RADIUS,
  restitution: 0.12,
  friction: 0.85,
  linearDamping: 0.45,
  angularDamping: 0.9,
  density: 1.1,
} as const;
/** Felt: almost no bounce, plenty of grip. */
export const GROUND = { restitution: 0.04, friction: 1.0 } as const;
/** Frictionless and bouncy, so a die cannot stay leaning on an invisible wall. */
export const WALL = { restitution: 0.3, friction: 0 } as const;
export const REST = { linear: 0.06, angular: 0.08, seconds: 0.3 } as const;
/** A resting die counts as flat when its top face normal is this close to straight up. */
export const FLAT_UPNESS = 0.98;
/** Minimum distance between the centres of two resting dice. */
export const MIN_GAP = 2.1;

export const CAMERA = { fov: 35, elevation: (70 * Math.PI) / 180, lookAtZ: -1 } as const;

export type Layout = {
  aspect: number;
  dist: number;
  camera: { position: [number, number, number]; lookAt: [number, number, number] };
  visW: number;
  visD: number;
  /** Where dice may come to rest: centre (0, cz), half-sizes rx and rz. */
  zone: { rx: number; rz: number; cz: number; spawnZ: number };
};

/** Camera and dice zone for a viewport aspect ratio (port of the prototype's layout()). */
/**
 * `zoom` below 1 pulls the camera back: the dice look smaller and the visible table grows.
 */
export function layoutFor(aspect: number, zoom = 1): Layout {
  const a = Math.max(0.3, aspect);
  const dist = (a >= 1.6 ? 13 : 13 * Math.pow(1.6 / a, 0.6)) / zoom;
  const visH = 2 * Math.tan((CAMERA.fov * Math.PI) / 360) * dist;
  const visW = visH * a;
  const visD = visH / Math.sin(CAMERA.elevation);
  const rx = Math.max(1.6, visW / 2 - 2.0);
  const rz = Math.max(2.0, (visD / 2 - 2.0) * 0.8);
  const cz = CAMERA.lookAtZ + visD * 0.08;
  return {
    aspect: a,
    dist,
    camera: {
      position: [0, dist * Math.sin(CAMERA.elevation), dist * Math.cos(CAMERA.elevation) + CAMERA.lookAtZ],
      lookAt: [0, 0, CAMERA.lookAtZ],
    },
    visW,
    visD,
    zone: { rx, rz, cz, spawnZ: cz + rz + 5.5 },
  };
}

/** Small seeded generator so throws are reproducible in tests. */
export function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export type Point = { x: number; z: number };

/** Rest targets inside the zone, at least MIN_GAP apart (best effort after many tries). */
export function sampleTargets(n: number, layout: Layout, rng: () => number): Point[] {
  const { rx, rz, cz } = layout.zone;
  let gap = MIN_GAP + 0.5;
  for (let round = 0; round < 8; round++) {
    const pts: Point[] = [];
    for (let tries = 0; tries < 400 && pts.length < n; tries++) {
      const p = { x: (rng() * 2 - 1) * rx, z: cz + (rng() * 2 - 1) * rz * 0.9 };
      if (pts.every((q) => Math.hypot(p.x - q.x, p.z - q.z) >= gap)) pts.push(p);
    }
    if (pts.length === n) return pts;
    gap = Math.max(1.9, gap - 0.15);
  }
  // Fallback: an evenly spaced row (only reachable on extremely narrow viewports).
  return Array.from({ length: n }, (_, i) => ({ x: (i - (n - 1) / 2) * 1.9, z: cz }));
}

export type ThrowPlan = {
  position: [number, number, number];
  rotation: [number, number, number, number];
  linvel: [number, number, number];
  angvel: [number, number, number];
};

function randomQuaternion(rng: () => number): [number, number, number, number] {
  const u1 = rng();
  const u2 = rng() * Math.PI * 2;
  const u3 = rng() * Math.PI * 2;
  const a = Math.sqrt(1 - u1);
  const b = Math.sqrt(u1);
  return [a * Math.sin(u2), a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3)];
}

/**
 * Initial state of one thrown die: it starts below the bottom edge of the frame and flies toward
 * `target`, landing a little short and tumbling the rest of the way.
 */
export function planThrow(target: Point, layout: Layout, rng: () => number): ThrowPlan {
  const { spawnZ, rx } = layout.zone;
  const sx = target.x * 0.5 + (rng() * 2 - 1) * Math.min(1.5, rx * 0.4);
  const sy = 2.6 + rng() * 1.6;
  const sz = spawnZ + rng() * 1.5;
  // Land a little before the target (toward the thrower), but always beyond the near curb.
  const curbZ = nearCurbZ(layout);
  const landZ = Math.min(target.z + 0.5 + rng() * 0.5, curbZ - HALF - 0.6);
  const landX = sx + (target.x - sx) * 0.9;
  // Lengthen the flight until the die clears the curb with room to spare.
  let t = 0.6 + rng() * 0.12;
  let vy = 0;
  for (let i = 0; i < 12; i++) {
    vy = (HALF - sy - 0.5 * GRAVITY * t * t) / t;
    const tCurb = (t * (curbZ - sz)) / (landZ - sz);
    const yCurb = sy + vy * tCurb + 0.5 * GRAVITY * tCurb * tCurb;
    if (yCurb >= CURB_HEIGHT + HALF + 0.6) break;
    t += 0.06;
  }
  // Air drag (linear damping) slows the die in flight; start a little faster to land where planned.
  const drag = (DIE.linearDamping * t) / (1 - Math.exp(-DIE.linearDamping * t));
  vy *= drag;
  const vx = ((landX - sx) / t) * drag;
  const vz = ((landZ - sz) / t) * drag;
  const spin = () => (rng() * 2 - 1) * 9;
  return {
    position: [sx, sy, sz],
    rotation: randomQuaternion(rng),
    linvel: [vx, vy, vz],
    angvel: [spin() - 4, spin(), spin()],
  };
}

export const CURB_HEIGHT = 1.1;
/** Z of the low invisible curb at the near (bottom) edge of the dice zone. Dice fly in over it. */
export function nearCurbZ(layout: Layout): number {
  return layout.zone.cz + layout.zone.rz + HALF + 0.45;
}

/** Invisible walls that keep dice inside the frame (boxes: centre and half-extents). */
export function wallsFor(
  layout: Layout,
): { position: [number, number, number]; half: [number, number, number] }[] {
  const { rx, rz, cz, spawnZ } = layout.zone;
  const x = rx + HALF + 0.35;
  const far = cz - rz - HALF - 0.35;
  const near = spawnZ + 4;
  const h = 6;
  const midZ = (far + near) / 2;
  const lenZ = (near - far) / 2 + 1;
  return [
    { position: [-x - 0.5, h, midZ], half: [0.5, h, lenZ] },
    { position: [x + 0.5, h, midZ], half: [0.5, h, lenZ] },
    { position: [0, h, far - 0.5], half: [x + 1, h, 0.5] },
    { position: [0, h, near + 0.5], half: [x + 1, h, 0.5] },
    { position: [0, CURB_HEIGHT / 2, nearCurbZ(layout) + 0.1], half: [x + 1, CURB_HEIGHT / 2, 0.1] },
  ];
}

/** True once a body has stayed slow for REST.seconds. */
export class RestTracker {
  private calm = 0;
  update(linearSpeed: number, angularSpeed: number, dt: number): boolean {
    if (linearSpeed < REST.linear && angularSpeed < REST.angular) this.calm += dt;
    else this.calm = 0;
    return this.calm >= REST.seconds;
  }
  reset(): void {
    this.calm = 0;
  }
}

// ---------------------------------------------------------------- headless world (tests)

export function createWorld(R: Rapier, layout: Layout): RAPIER_NS.World {
  const world = new R.World({ x: 0, y: GRAVITY, z: 0 });
  world.timestep = STEP;
  world.createCollider(
    R.ColliderDesc.cuboid(60, 0.5, 60)
      .setTranslation(0, -0.5, 0)
      .setRestitution(GROUND.restitution)
      .setFriction(GROUND.friction),
  );
  for (const w of wallsFor(layout)) {
    world.createCollider(
      R.ColliderDesc.cuboid(w.half[0], w.half[1], w.half[2])
        .setTranslation(w.position[0], w.position[1], w.position[2])
        .setRestitution(WALL.restitution)
        .setFriction(WALL.friction),
    );
  }
  return world;
}

export function spawnDie(R: Rapier, world: RAPIER_NS.World, plan: ThrowPlan): RAPIER_NS.RigidBody {
  const [x, y, z] = plan.position;
  const [qx, qy, qz, qw] = plan.rotation;
  const body = world.createRigidBody(
    R.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setRotation({ x: qx, y: qy, z: qz, w: qw })
      .setLinvel(plan.linvel[0], plan.linvel[1], plan.linvel[2])
      .setAngvel({ x: plan.angvel[0], y: plan.angvel[1], z: plan.angvel[2] })
      .setLinearDamping(DIE.linearDamping)
      .setAngularDamping(DIE.angularDamping)
      .setCcdEnabled(true)
      .setCanSleep(false),
  );
  world.createCollider(
    R.ColliderDesc.roundCuboid(DIE.core, DIE.core, DIE.core, DIE.border)
      .setRestitution(DIE.restitution)
      .setFriction(DIE.friction)
      .setDensity(DIE.density),
    body,
  );
  return body;
}

// ---------------------------------------------------------------- recorded throw

/** Seven numbers per die and step: position (3) and rotation quaternion (4). */
export const FRAME_STRIDE = 7;
/** A throw may last 8 seconds at most; a longer one is thrown again. */
export const MAX_THROW_STEPS = 480;
export const THROW_TRIES = 80;

export type RecordedThrow = {
  dice: number;
  steps: number;
  /** steps * dice * FRAME_STRIDE numbers. */
  frames: Float32Array;
  /** Face of FACES that points up at rest, per die. */
  tops: number[];
};

/**
 * Simulates one whole throw of `n` dice before anything is drawn and records every step. The scene
 * plays the recording back, so the resting face of each die is known when the dice leave the hand
 * and they can fly with their pips on. The simulation is still value-blind: it takes no dice
 * values, and labelsFor() names the faces afterwards. Returns null if a die failed to lie flat in time or came to rest outside the frame (the caller tries again with new random numbers).
 */
export function simulateThrow(R: Rapier, layout: Layout, n: number, rng: () => number): RecordedThrow | null {
  const world = createWorld(R, layout);
  const targets = sampleTargets(n, layout, rng);
  const bodies = targets.map((t) => spawnDie(R, world, planThrow(t, layout, rng)));
  const trackers = bodies.map(() => new RestTracker());
  const tops: (number | null)[] = bodies.map(() => null);
  const data: number[] = [];
  const curbZ = nearCurbZ(layout);
  let outside = false;
  let steps = 0;

  // Every die stays a free body until all of them are calm at the same time, so a die at rest can
  // still be knocked by another one, as on a real table. Nothing ever pushes a die: a throw that
  // ends with a die leaning on another is thrown away and the caller tries again.
  let done = false;
  let tips = 0;
  while (steps < MAX_THROW_STEPS && !done && !outside) {
    world.step();
    let allCalm = true;
    bodies.forEach((body, i) => {
      const p = body.translation();
      const r = body.rotation();
      data.push(p.x, p.y, p.z, r.x, r.y, r.z, r.w);
      const lv = body.linvel();
      const av = body.angvel();
      if (!trackers[i]!.update(Math.hypot(lv.x, lv.y, lv.z), Math.hypot(av.x, av.y, av.z), STEP))
        allCalm = false;
    });
    steps++;
    if (!allCalm) continue;
    // A die balanced on an edge or leaning on another one tips over onto a face, the way a real
    // one does: a small turn about its resting edge, no push and no lift. It never jumps.
    let cocked = false;
    bodies.forEach((body, i) => {
      const q = body.rotation();
      const up = topUp(q);
      if (up.upness >= FLAT_UPNESS) return;
      cocked = true;
      const [ax, ay, az] = AXES[up.index]!;
      const n = rotate(q, ax, ay, az);
      // Turn axis: from the face normal toward world up.
      const tx = -n[2];
      const tz = n[0];
      const len = Math.hypot(tx, tz) || 1;
      body.applyTorqueImpulse({ x: (tx / len) * TIP, y: 0, z: (tz / len) * TIP }, true);
      trackers[i]!.reset();
    });
    if (cocked) {
      if (++tips > MAX_TIPS) outside = true;
      continue;
    }
    done = true;
    for (let i = 0; i < bodies.length; i++) {
      const up = topUp(bodies[i]!.rotation());
      // Knocked back over the near curb: it would rest outside the frame.
      if (bodies[i]!.translation().z > curbZ) outside = true;
      tops[i] = up.index;
    }
  }
  world.free();
  if (!done || outside || tops.some((t) => t === null)) return null;
  return { dice: n, steps, frames: Float32Array.from(data), tops: tops as number[] };
}

/**
 * Dice that collide in the air sometimes drop short of the lawn, so a throw is repeated until all
 * dice rest in the frame. The choice never depends on a value: none exists here.
 */
export function recordThrow(R: Rapier, layout: Layout, n: number, rng: () => number): RecordedThrow | null {
  for (let tries = 0; tries < THROW_TRIES; tries++) {
    const rec = simulateThrow(R, layout, n, rng);
    if (rec !== null) return rec;
  }
  return null;
}

/** Size of the turn that tips a cocked die onto a face, and how many tips one throw may use. */
const TIP = 1.4;
const MAX_TIPS = 12;

/** Rotates vector (x, y, z) by quaternion q. */
function rotate(
  q: { x: number; y: number; z: number; w: number },
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  const ix = q.w * x + q.y * z - q.z * y;
  const iy = q.w * y + q.z * x - q.x * z;
  const iz = q.w * z + q.x * y - q.y * x;
  const iw = -q.x * x - q.y * y - q.z * z;
  return [
    ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  ];
}

const AXES: readonly (readonly [number, number, number])[] = [
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
  [1, 0, 0],
  [-1, 0, 0],
];

/** Which local axis (same order as FACES) points most upward, and how straight. */
function topUp(q: { x: number; y: number; z: number; w: number }): { index: number; upness: number } {
  let index = 0;
  let upness = -Infinity;
  AXES.forEach(([x, y, z], i) => {
    // World-up component of the rotated axis (second row of the rotation matrix).
    const up =
      2 * (q.x * q.y + q.w * q.z) * x +
      (1 - 2 * (q.x * q.x + q.z * q.z)) * y +
      2 * (q.y * q.z - q.w * q.x) * z;
    if (up > upness) {
      upness = up;
      index = i;
    }
  });
  return { index, upness };
}
