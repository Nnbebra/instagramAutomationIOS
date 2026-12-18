import { describe, expect, it } from 'vitest';
import { deriveAccountPersona, deriveDailyMood } from './persona.js';

describe('persona', () => {
  it('derives stable immutable persona for the same profile across calls', () => {
    const p1 = deriveAccountPersona('wexblood007');
    const p2 = deriveAccountPersona('wexblood007');

    expect(p1).toEqual(p2);
    expect(p1.attention).toBeGreaterThanOrEqual(0.65);
    expect(p1.attention).toBeLessThanOrEqual(1.45);
    expect(['quick', 'lazy', 'mixed']).toContain(p1.swipeStyle);
  });

  it('differentiates personas between distinct accounts', () => {
    const pA = deriveAccountPersona('wexblood007');
    const pB = deriveAccountPersona('celestelle40');

    expect(pA.attention).not.toEqual(pB.attention);
  });

  it('derives variable daily mood across different calendar dates', () => {
    const moodToday = deriveDailyMood('wexblood007', '2026-10-16');
    const moodTomorrow = deriveDailyMood('wexblood007', '2026-10-17');

    expect(moodToday.targetSessionMinutes).toBeGreaterThanOrEqual(24);
    expect(moodToday.targetSessionMinutes).toBeLessThanOrEqual(38);
    expect(moodToday).not.toEqual(moodTomorrow);
  });

  it('derives consistent mood for the same date and account', () => {
    const m1 = deriveDailyMood('wexblood007', '2026-10-16', 0);
    const m2 = deriveDailyMood('wexblood007', '2026-10-16', 0);

    expect(m1).toEqual(m2);
  });
});
