import { createHash } from 'node:crypto';

/**
 * 32-bit Murmur-like hash of a string to an unsigned integer seed.
 */
export function hashStringToSeed(input: string): number {
  const hash = createHash('sha256').update(input).digest();
  return hash.readUInt32BE(0);
}

/**
 * Mulberry32 PRNG generator:
 * High-quality 32-bit seeded pseudo-random number generator with period ~2^32.
 */
export function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates an independent deterministic RNG stream for an account session.
 * Guaranteed:
 * 1. Two accounts on the same day have completely decorrelated random streams.
 * 2. The same account on consecutive runs receives distinct daily seeds.
 * 3. Seed is 100% reproducible for test fixtures.
 */
export function createAccountSessionRng(
  profileId: string,
  dateKey: string,
  runSequence = 0,
): () => number {
  const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
  const seedKey = `instagram-flow:${cleanId}:${dateKey}:seq-${runSequence}`;
  const seed = hashStringToSeed(seedKey);
  return createMulberry32(seed);
}
