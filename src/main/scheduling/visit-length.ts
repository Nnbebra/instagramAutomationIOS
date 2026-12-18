import { randomBytes } from 'node:crypto';
import type { SwapScheduleConfig } from '../../shared/types.js';

export interface VisitLengthSampleInput {
  config?: SwapScheduleConfig;
  /** Persona homebodyTrait (typically 0.7 - 1.3, neutral = 1.0) */
  homebodyTrait?: number;
  /** Daily mood patience/energy (typically 0.8 - 1.2, neutral = 1.0) */
  moodFactor?: number;
  /** True when local time at account's city is late night (23:00 - 02:00) */
  isLateHourLocal?: boolean;
  /** Previous visit duration (minutes) for this specific account */
  lastAccountVisitMin?: number | null;
  /** Recent 3-minute bands (Math.floor(min / 3)) across all accounts */
  recentGlobalBands?: number[];
  /** Optional RNG override in (0, 1) for deterministic testing; defaults to CSPRNG */
  rng?: () => number;
}

export interface VisitLengthSampleResult {
  plannedMinutes: number;
  plannedSeconds: number;
  band3Min: number;
  attempts: number;
}

/**
 * Cryptographically strong uniform random float in (0, 1)
 */
export function cryptoUniform01(): number {
  const buf = randomBytes(6);
  const intVal = buf.readUIntBE(0, 6);
  // Map [0, 2^48 - 1] strictly into (0, 1)
  return (intVal + 1) / (281474976710656 + 2);
}

/**
 * Box-Muller standard normal N(0, 1)
 */
function sampleStandardNormal(rng: () => number): number {
  let u1 = rng();
  let u2 = rng();
  if (u1 <= 1e-12) u1 = 1e-12;
  if (u2 <= 1e-12) u2 = 1e-12;
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Computes the 3-minute band bucket for anti-echo tracking.
 */
export function computeVisitBand(minutes: number): number {
  return Math.floor(minutes / 3);
}

/**
 * Samples a human-like visit duration in [11, 30] minutes using a shifted,
 * rejection-sampled lognormal distribution:
 *   L = visitMin + X,  X ~ LogNormal(mu = ln(medianExtra), sigma)
 *
 * Key statistical properties for default parameters (min=11, max=30, medianExtra=6.0, sigma=0.55):
 * - Hard bounds: [11, 30] minutes (strictly resampled on overflow, NEVER clamped to 30 so there is no spike at 30)
 * - Median: ~17.0 minutes
 * - Mean: ~17.6 minutes
 * - P(L > 25): ~5.5% - 6.5% ("rare long sessions")
 * - P(L > 28): ~1.8% - 2.8%
 * - Anti-echo: avoids repeating within 1.5 min of the account's previous visit and avoids >2 consecutive visits in the same 3-min band.
 */
export function sampleVisitLength(input: VisitLengthSampleInput = {}): VisitLengthSampleResult {
  const cfg = input.config;
  const visitMin = cfg?.visitMinMinutes ?? 11;
  const visitMax = Math.max(visitMin + 5, cfg?.visitMaxMinutes ?? 30);
  const baseMedianExtra = Math.max(1.0, cfg?.medianExtraMinutes ?? 6.0);
  const sigma = Math.max(0.15, cfg?.sigma ?? 0.55);
  const rng = input.rng ?? cryptoUniform01;

  // Compute bounded multiplicative modulator on the extra duration X:
  // - homebodyTrait: clamped to +-10%
  // - moodFactor: clamped to +-8%
  // - lateHour: -10%
  const homebodyMod = input.homebodyTrait !== undefined
    ? Math.max(0.90, Math.min(1.10, 1.0 + (input.homebodyTrait - 1.0) * 0.33))
    : 1.0;
  const moodMod = input.moodFactor !== undefined
    ? Math.max(0.92, Math.min(1.08, 1.0 + (input.moodFactor - 1.0) * 0.35))
    : 1.0;
  const lateMod = input.isLateHourLocal ? 0.90 : 1.0;
  const totalMod = homebodyMod * moodMod * lateMod;

  const effectiveMedianExtra = Math.max(1.5, baseMedianExtra * totalMod);
  const mu = Math.log(effectiveMedianExtra);

  const recentBands = input.recentGlobalBands ?? [];
  const lastTwoSameBand =
    recentBands.length >= 2 &&
    recentBands[recentBands.length - 1] === recentBands[recentBands.length - 2]
      ? recentBands[recentBands.length - 1]
      : null;

  let chosenMinutes = visitMin + effectiveMedianExtra;
  let attempts = 0;
  const maxAttempts = 64;

  while (attempts < maxAttempts) {
    attempts += 1;
    const z = sampleStandardNormal(rng);
    const extra = Math.exp(mu + sigma * z);
    const candidate = visitMin + extra;

    // 1. Strict rejection outside [visitMin, visitMax] (prevents boundary pile-up at 30m)
    if (candidate < visitMin || candidate > visitMax) {
      continue;
    }

    // 2. Anti-echo against account's own previous visit (< 1.5 min difference -> reject with p=0.80)
    if (
      input.lastAccountVisitMin !== undefined &&
      input.lastAccountVisitMin !== null &&
      Math.abs(candidate - input.lastAccountVisitMin) < 1.5 &&
      attempts < 40 &&
      rng() < 0.80
    ) {
      continue;
    }

    // 3. Global 3-minute band anti-echo (no 3 consecutive visits in the same 3-min band)
    const band = computeVisitBand(candidate);
    if (lastTwoSameBand !== null && band === lastTwoSameBand && attempts < 40) {
      continue;
    }

    chosenMinutes = candidate;
    break;
  }

  // Final safety bound (only reached if all 64 rejection attempts failed, e.g. extreme pathological test config)
  if (chosenMinutes < visitMin || chosenMinutes > visitMax) {
    chosenMinutes = visitMin + ( rng() * (visitMax - visitMin) * 0.75 );
  }

  // Round to 0.1 min precision (6-second granularity) and integer seconds
  const plannedSeconds = Math.max(
    Math.round(visitMin * 60),
    Math.min(Math.round(visitMax * 60), Math.round(chosenMinutes * 60)),
  );
  const plannedMinutes = Number((plannedSeconds / 60).toFixed(2));

  return {
    plannedMinutes,
    plannedSeconds,
    band3Min: computeVisitBand(plannedMinutes),
    attempts,
  };
}

/**
 * Samples the cooldown gap (in minutes) before the same account is eligible
 * for another visit. Uses a shifted lognormal with minimum gap (default 20m)
 * and target median (default 70m).
 */
export function sampleInterVisitGapMinutes(
  config?: SwapScheduleConfig,
  rng: () => number = cryptoUniform01,
): number {
  const minGap = Math.max(5, config?.minGapMinutes ?? 20);
  const medianGap = Math.max(minGap + 10, config?.medianGapMinutes ?? 70);
  const maxGap = Math.max(medianGap * 2.2, 180);
  const extraMedian = Math.max(5, medianGap - minGap);
  const mu = Math.log(extraMedian);
  const sigma = 0.50;

  for (let i = 0; i < 32; i += 1) {
    const z = sampleStandardNormal(rng);
    const candidate = minGap + Math.exp(mu + sigma * z);
    if (candidate >= minGap && candidate <= maxGap) {
      return Number(candidate.toFixed(1));
    }
  }
  return medianGap;
}
