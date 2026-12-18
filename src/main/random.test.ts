import { describe, expect, it } from 'vitest';
import { createSeededRandom, randomInteger } from './random.js';

describe('seeded random', () => {
  it('repeats the same sequence for the same seed', () => {
    const first = createSeededRandom(42);
    const second = createSeededRandom(42);

    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
  });

  it('keeps random integers inside the configured interval', () => {
    const random = createSeededRandom(7);

    for (let index = 0; index < 100; index += 1) {
      expect(randomInteger(1_000, 3_000, random)).toBeGreaterThanOrEqual(1_000);
      expect(randomInteger(1_000, 3_000, random)).toBeLessThanOrEqual(3_000);
    }
  });
});

