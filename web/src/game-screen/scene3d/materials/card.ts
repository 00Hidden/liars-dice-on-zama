import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace } from "three";
import type { Face } from "../../types";
import { PIP_GAP, PIP_RADIUS, PIPS, SIZE } from "../dice/faces";

// Procedural textures for card props (no downloads): a die face with printed, slightly sunk dots,
// and a fine paper-fibre surface. Every map is drawn once on a canvas and shared.

const N = 512;

/** Deterministic noise so every page load draws the same fibre. */
function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Paper fibre height field in 0..1: short random strokes, blurred. */
function fibreHeight(size: number, seed: number): Float32Array {
  const r = rng(seed);
  const h = new Float32Array(size * size).fill(0.5);
  for (let k = 0; k < size * size * 0.08; k++) {
    const x = r() * size;
    const y = r() * size;
    const a = r() * Math.PI;
    const len = 2 + r() * 6;
    const v = (r() - 0.5) * 0.5;
    for (let s = 0; s < len; s++) {
      const px = Math.floor(x + Math.cos(a) * s) % size;
      const py = Math.floor(y + Math.sin(a) * s) % size;
      h[((py + size) % size) * size + ((px + size) % size)]! += v * 0.25;
    }
  }
  // one box blur pass softens the strokes into felt-like fibre
  const out = new Float32Array(h.length);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          sum += h[((y + dy + size) % size) * size + ((x + dx + size) % size)]!;
      out[y * size + x] = sum / 9;
    }
  return out;
}

/** Tangent-space normal map from a height field (strength in texels). */
function normalFromHeight(h: Float32Array, size: number, strength: number): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const l = h[y * size + ((x - 1 + size) % size)]!;
      const rr = h[y * size + ((x + 1) % size)]!;
      const u = h[((y - 1 + size) % size) * size + x]!;
      const d = h[((y + 1) % size) * size + x]!;
      let nx = (l - rr) * strength;
      let ny = (d - u) * strength;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * size + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  const tex = new CanvasTexture(c);
  tex.colorSpace = NoColorSpace;
  return tex;
}

export type FaceMaps = { map: CanvasTexture; normalMap: CanvasTexture; roughnessMap: CanvasTexture };

const faceCache = new Map<number, FaceMaps>();

/**
 * Maps for one die face showing `value` dots (0 = blank). Dots sit where faces.ts puts them
 * (PIP_GAP, PIP_RADIUS on a SIZE face), so the textured die and the rules agree.
 */
export function dieFace(value: Face | 0, card: string, dot: string): FaceMaps {
  const hit = faceCache.get(value);
  if (hit) return hit;
  const fibre = fibreHeight(N, 7 + value);
  const h = new Float32Array(N * N);
  const col = document.createElement("canvas");
  col.width = col.height = N;
  const g = col.getContext("2d")!;
  g.fillStyle = card;
  g.fillRect(0, 0, N, N);
  // faint colour variation of dyed card
  const cd = g.getImageData(0, 0, N, N);
  for (let i = 0; i < N * N; i++) {
    const f = (fibre[i]! - 0.5) * 70;
    cd.data[i * 4] = Math.max(0, Math.min(255, cd.data[i * 4]! + f));
    cd.data[i * 4 + 1] = Math.max(0, Math.min(255, cd.data[i * 4 + 1]! + f * 0.5));
    cd.data[i * 4 + 2] = Math.max(0, Math.min(255, cd.data[i * 4 + 2]! + f * 0.5));
    h[i] = fibre[i]! * 0.15;
  }
  g.putImageData(cd, 0, 0);
  // Each face is its own card panel: a lighter folded strip along the edges and a fine crease
  // between the strip and the panel, as on a cube wrapped in paper.
  const inset = N * 0.055;
  g.strokeStyle = "rgba(255, 150, 130, 0.28)";
  g.lineWidth = inset;
  g.strokeRect(inset / 2, inset / 2, N - inset, N - inset);
  g.strokeStyle = "rgba(90, 8, 6, 0.55)";
  g.lineWidth = N * 0.006;
  g.strokeRect(inset, inset, N - inset * 2, N - inset * 2);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      if (Math.abs(e - inset) < N * 0.004) h[y * N + x] = h[y * N + x]! - 0.5;
    }
  const rough = document.createElement("canvas");
  rough.width = rough.height = N;
  const rg = rough.getContext("2d")!;
  rg.fillStyle = "#cfcfcf";
  rg.fillRect(0, 0, N, N);
  if (value) {
    const px = (N / SIZE) * PIP_GAP;
    const pr = (N / SIZE) * PIP_RADIUS;
    for (const [a, b] of PIPS[value]) {
      const cx = N / 2 + a * px;
      const cy = N / 2 - b * px;
      // printed dot with a soft inner shadow on the lamp-away side (light comes from the upper right)
      const grad = g.createRadialGradient(cx + pr * 0.2, cy - pr * 0.2, pr * 0.1, cx, cy, pr);
      grad.addColorStop(0, dot);
      grad.addColorStop(0.75, dot);
      grad.addColorStop(1, "#b9ae98");
      g.fillStyle = grad;
      g.beginPath();
      g.arc(cx, cy, pr, 0, Math.PI * 2);
      g.fill();
      rg.fillStyle = "#9a9a9a";
      rg.beginPath();
      rg.arc(cx, cy, pr, 0, Math.PI * 2);
      rg.fill();
      // printed on the card: only a very shallow press mark in the height field
      for (let y = Math.floor(cy - pr - 2); y <= cy + pr + 2; y++)
        for (let x = Math.floor(cx - pr - 2); x <= cx + pr + 2; x++) {
          const d = Math.hypot(x - cx, y - cy) / pr;
          if (d < 1 && x >= 0 && y >= 0 && x < N && y < N)
            h[y * N + x] = h[y * N + x]! - 0.3 * Math.sqrt(1 - d * d);
        }
    }
  }
  const map = new CanvasTexture(col);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const roughnessMap = new CanvasTexture(rough);
  roughnessMap.colorSpace = NoColorSpace;
  const maps = { map, normalMap: normalFromHeight(h, N, 9), roughnessMap };
  faceCache.set(value, maps);
  return maps;
}

let fibreTex: CanvasTexture | null = null;

/** A tiling paper-fibre normal map for card and paper props. */
export function fibreNormal(): CanvasTexture {
  if (!fibreTex) {
    fibreTex = normalFromHeight(fibreHeight(256, 3), 256, 5);
    fibreTex.wrapS = fibreTex.wrapT = RepeatWrapping;
  }
  return fibreTex;
}
