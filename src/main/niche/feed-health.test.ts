import { describe, expect, it } from 'vitest';
import { FeedHealthEstimator } from './feed-health.js';

describe('FeedHealthEstimator', () => {
  it('starts in UNKNOWN state until minSamplesToDecide is satisfied', () => {
    const estimator = new FeedHealthEstimator({ minSamplesToDecide: 6 });
    for (let i = 0; i < 4; i++) {
      estimator.recordObservation({
        tier: 'non-target',
        confidence: 0.9,
        timestamp: Date.now(),
        isSearchProbe: false,
      });
    }

    const trigger = estimator.evaluateSearchTrigger({
      isPureWarmup: true,
      isRecoveryOrCold: true,
      consecutiveNonP1Streak: 4,
    });

    expect(trigger.shouldSearch).toBe(false);
    expect(trigger.feedState).toBe('UNKNOWN');
  });

  it('triggers search when feed is STARVED (<8% P1) and streak is long enough', () => {
    const estimator = new FeedHealthEstimator({ minSamplesToDecide: 6 });
    for (let i = 0; i < 8; i++) {
      estimator.recordObservation({
        tier: 'non-target',
        confidence: 0.9,
        timestamp: Date.now(),
        isSearchProbe: false,
      });
    }

    const trigger = estimator.evaluateSearchTrigger({
      isPureWarmup: true,
      isRecoveryOrCold: true,
      consecutiveNonP1Streak: 8,
    });

    expect(trigger.shouldSearch).toBe(true);
    expect(trigger.feedState).toBe('STARVED');
  });

  it('does NOT trigger search when feed already has English CS2 content (RICH or THIN)', () => {
    const estimator = new FeedHealthEstimator({ minSamplesToDecide: 6 });
    // 3 CS2 and 5 non-target = 37.5% P1 -> RICH
    for (let i = 0; i < 3; i++) {
      estimator.recordObservation({ tier: 'english-cs2', confidence: 0.95, timestamp: Date.now(), isSearchProbe: false });
    }
    for (let i = 0; i < 5; i++) {
      estimator.recordObservation({ tier: 'non-target', confidence: 0.95, timestamp: Date.now(), isSearchProbe: false });
    }

    const trigger = estimator.evaluateSearchTrigger({
      isPureWarmup: true,
      isRecoveryOrCold: true,
      consecutiveNonP1Streak: 3,
    });

    expect(trigger.shouldSearch).toBe(false);
    expect(['RICH', 'THIN']).toContain(trigger.feedState);
  });

  it('permits up to 3 searches in pure-warmup for cold / recovery accounts (user directive)', () => {
    const estimator = new FeedHealthEstimator({ minSamplesToDecide: 6 });
    for (let i = 0; i < 8; i++) {
      estimator.recordObservation({ tier: 'non-target', confidence: 0.9, timestamp: Date.now(), isSearchProbe: false });
    }

    // 1st search
    let decision = estimator.evaluateSearchTrigger({ isPureWarmup: true, isRecoveryOrCold: true, consecutiveNonP1Streak: 8 });
    expect(decision.shouldSearch).toBe(true);
    estimator.recordSearchExecuted();

    // simulate 10 videos of cooldown
    for (let i = 0; i < 11; i++) {
      estimator.recordObservation({ tier: 'non-target', confidence: 0.9, timestamp: Date.now(), isSearchProbe: false });
    }

    // 2nd search
    decision = estimator.evaluateSearchTrigger({ isPureWarmup: true, isRecoveryOrCold: true, consecutiveNonP1Streak: 11 });
    expect(decision.shouldSearch).toBe(true);
    estimator.recordSearchExecuted();

    // simulate another 10 videos
    for (let i = 0; i < 11; i++) {
      estimator.recordObservation({ tier: 'non-target', confidence: 0.9, timestamp: Date.now(), isSearchProbe: false });
    }

    // 3rd search
    decision = estimator.evaluateSearchTrigger({ isPureWarmup: true, isRecoveryOrCold: true, consecutiveNonP1Streak: 11 });
    expect(decision.shouldSearch).toBe(true);
    estimator.recordSearchExecuted();

    // 4th search should be blocked by limit (max 3)
    decision = estimator.evaluateSearchTrigger({ isPureWarmup: true, isRecoveryOrCold: true, consecutiveNonP1Streak: 11 });
    expect(decision.shouldSearch).toBe(false);
    expect(decision.reason).toContain('лимит поисков');
  });

  it('records verdicts and seeds state from history correctly', () => {
    const estimator = new FeedHealthEstimator({ minSamplesToDecide: 4 });
    estimator.seedFromHistory(['english-cs2', 'english-cs2', 'non-target', 'english-cs2']);

    const state1 = estimator.getFeedState();
    expect(state1.state).toBe('RICH');
    expect(state1.p1Ratio).toBe(0.75);

    estimator.recordVerdict({ tier: 'non-target' });
    const state2 = estimator.getFeedState();
    expect(state2.count).toBe(5);
  });
});
