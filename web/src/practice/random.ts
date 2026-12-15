// Randomness for the practice engine and the bot. Production uses the browser's crypto;
// tests and simulations use a seeded generator so runs are reproducible.
import type { Face } from "@/game-screen/types";

/** Returns `n` random bytes. */
export type ByteSource = (n: number) => Uint8Array;

export const cryptoBytes: ByteSource = (n) => {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
};

/** mulberry32: a small, fast seeded PRNG. Not for security; for reproducible tests only. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededBytes(seed: number): ByteSource {
  const rng = seededRng(seed);
  return (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.floor(rng() * 256);
    return out;
  };
}

/** One fair die: bytes 252..255 are redrawn so each face is exactly 1/6. */
export function rollDie(bytes: ByteSource): Face {
  for (;;) {
    const b = bytes(1)[0] ?? 255;
    if (b < 252) return ((b % 6) + 1) as Face;
  }
}

export function rollDice(count: number, bytes: ByteSource): Face[] {
  return Array.from({ length: count }, () => rollDie(bytes));
}
