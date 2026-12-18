import type { ContentPriorityTier } from './content-keyword-filter.js';

/**
 * Streak of reels watched since the last Priority #1 (English CS2) video.
 * Priority #2 videos also advance the streak: the niche search fallback must
 * fire after 10+ reels WITHOUT a single Priority #1 video, regardless of
 * whether the other reels were English-general or non-target.
 */
export function advancePriorityStreak(currentStreak: number, tier: ContentPriorityTier): number {
  return tier === 'english-cs2' ? 0 : currentStreak + 1;
}

export function shouldTriggerNicheSearch(streak: number, threshold: number): boolean {
  return streak >= Math.max(1, threshold);
}
