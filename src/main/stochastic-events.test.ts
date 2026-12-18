import { describe, expect, it } from 'vitest';
import { defaultEnduranceRuntimeConfig } from './endurance-config.js';
import { createEnduranceEventPlan } from './stochastic-events.js';

describe('stochastic endurance events', () => {
  it('selects events and the minimum duration at the lower boundary', () => {
    expect(createEnduranceEventPlan(defaultEnduranceRuntimeConfig, () => 0)).toEqual({
      runSearchProbe: true,
      validateLikeControl: true,
      validateRepostControl: true,
      exerciseCommentsModal: true,
      viewDurationSec: 4,
      searchQuery: 'CS2 clips',
    });
  });

  it('keeps duration bounded and skips probability events at the upper boundary', () => {
    const plan = createEnduranceEventPlan(defaultEnduranceRuntimeConfig, () => 0.999);
    expect(plan.viewDurationSec).toBe(40);
    expect(plan.searchQuery).toBe('counter strike');
    expect(plan).toMatchObject({
      runSearchProbe: false,
      validateLikeControl: false,
      validateRepostControl: false,
      exerciseCommentsModal: false,
    });
  });
});
