import { describe, expect, it } from 'vitest';
import { calculateSessionDurationMs, nextCyclicIndex } from './sequential-account-runner.js';

describe('sequential account schedule', () => {
  it('applies deterministic positive and negative jitter', () => {
    expect(calculateSessionDurationMs(5, 60, () => 0)).toBe(240_000);
    expect(calculateSessionDurationMs(5, 60, () => 1)).toBe(360_000);
  });

  it('wraps a matrix index back to the first account', () => {
    expect(nextCyclicIndex(0, 3)).toBe(1);
    expect(nextCyclicIndex(2, 3)).toBe(0);
  });
});
