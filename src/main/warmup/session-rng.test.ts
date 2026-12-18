import { describe, expect, it } from 'vitest';
import { createAccountSessionRng, hashStringToSeed, createMulberry32 } from './session-rng.js';

describe('session-rng', () => {
  it('generates consistent sequence for identical seeds', () => {
    const rng1 = createMulberry32(123456);
    const rng2 = createMulberry32(123456);

    const seq1 = [rng1(), rng1(), rng1(), rng1()];
    const seq2 = [rng2(), rng2(), rng2(), rng2()];

    expect(seq1).toEqual(seq2);
    seq1.forEach(val => {
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThan(1);
    });
  });

  it('decorrelates two different accounts on the same date', () => {
    const rngA = createAccountSessionRng('wexblood007', '2026-10-16', 0);
    const rngB = createAccountSessionRng('celestelle40', '2026-10-16', 0);

    const aSample = [rngA(), rngA(), rngA()];
    const bSample = [rngB(), rngB(), rngB()];

    expect(aSample).not.toEqual(bSample);
  });

  it('decorrelates the same account across consecutive days', () => {
    const rngDay1 = createAccountSessionRng('wexblood007', '2026-10-16', 0);
    const rngDay2 = createAccountSessionRng('wexblood007', '2026-10-17', 0);

    const sample1 = [rngDay1(), rngDay1(), rngDay1()];
    const sample2 = [rngDay2(), rngDay2(), rngDay2()];

    expect(sample1).not.toEqual(sample2);
  });

  it('produces distinct streams when runSequence advances', () => {
    const rngSeq0 = createAccountSessionRng('wexblood007', '2026-10-16', 0);
    const rngSeq1 = createAccountSessionRng('wexblood007', '2026-10-16', 1);

    expect(rngSeq0()).not.toEqual(rngSeq1());
  });
});
