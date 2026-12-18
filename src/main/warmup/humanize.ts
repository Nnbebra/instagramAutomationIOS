import type { ContentPriorityTier } from '../content-keyword-filter.js';

export interface HumanSwipeVector {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  durationMs: number;
  amplitudeRatio: number;
  isWeakSwipe: boolean;
  multiPoints: Array<{ x: number; y: number; durationMs: number }>;
}

export interface DwellResult {
  viewDurationSec: number;
  isRewatch: boolean;
  loopMultiplier?: number;
}

/**
 * Standard Box-Muller transform for Gaussian random variable ~ N(0, 1)
 */
export function gaussianRandom(random: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Lognormal distribution sample with target median and sigma.
 * If median = M, then ln(X) ~ N(ln(M), sigma^2)
 */
export function lognormalSample(
  median: number,
  sigma: number,
  random: () => number,
  minClamped = 1,
  maxClamped = 60,
): number {
  const mu = Math.log(Math.max(0.1, median));
  const z = gaussianRandom(random);
  const val = Math.exp(mu + sigma * z);
  return Math.min(maxClamped, Math.max(minClamped, Math.round(val)));
}

/**
 * Calculates human viewing duration based on content tier, persona attention,
 * daily mood, and adaptive multipliers.
 */
export function humanDwell(
  tier: ContentPriorityTier,
  personaAttention = 1.0,
  moodPatience = 1.0,
  dwellMultiplier = 1.0,
  random: () => number = Math.random,
  subType?: string,
): DwellResult {
  const baseAttention = Math.max(0.4, personaAttention * moodPatience * dwellMultiplier);

  if (tier === 'non-target') {
    const roll = random();
    let rawSec = 1;
    if (roll < 0.55) {
      // 55% instant skip (0.8 - 2.5s)
      rawSec = 1 + Math.round(random() * 1.5);
    } else if (roll < 0.85) {
      // 30% standard skip (3 - 6s)
      rawSec = 3 + Math.round(random() * 3);
    } else {
      // 15% briefly inspected / distracted (7 - 12s)
      rawSec = 7 + Math.round(random() * 5);
    }
    const finalSec = Math.max(1, Math.min(15, Math.round(rawSec * Math.min(1.2, baseAttention))));
    return { viewDurationSec: finalSec, isRewatch: false };
  }

  if (tier === 'english-general') {
    const median = 9.0 * baseAttention;
    const sec = lognormalSample(median, 0.45, random, 3, 30);
    return { viewDurationSec: sec, isRewatch: false };
  }

  // Tier 1: english-cs2
  let targetMedian = 18.0;
  if (subType === 'tutorial-settings' || subType === 'pro-scene') {
    targetMedian = 22.0;
  } else if (subType === 'meme-community') {
    targetMedian = 14.0;
  }

  const median = targetMedian * baseAttention;
  let sec = lognormalSample(median, 0.40, random, 6, 50);

  // 25% chance of re-watch (Meta loop retention signal)
  let isRewatch = false;
  let loopMultiplier = 1.0;
  if (random() < 0.25) {
    isRewatch = true;
    loopMultiplier = 1.4 + random() * 0.7; // 1.4x - 2.1x
    sec = Math.min(65, Math.round(sec * loopMultiplier));
  }

  return { viewDurationSec: sec, isRewatch, loopMultiplier: isRewatch ? loopMultiplier : undefined };
}

/**
 * Calculates human-like tap coordinate with Gaussian displacement
 */
export function humanTapCoordinates(
  targetX: number,
  targetY: number,
  sloppinessPx = 4,
  random: () => number = Math.random,
): { x: number; y: number } {
  const dx = Math.round(gaussianRandom(random) * sloppinessPx);
  const dy = Math.round(gaussianRandom(random) * sloppinessPx);
  return { x: targetX + dx, y: targetY + dy };
}

/**
 * Generates natural multi-point curved swipe gestures with variable velocity
 */
export function generateHumanSwipeVector(
  width: number,
  height: number,
  random: () => number = Math.random,
  style: 'quick' | 'lazy' | 'mixed' = 'mixed',
  direction: 'up' | 'down' = 'up',
): HumanSwipeVector {
  let speedMultiplier = 1.0;
  if (style === 'quick') speedMultiplier = 0.75;
  if (style === 'lazy') speedMultiplier = 1.35;
  if (style === 'mixed') speedMultiplier = 0.85 + random() * 0.4;

  // Never generate weak 35% forward swipes on Reels/Search: on tall screens (iPhone 11 Pro Max 896pt)
  // weak drags rubber-band snap back to the current video instead of advancing.
  const isWeakSwipe = direction === 'down' && random() < 0.04;
  const isTallFaceIdScreen = height >= 812;
  const amplitudeScale = isWeakSwipe ? 0.35 : (0.54 + random() * 0.20);

  const centerY = height * (isTallFaceIdScreen ? 0.465 : 0.48);
  const startX = Math.round(width * (0.46 + (random() - 0.5) * 0.12));
  const endX = Math.round(startX + (random() - 0.5) * (width * 0.08));

  let fromY: number;
  let toY: number;

  if (direction === 'up') {
    const maxFromY = height * (isTallFaceIdScreen ? 0.75 : 0.78);
    const minToY = height * (isTallFaceIdScreen ? 0.17 : 0.16);
    fromY = Math.round(Math.min(maxFromY, centerY + (height * amplitudeScale * 0.5)));
    toY = Math.round(Math.max(minToY, centerY - (height * amplitudeScale * 0.5)));
  } else {
    fromY = Math.round(Math.max(height * 0.24, centerY - (height * amplitudeScale * 0.5)));
    toY = Math.round(Math.min(height * 0.78, centerY + (height * amplitudeScale * 0.5)));
  }

  const baseDuration = (220 + random() * 140) * speedMultiplier;
  const durationMs = Math.round(isWeakSwipe ? baseDuration * 1.2 : baseDuration);

  // Generate 4-stage bezier-like ease curve
  const steps = 4;
  const multiPoints: Array<{ x: number; y: number; durationMs: number }> = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // Cubic ease-out: 1 - (1 - t)^3
    const ease = 1 - Math.pow(1 - t, 3);
    const px = Math.round(startX + (endX - startX) * ease);
    const py = Math.round(fromY + (toY - fromY) * ease);
    const stepDuration = Math.round(durationMs / steps);
    multiPoints.push({ x: px, y: py, durationMs: stepDuration });
  }

  return {
    fromX: startX,
    fromY,
    toX: endX,
    toY,
    durationMs,
    amplitudeRatio: amplitudeScale,
    isWeakSwipe,
    multiPoints,
  };
}

/**
 * Returns human reading pause milliseconds
 */
export function humanPauseMs(
  kind: 'caption_read' | 'comment_read' | 'profile_glance' | 'short_glance',
  random: () => number = Math.random,
): number {
  switch (kind) {
    case 'caption_read':
      return 1500 + Math.round(random() * 2500); // 1.5 - 4.0s
    case 'comment_read':
      return 2000 + Math.round(random() * 3000); // 2.0 - 5.0s
    case 'profile_glance':
      return 2500 + Math.round(random() * 3500); // 2.5 - 6.0s
    case 'short_glance':
    default:
      return 800 + Math.round(random() * 1200);  // 0.8 - 2.0s
  }
}
