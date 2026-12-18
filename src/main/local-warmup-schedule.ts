import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AccountKpdTier, OperationMode, SessionState } from '../shared/types.js';
import {
  computeEffectivePreviousLoadScore,
  LOCAL_WARMUP_MAX_SECONDS,
  LOCAL_WARMUP_MIN_SECONDS,
} from './account-memory.js';
import { calculateAccountKpd } from './adaptive-warmup.js';
import { isPublishOnCooldownForMode } from './daily-schedule.js';
import { randomInteger } from './random.js';

const execute = promisify(execFile);

export interface LocalWarmupScheduleOptions {
  random?: () => number;
  nowMs?: number;
  forceFreshPlan?: boolean;
}

function clampWarmupSeconds(seconds: number): number {
  return Math.max(LOCAL_WARMUP_MIN_SECONDS, Math.min(LOCAL_WARMUP_MAX_SECONDS, Math.round(seconds)));
}

/**
 * Samples an adaptive randomized warmup duration within 15..30 minutes (900..1800s)
 * driven by the account's persisted memory (previous warmup duration, likes/follows/reposts,
 * publication load, and rest interval).
 */
export function sampleAdaptiveWarmupSeconds(
  tier: 'healthy' | 'moderate' | 'degraded' | 'insufficient-data',
  previous: SessionState | null,
  random: () => number = Math.random,
  nowMs: number = Date.now(),
): { targetSeconds: number; publishThresholdRatio: number; loadScore: number | undefined; reason: string } {
  const loadScore = computeEffectivePreviousLoadScore(previous?.accountMemory, nowMs);

  let minSec: number;
  let maxSec: number;
  let reason: string;

  if (loadScore !== null && loadScore >= 0.62) {
    // Heavy/long previous session -> shorter recovery window (15:00 - 20:30)
    minSec = 15 * 60;
    maxSec = 20 * 60 + 30;
    reason = `короткое окно после нагруженного прошлого прогрева (нагрузка ${Math.round(loadScore * 100)}%)`;
  } else if (loadScore !== null && loadScore <= 0.38) {
    // Light/short previous session -> deeper window (23:00 - 30:00)
    minSec = 23 * 60;
    maxSec = 30 * 60;
    reason = `глубокое окно после лёгкого прошлого прогрева (нагрузка ${Math.round(loadScore * 100)}%)`;
  } else if (tier === 'degraded') {
    minSec = 21 * 60;
    maxSec = 29 * 60;
    reason = 'усиленное окно для восстановления КПД';
  } else {
    minSec = 18 * 60;
    maxSec = 26 * 60;
    reason = loadScore === null
      ? 'первичный сбалансированный прогрев'
      : `сбалансированное окно (прошлая нагрузка ${Math.round(loadScore * 100)}%)`;
  }

  let targetSeconds = randomInteger(minSec, maxSec, random);

  // Anti-repeat guard: keep consecutive sessions at least 2.5 minutes apart when possible
  const lastActual = previous?.accountMemory?.lastSession?.actualWarmupSeconds;
  if (typeof lastActual === 'number' && Number.isFinite(lastActual) && lastActual > 0) {
    if (Math.abs(targetSeconds - lastActual) < 150) {
      const shiftedUp = lastActual + 150 + randomInteger(15, 90, random);
      const shiftedDown = lastActual - 150 - randomInteger(15, 90, random);
      if (shiftedUp <= maxSec) {
        targetSeconds = shiftedUp;
      } else if (shiftedDown >= minSec) {
        targetSeconds = shiftedDown;
      } else {
        targetSeconds = Math.abs(maxSec - lastActual) >= Math.abs(lastActual - minSec) ? maxSec : minSec;
      }
    }
  }

  // Avoid exact round minutes (e.g. 1200s) for natural human timing
  if (targetSeconds % 60 === 0) {
    const jitter = randomInteger(7, 43, random);
    targetSeconds = targetSeconds + jitter <= maxSec ? targetSeconds + jitter : targetSeconds - jitter;
  }

  targetSeconds = clampWarmupSeconds(targetSeconds);
  const publishThresholdRatio = Number((0.55 + Math.max(0, Math.min(0.9999, random())) * 0.09).toFixed(3));

  return {
    targetSeconds,
    publishThresholdRatio,
    loadScore: loadScore ?? undefined,
    reason,
  };
}

export function localWarmupSchedule(
  mode: OperationMode,
  day: string,
  previous: SessionState | null,
  options: LocalWarmupScheduleOptions = {},
) {
  const saved = previous?.localWarmupPlan;
  const evidence = calculateAccountKpd(previous, { operationMode: mode });
  const tier: AccountKpdTier | 'insufficient-data' = evidence.totalScannedCount < 8 ? 'insufficient-data'
    : evidence.recoveryModeActive ? 'degraded' : evidence.tier;

  const canReuseSaved = !options.forceFreshPlan
    && previous?.date === day
    && saved?.mode === mode
    && saved.targetSeconds >= LOCAL_WARMUP_MIN_SECONDS
    && saved.targetSeconds <= LOCAL_WARMUP_MAX_SECONDS;

  const plan = canReuseSaved
    ? saved
    : (() => {
        const sampled = sampleAdaptiveWarmupSeconds(tier, previous, options.random, options.nowMs);
        return {
          mode,
          tier,
          targetSeconds: sampled.targetSeconds,
          publishThresholdRatio: sampled.publishThresholdRatio,
          loadScore: sampled.loadScore,
          reason: sampled.reason,
          generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
        };
      })();

  const thresholdSeconds = localPublishThresholdSeconds(plan.targetSeconds, plan.publishThresholdRatio);
  return {
    localWarmupPlan: plan,
    warmupTargetSeconds: plan.targetSeconds,
    plannedPublishMinute: mode === 'warmup-publish' ? Number((thresholdSeconds / 60).toFixed(1)) : null,
  };
}

export function localPublishThresholdSeconds(targetSeconds: number, ratio = 0.6): number {
  const safeRatio = Number.isFinite(ratio) && ratio >= 0.45 && ratio <= 0.75 ? ratio : 0.6;
  const raw = Math.ceil(targetSeconds * safeRatio);
  // Ensure at least 8 minutes of warmup before publishing on 15-30 min windows
  return targetSeconds >= LOCAL_WARMUP_MIN_SECONDS ? Math.max(8 * 60, raw) : raw;
}

export function isLocalPublicationDue(state: SessionState, mode: OperationMode, now = Date.now()): boolean {
  const ratio = state.localWarmupPlan?.publishThresholdRatio ?? 0.6;
  return mode === 'warmup-publish' && !state.publishDoneToday && state.warmupTargetSeconds > 0
    && (state.localPublishFailuresToday ?? 0) < 2
    && !isPublishOnCooldownForMode(state, mode, now)
    && state.warmupSecondsAccumulated >= localPublishThresholdSeconds(state.warmupTargetSeconds, ratio);
}

export function localWarmupSliceSeconds(state: SessionState, visitTargetSeconds: number, canPublish: boolean): number {
  const threshold = localPublishThresholdSeconds(
    state.warmupTargetSeconds,
    state.localWarmupPlan?.publishThresholdRatio ?? 0.6,
  );
  const phaseTarget = canPublish && !state.publishDoneToday && state.warmupSecondsAccumulated < threshold
    ? Math.min(visitTargetSeconds, threshold)
    : visitTargetSeconds;
  // A bare 1–2s slice can expire before WDA even shows the first Reel.
  return Math.max(8, Math.min(120, phaseTarget - state.warmupSecondsAccumulated));
}

export function localWarmupStreak(history: readonly string[] = []) {
  const last = history.at(-1);
  if (!last) return { videosSinceLastPriority1: 0, consecutiveP1Streak: 0 };
  const lastPriority1 = history.lastIndexOf('english-cs2');
  const videosSinceLastPriority1 = history.length - lastPriority1 - 1;
  let consecutiveP1Streak = 0;
  if (videosSinceLastPriority1 === 0) {
    for (let i = lastPriority1; i >= 0 && history[i] === 'english-cs2'; i -= 1) consecutiveP1Streak += 1;
  }
  return { videosSinceLastPriority1, consecutiveP1Streak };
}

export function createLocalWarmupBreak(startedAt: string, random: () => number, plan?: SessionState['localWarmupPlan']) {
  const [min, max] = plan?.tier === 'healthy' ? [5, 10] : plan?.tier === 'degraded' ? [12, 20] : [5, 20];
  const minutes = randomInteger(min, max, random);
  return { startedAt, endsAt: new Date(Date.parse(startedAt) + minutes * 60_000).toISOString() };
}

export function activeLocalWarmupBreak(states: readonly SessionState[], now = Date.now()) {
  let latest: { profileId: string; startedAt: string; endsAt: string } | undefined;
  for (const { profileId, localWarmupBreak } of states) {
    if (!localWarmupBreak) continue;
    const start = Date.parse(localWarmupBreak.startedAt);
    const end = Date.parse(localWarmupBreak.endsAt);
    if (!Number.isFinite(start) || end <= now || !(end > start) || end - start > 20 * 60_000) continue;
    if (!latest || end > Date.parse(latest.endsAt)) latest = { profileId, ...localWarmupBreak };
  }
  return latest;
}

export function assertLocalWarmupUsbConfigured(udid: string): string {
  const python = process.env.PYTHON_PATH;
  if (!python || !udid) throw new Error('Для возобновления прогрева требуется настроенный USB iPhone.');
  return python;
}

export async function isLocalWarmupPhoneConnected(udid: string, signal: AbortSignal): Promise<boolean> {
  const python = assertLocalWarmupUsbConfigured(udid);
  try {
    const { stdout } = await execute(python, ['-m', 'pymobiledevice3', 'usbmux', 'list'], {
      windowsHide: true, signal, timeout: 8_000,
    });
    const entries = JSON.parse(stdout) as { Identifier?: string; UniqueDeviceID?: string; ConnectionType?: string }[];
    return entries.some(entry => entry.ConnectionType === 'USB'
      && (entry.Identifier ?? entry.UniqueDeviceID)?.toLowerCase() === udid.toLowerCase());
  } catch {
    signal.throwIfAborted();
    return false;
  }
}
