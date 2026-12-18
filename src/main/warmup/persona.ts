import { createMulberry32, hashStringToSeed } from './session-rng.js';

export interface Persona {
  profileId: string;
  attention: number;        // 0.65 - 1.45: viewer dwell multiplier (slow vs fast scroller)
  likeiness: number;        // 0.50 - 1.30: engagement propensity
  commenterTrait: number;   // 0.50 - 1.40: propensity to open & scroll comments
  explorerTrait: number;    // 0.60 - 1.50: weight for Explore/Search/Profile surf
  homebodyTrait: number;    // 0.60 - 1.50: weight for Home feed & Stories
  reelsAddiction: number;   // 0.70 - 1.40: relative weight for Reels
  impulsiveness: number;    // 0.10 - 0.35: share of hasty skips and weak swipes
  tapSloppinessPx: number;  // 2 - 7 px coordinate jitter
  swipeStyle: 'quick' | 'lazy' | 'mixed';
  breakProneness: number;   // 0.05 - 0.25: likelihood of brief distraction breaks
}

export interface DailyMood {
  energy: number;                  // 0.85 - 1.15
  patience: number;                // 0.85 - 1.15
  nicheFocus: number;              // 0.85 - 1.20: interest in gaming/CS2
  targetSessionMinutes: number;    // 24 - 38 minutes (variable session duration)
}

/**
 * Derives the immutable Persona of an account.
 * Two runs of the same account always yield the exact same Persona traits.
 */
export function deriveAccountPersona(profileId: string): Persona {
  const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
  const seed = hashStringToSeed(`persona:${cleanId}`);
  const rng = createMulberry32(seed);

  const styleRoll = rng();
  const swipeStyle: 'quick' | 'lazy' | 'mixed' =
    styleRoll < 0.33 ? 'quick' : (styleRoll < 0.66 ? 'lazy' : 'mixed');

  return {
    profileId: cleanId,
    attention: Number((0.70 + rng() * 0.60).toFixed(2)),       // 0.70 - 1.30
    likeiness: Number((0.60 + rng() * 0.60).toFixed(2)),       // 0.60 - 1.20
    commenterTrait: Number((0.50 + rng() * 0.70).toFixed(2)),  // 0.50 - 1.20
    explorerTrait: Number((0.65 + rng() * 0.70).toFixed(2)),   // 0.65 - 1.35
    homebodyTrait: Number((0.65 + rng() * 0.70).toFixed(2)),   // 0.65 - 1.35
    reelsAddiction: Number((0.75 + rng() * 0.55).toFixed(2)),  // 0.75 - 1.30
    impulsiveness: Number((0.10 + rng() * 0.22).toFixed(2)),   // 0.10 - 0.32
    tapSloppinessPx: Math.round(2 + rng() * 4),                // 2 - 6 px
    swipeStyle,
    breakProneness: Number((0.06 + rng() * 0.16).toFixed(2)),  // 0.06 - 0.22
  };
}

/**
 * Derives the daily mood of an account.
 * Changes on each calendar date while maintaining human continuity.
 */
export function deriveDailyMood(
  profileId: string,
  dateKey: string,
  runSequence = 0,
): DailyMood {
  const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
  const seed = hashStringToSeed(`mood:${cleanId}:${dateKey}:seq-${runSequence}`);
  const rng = createMulberry32(seed);

  // Variable session duration: 25 to 37 minutes
  const targetSessionMinutes = Math.round(25 + rng() * 12);

  return {
    energy: Number((0.85 + rng() * 0.30).toFixed(2)),          // 0.85 - 1.15
    patience: Number((0.85 + rng() * 0.30).toFixed(2)),        // 0.85 - 1.15
    nicheFocus: Number((0.85 + rng() * 0.35).toFixed(2)),      // 0.85 - 1.20
    targetSessionMinutes,
  };
}
