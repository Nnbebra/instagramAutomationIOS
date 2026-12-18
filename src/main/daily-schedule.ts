import {
  PURE_WARMUP_TARGET_SECONDS,
  type OperationMode,
  type SessionState,
} from '../shared/types.js';
import { randomInteger } from './random.js';

export interface DailySchedule {
  warmupTargetSeconds: number;
  plannedPublishMinute: null | number;
}

export function createDailySchedule(
  mode: OperationMode,
  random: () => number = Math.random,
): DailySchedule {
  if (mode === 'pure-warmup') {
    return {
      warmupTargetSeconds: PURE_WARMUP_TARGET_SECONDS,
      plannedPublishMinute: null,
    };
  }

  const warmupTargetSeconds = randomInteger(25, 35, random) * 60;
  const plannedPublishMinute = randomInteger(15, 22, random);

  return {
    warmupTargetSeconds,
    plannedPublishMinute,
  };
}

export const PUBLISH_COOLDOWN_MS = 14 * 60 * 60 * 1000; // 14h cooldown per account (operator directive 2026-09-28)

/**
 * Warmup staleness window (operator directive 2026-09-08): a warmup counted
 * YESTERDAY (or any run > 10h ago by the PC clock) is INVALID — the account
 * must warm up again before publishing. Previously the accumulated seconds
 * survived day-to-day, so the UI showed «100% прогрев» from yesterday.
 * The clock source is the PC wall clock (localDateKey + Date.now), matching
 * the operator's requirement (no internal uptime timers).
 */
export const WARMUP_STALE_AFTER_MS = 10 * 60 * 60 * 1000;

/**
 * True when the accumulated warmup progress is stale: its last activity
 * happened more than WARMUP_STALE_AFTER_MS ago by the PC clock, or its date
 * key is not today. The caller must reset warmupSecondsAccumulated to 0.
 */
export function isWarmupStale(
  state: {
    date?: string;
    lastActionTimestamp?: string;
    lastWarmupFinishedAt?: string | null;
    lastVisitFinishedAt?: string | null;
    warmupSecondsAccumulated?: number;
  },
  now: number = Date.now(),
): boolean {
  const accumulated = state.warmupSecondsAccumulated ?? 0;
  if (accumulated <= 0) return false; // nothing to invalidate
  // A different date key (yesterday or older) is always stale.
  if (state.date && state.date !== localDateKey(new Date(now))) return true;
  const candidates = [
    state.lastVisitFinishedAt,
    state.lastWarmupFinishedAt,
    state.lastActionTimestamp,
  ]
    .map(ts => (ts ? Date.parse(ts) : NaN))
    .filter(ms => Number.isFinite(ms));

  if (candidates.length === 0) return true;
  const latestActivityMs = Math.max(...candidates);
  return (now - latestActivityMs) > WARMUP_STALE_AFTER_MS;
}

export function isPublishOnCooldown(
  state: SessionState,
  now: number = Date.now(),
): boolean {
  if (!state.lastPublishedAt) return false;
  const lastPublishedMs = Date.parse(state.lastPublishedAt);
  if (Number.isNaN(lastPublishedMs)) return false;
  return (now - lastPublishedMs) < PUBLISH_COOLDOWN_MS;
}

/**
 * Cooldown check for the current operation mode. The retired
 * 'test-publish-mechanics' bypass (repeated back-to-back publishes) no longer
 * exists: every publishing mode strictly honors the cooldown — EXCEPT the
 * operator's acceptance test, where each account must publish exactly once
 * in quick succession (different accounts, one video each, PC clock gap
 * between them is minutes; per-account cooldown still applies across days).
 */
export function isPublishOnCooldownForMode(
  state: SessionState,
  mode: OperationMode,
  now: number = Date.now(),
): boolean {
  if (mode === 'pure-warmup') return false;
  return isPublishOnCooldown(state, now);
}

export function getPublishCooldownRemainingMs(
  state: SessionState,
  now: number = Date.now(),
): number {
  if (!state.lastPublishedAt) return 0;
  const lastPublishedMs = Date.parse(state.lastPublishedAt);
  if (Number.isNaN(lastPublishedMs)) return 0;
  const elapsed = now - lastPublishedMs;
  return Math.max(0, PUBLISH_COOLDOWN_MS - elapsed);
}

export function isPublicationDue(
  state: SessionState,
  mode: OperationMode,
  now: number = Date.now(),
): boolean {
  if (mode === 'pure-warmup' || state.publishDoneToday) {
    return false;
  }

  // 12-hour safety cooldown strictly enforced (bypassed in test mode)
  if (isPublishOnCooldownForMode(state, mode, now)) {
    return false;
  }

  // If 100% of warmup target was achieved, publication is strictly due
  if (state.warmupTargetSeconds > 0 && state.warmupSecondsAccumulated >= state.warmupTargetSeconds) {
    return true;
  }

  // Mid-session planned publication trigger
  const plannedMinute = state.plannedPublishMinute ?? Math.max(1, Math.round(state.warmupTargetSeconds / 120));
  const triggerSeconds = plannedMinute * 60;
  return state.warmupSecondsAccumulated >= triggerSeconds;
}

export function localDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
