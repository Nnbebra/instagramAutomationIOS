import { describe, expect, it } from 'vitest';
import { advancePriorityStreak, shouldTriggerNicheSearch } from './priority-streak.js';

describe('priority streak (niche search trigger)', () => {
  it('resets the streak only on Priority #1 content', () => {
    expect(advancePriorityStreak(7, 'english-cs2')).toBe(0);
  });

  it('advances the streak on both Priority #2 and non-target reels', () => {
    expect(advancePriorityStreak(0, 'english-general')).toBe(1);
    expect(advancePriorityStreak(4, 'non-target')).toBe(5);
  });

  it('triggers the niche search after the configured streak without Priority #1', () => {
    expect(shouldTriggerNicheSearch(10, 10)).toBe(true);
    expect(shouldTriggerNicheSearch(12, 10)).toBe(true);
    expect(shouldTriggerNicheSearch(9, 10)).toBe(false);
  });

  it('does not trigger when a Priority #1 reel reset the streak', () => {
    let streak = 0;
    for (const tier of ['non-target', 'non-target', 'english-general'] as const) {
      streak = advancePriorityStreak(streak, tier);
    }
    // P2 does not rescue the streak: 3 reels without P1
    expect(streak).toBe(3);
    expect(shouldTriggerNicheSearch(streak, 10)).toBe(false);

    streak = advancePriorityStreak(streak, 'english-cs2');
    expect(streak).toBe(0);
    streak = advancePriorityStreak(streak, 'non-target');
    expect(shouldTriggerNicheSearch(streak, 10)).toBe(false);
  });

  it('treats a threshold below 1 as an immediate trigger guard', () => {
    expect(shouldTriggerNicheSearch(1, 0)).toBe(true);
  });
});
