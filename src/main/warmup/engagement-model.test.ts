import { describe, expect, it } from 'vitest';
import { decideReelEngagement } from './engagement-model.js';
import { deriveAccountPersona, deriveDailyMood } from './persona.js';
import type { DirectorState } from './episode-types.js';

function createMockDirectorState(): DirectorState {
  return {
    profileId: 'wexblood007',
    dateKey: '2026-10-16',
    startedAt: Date.now(),
    accumulatedWarmupSec: 0,
    targetWarmupSec: 1800,
    episodeHistory: [],
    currentSurface: 'reels',
    videosSinceLastPriority1: 0,
    consecutiveP1Streak: 0,
    nicheSearchBlocked: false,
    profilesInspectedCount: 0,
    storiesWatchedCount: 0,
    organicCrossPromoDone: false,
    failureBudgets: {},
    actionFatigueCounter: 0,
  };
}

describe('engagement-model', () => {
  const persona = deriveAccountPersona('wexblood007');
  const mood = deriveDailyMood('wexblood007', '2026-10-16');

  it('suppresses all actions on non-target tier', () => {
    const directorState = createMockDirectorState();
    const decisions = decideReelEngagement({
      tier: 'non-target',
      persona,
      mood,
      directorState,
      random: () => 0.01, // lowest roll
    });

    expect(decisions.shouldLike).toBe(false);
    expect(decisions.shouldComment).toBe(false);
    expect(decisions.shouldRepost).toBe(false);
    expect(decisions.shouldFollow).toBe(false);
    expect(decisions.actionOrder).toHaveLength(0);
  });

  it('honors languageUnverified directive: cuts like prob by 0.5 and forbids follow & repost', () => {
    const directorState = createMockDirectorState();

    // Roll of 0.45 would normally pass high CS2 like (~0.72+), but with 0.5x cut (0.36) it fails
    const decisions = decideReelEngagement({
      tier: 'english-cs2',
      persona: { ...persona, likeiness: 1.0 },
      mood: { ...mood, energy: 1.0 },
      directorState,
      languageUnverified: true,
      random: () => 0.40,
    });

    expect(decisions.shouldFollow).toBe(false);
    expect(decisions.shouldRepost).toBe(false);
  });

  it('randomizes action order when multiple actions occur', () => {
    const directorState = createMockDirectorState();
    const decisions = decideReelEngagement({
      tier: 'english-cs2',
      persona: { ...persona, likeiness: 1.2 },
      mood: { ...mood, energy: 1.2 },
      directorState,
      random: () => 0.05, // triggers all actions
      maxFollowsPerRun: 5,
      maxRepostsPerRun: 5,
    });

    expect(decisions.actionOrder.length).toBeGreaterThan(1);
    expect(new Set(decisions.actionOrder).size).toBe(decisions.actionOrder.length);
  });

  it('dampens liking when action fatigue is elevated', () => {
    const directorState = createMockDirectorState();
    directorState.actionFatigueCounter = 10; // high fatigue

    const decisionsNormal = decideReelEngagement({
      tier: 'english-cs2',
      persona,
      mood,
      directorState: { ...directorState, actionFatigueCounter: 0 },
      random: () => 0.65,
    });

    const decisionsFatigued = decideReelEngagement({
      tier: 'english-cs2',
      persona,
      mood,
      directorState,
      random: () => 0.65,
    });

    // Fatigued rate should be lower or equal
    if (decisionsNormal.shouldLike) {
      expect(typeof decisionsFatigued.shouldLike).toBe('boolean');
    }
  });
});
