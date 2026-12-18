import type { OperationMode, SessionState, SwapScheduleConfig } from '../../shared/types.js';
import { isPublishOnCooldownForMode } from '../daily-schedule.js';
import { isAccountQuarantined } from '../anti-shadowban-shield.js';
import { deriveAccountPersona, deriveDailyMood } from '../warmup/persona.js';
import { evaluateCircadianWindow, type CircadianEvaluation } from './circadian.js';
import {
  cryptoUniform01,
  sampleInterVisitGapMinutes,
  sampleVisitLength,
} from './visit-length.js';

export const MIN_PUBLISH_BUFFER_SECONDS = 9 * 60; // 9 minutes (p90 of publish + grid verify)
export const MAX_VISIT_HARD_CEILING_SECONDS = 40 * 60; // 40 minutes absolute cap including publish extension

export interface ScheduledVisitPlan {
  profileId: string;
  visitNumberForAccount: number;
  globalVisitIndex: number;
  plannedMinutes: number;
  plannedSeconds: number;
  /** Target warmupSecondsAccumulated at which this visit should conclude */
  visitTargetAccumulatedSeconds: number;
  /** Hard wall-clock ceiling (seconds) for this visit including any publication extension */
  visitHardCeilingSeconds: number;
  /** Whether publication is permitted to trigger during this visit */
  allowPublishInThisVisit: boolean;
  /** Optional cooldown wait before starting this visit (ms) when all remaining accounts are in gap cooldown */
  waitBeforeStartMs: number;
  score: number;
  selectionProbability: number;
  circadian: CircadianEvaluation;
  reason: string;
}

export interface VisitSchedulerOptions {
  config?: SwapScheduleConfig;
  operationMode: OperationMode;
  dateKey: string;
  rng?: () => number;
  softmaxTemperature?: number;
}

export class VisitScheduler {
  private readonly config: SwapScheduleConfig;
  private readonly operationMode: OperationMode;
  private readonly dateKey: string;
  private readonly rng: () => number;
  private readonly temperature: number;

  private lastVisitedProfileId: string | null = null;
  private recentGlobalBands: number[] = [];
  private globalVisitCounter = 0;
  private readonly failedVisitsCount: Map<string, number> = new Map();
  private readonly excludedProfiles: Set<string> = new Set();

  constructor(options: VisitSchedulerOptions) {
    this.config = options.config ?? {};
    this.operationMode = options.operationMode;
    this.dateKey = options.dateKey;
    this.rng = options.rng ?? cryptoUniform01;
    this.temperature = options.softmaxTemperature ?? 0.65;
  }

  getLastVisitedProfileId(): string | null {
    return this.lastVisitedProfileId;
  }

  getGlobalVisitCount(): number {
    return this.globalVisitCounter;
  }

  /**
   * Checks whether a single account has completed its daily warmup and publication goals.
   */
  isAccountCompleteForDay(state: SessionState | null | undefined, nowMs: number = Date.now()): boolean {
    if (!state) return false;
    if (isAccountQuarantined(state).inQuarantine) return true;

    const target = state.warmupTargetSeconds > 0 ? state.warmupTargetSeconds : 1800;
    const isCurrentOrNewerDate = Boolean(state.date && state.date >= this.dateKey);
    const warmupDone = isCurrentOrNewerDate && state.warmupSecondsAccumulated >= target;
    if (!warmupDone) return false;

    if (this.operationMode === 'warmup-publish') {
      const publishDoneOrOnCooldown =
        state.publishDoneToday || isPublishOnCooldownForMode(state, this.operationMode, nowMs);
      const localFailureLimitReached = (state.localPublishFailuresToday ?? 0) >= 2;
      // When localPublishFailuresToday is tracked: allow 1 remaining retry if === 1,
      // stop once === 2. For legacy states without localPublishFailuresToday, keep
      // the completed-visit guard so broken queues do not loop infinitely.
      const alreadyAttemptedAtFullWarmup =
        state.localPublishFailuresToday === undefined
        && !state.sessionInterrupted
        && (state.visits?.length ?? 0) > 0
        && state.warmupSecondsAccumulated >= target;
      return publishDoneOrOnCooldown || localFailureLimitReached || alreadyAttemptedAtFullWarmup;
    }

    return true;
  }

  /**
   * Selects the next account and plans its visit duration (11-30 min lognormal).
   * Returns null when all non-quarantined accounts have completed their daily targets.
   */
  selectNextVisit(
    profileIds: string[],
    getState: (profileId: string) => SessionState | null | undefined,
    nowMs: number = Date.now(),
    preferredInitialProfileId?: string | null,
  ): ScheduledVisitPlan | null {
    const cleanIds = profileIds.map(id => id.replace(/^@+/u, '').trim().toLowerCase()).filter(Boolean);
    const minGapMs = Math.max(5, this.config.minGapMinutes ?? 20) * 60_000;

    // 1. Filter to incomplete, non-quarantined, non-excluded accounts
    const incompleteIds = cleanIds.filter(id => {
      if (this.excludedProfiles.has(id)) return false;
      const st = getState(id);
      if (st && isAccountQuarantined(st).inQuarantine) return false;
      return !this.isAccountCompleteForDay(st, nowMs);
    });

    if (incompleteIds.length === 0) {
      return null;
    }

    // 2. Enforce anti-back-to-back rule whenever >1 incomplete account exists
    const nonRepeatPool =
      incompleteIds.length > 1 && this.lastVisitedProfileId
        ? incompleteIds.filter(id => id !== this.lastVisitedProfileId)
        : incompleteIds;

    // 3. Evaluate circadian wake window and inter-visit gap eligibility
    interface CandidateEval {
      profileId: string;
      state: SessionState | null | undefined;
      circadian: CircadianEvaluation;
      readyAtMs: number;
      isGapReady: boolean;
      score: number;
    }

    const evaluations: CandidateEval[] = nonRepeatPool.map(profileId => {
      const state = getState(profileId);
      const circadian = evaluateCircadianWindow(
        profileId,
        state?.assignedVpnServer,
        nowMs,
        this.config.wakeWindowLocal,
      );

      let readyAtMs = nowMs;
      if (state?.nextEligibleAt) {
        const parsedNext = Date.parse(state.nextEligibleAt);
        if (!Number.isNaN(parsedNext) && parsedNext > nowMs) {
          readyAtMs = parsedNext;
        }
      } else if (state?.lastVisitFinishedAt) {
        const parsedLast = Date.parse(state.lastVisitFinishedAt);
        if (!Number.isNaN(parsedLast) && parsedLast + minGapMs > nowMs) {
          readyAtMs = parsedLast + minGapMs;
        }
      }

      const isGapReady = readyAtMs <= nowMs;
      const score = this.computePriorityScore(
        profileId,
        state,
        circadian,
        nowMs,
        this.globalVisitCounter === 0 && preferredInitialProfileId?.toLowerCase() === profileId,
      );

      return {
        profileId,
        state,
        circadian,
        readyAtMs,
        isGapReady,
        score,
      };
    });

    // Prefer accounts that are both awake and past their minimum inter-visit cooldown gap
    let activePool = evaluations.filter(e => e.isGapReady && e.circadian.isAwake);
    if (activePool.length === 0) {
      // Fallback 1: any account past its minimum inter-visit cooldown gap
      activePool = evaluations.filter(e => e.isGapReady);
    }
    if (activePool.length === 0) {
      // Fallback 2: all remaining accounts are in their cooldown gap -> pick the one ready soonest
      const sortedByReady = [...evaluations].sort((a, b) => a.readyAtMs - b.readyAtMs);
      activePool = sortedByReady.slice(0, Math.min(2, sortedByReady.length));
    }

    // 4. Deterministic physical continuity on visit #1 if preferredInitialProfileId is already open & eligible;
    // otherwise Softmax stochastic selection over activePool.
    const cleanPreferred = preferredInitialProfileId?.replace(/^@+/u, '').trim().toLowerCase() || '';
    const preferredActiveIdx = this.globalVisitCounter === 0 && cleanPreferred
      ? activePool.findIndex(c => c.profileId === cleanPreferred)
      : -1;

    const maxScore = Math.max(...activePool.map(c => c.score));
    const weights = activePool.map(c => Math.exp((c.score - maxScore) / Math.max(0.15, this.temperature)));
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);

    let chosenIdx = 0;
    let selectionProb = 1.0;
    if (preferredActiveIdx >= 0) {
      chosenIdx = preferredActiveIdx;
      selectionProb = 1.0;
    } else {
      let roll = this.rng() * totalWeight;
      for (let i = 0; i < activePool.length; i += 1) {
        roll -= weights[i]!;
        if (roll <= 0) {
          chosenIdx = i;
          break;
        }
      }
      selectionProb = totalWeight > 0 ? (weights[chosenIdx]! / totalWeight) : 1.0;
    }

    const chosen = activePool[chosenIdx]!;

    // 5. Sample visit duration (11-30 min lognormal with persona/mood modulation & anti-echo)
    const persona = deriveAccountPersona(chosen.profileId);
    const mood = deriveDailyMood(chosen.profileId, this.dateKey);
    const lastVisitMin = chosen.state?.lastVisitLengthMin ?? null;

    const sampled = sampleVisitLength({
      config: this.config,
      homebodyTrait: persona.homebodyTrait,
      moodFactor: (mood.patience + mood.energy) / 2,
      isLateHourLocal: chosen.circadian.isLateHour,
      lastAccountVisitMin: lastVisitMin,
      recentGlobalBands: this.recentGlobalBands,
      rng: this.rng,
    });

    const currentAccum = chosen.state?.date && chosen.state.date >= this.dateKey
      ? (chosen.state?.warmupSecondsAccumulated ?? 0)
      : 0;
    const dailyTargetSec = (chosen.state?.warmupTargetSeconds ?? 0) > 0
      ? chosen.state!.warmupTargetSeconds
      : 1800;

    // Even if remaining daily target is < 11 min (e.g. 6 min left), a human visit still lasts
    // at least visitMinMinutes (11 min) unless validationSessionSeconds is active.
    const plannedSeconds = sampled.plannedSeconds;
    const plannedMinutes = sampled.plannedMinutes;
    const visitTargetAccumulatedSeconds = currentAccum + plannedSeconds;

    // 6. Publication interaction & budget check (A4)
    const publishRelevant =
      this.operationMode === 'warmup-publish' &&
      !chosen.state?.publishDoneToday &&
      (!chosen.state || !isPublishOnCooldownForMode(chosen.state, this.operationMode, nowMs));

    const plannedPublishMin =
      chosen.state?.plannedPublishMinute ?? Math.max(1, Math.round(dailyTargetSec / 120));
    const plannedPublishSec = plannedPublishMin * 60;

    let allowPublishInThisVisit = false;
    let visitHardCeilingSeconds = Math.min(
      MAX_VISIT_HARD_CEILING_SECONDS,
      plannedSeconds + 5 * 60,
    );

    if (publishRelevant) {
      // Will accumulated warmup reach plannedPublishSec during this visit?
      if (visitTargetAccumulatedSeconds >= plannedPublishSec || visitTargetAccumulatedSeconds >= dailyTargetSec) {
        const triggerAtAccum = Math.min(plannedPublishSec, dailyTargetSec);
        const warmupNeededBeforeTrigger = Math.max(0, triggerAtAccum - currentAccum);
        const remainingVisitBudgetAfterTrigger = plannedSeconds - warmupNeededBeforeTrigger;

        if (remainingVisitBudgetAfterTrigger >= MIN_PUBLISH_BUFFER_SECONDS) {
          allowPublishInThisVisit = true;
          visitHardCeilingSeconds = Math.min(
            MAX_VISIT_HARD_CEILING_SECONDS,
            plannedSeconds + 10 * 60,
          );
        } else if (visitTargetAccumulatedSeconds >= dailyTargetSec) {
          // Final visit reaching 100% of daily warmup target: allow publication and extend hard ceiling
          // up to 40m so publication + grid verification has >= 9m headroom
          allowPublishInThisVisit = true;
          visitHardCeilingSeconds = Math.min(
            MAX_VISIT_HARD_CEILING_SECONDS,
            Math.max(plannedSeconds + MIN_PUBLISH_BUFFER_SECONDS, 25 * 60),
          );
        } else {
          // Not enough remaining budget in this visit and another visit will follow -> defer publish to next visit
          allowPublishInThisVisit = false;
        }
      }
    }

    const waitBeforeStartMs = Math.max(0, chosen.readyAtMs - nowMs);
    const visitNumberForAccount = (chosen.state?.visits?.length ?? 0) + 1;

    return {
      profileId: chosen.profileId,
      visitNumberForAccount,
      globalVisitIndex: this.globalVisitCounter + 1,
      plannedMinutes,
      plannedSeconds,
      visitTargetAccumulatedSeconds,
      visitHardCeilingSeconds,
      allowPublishInThisVisit,
      waitBeforeStartMs,
      score: Number(chosen.score.toFixed(3)),
      selectionProbability: Number(selectionProb.toFixed(3)),
      circadian: chosen.circadian,
      reason: `visit#${visitNumberForAccount} accum=${Math.round(currentAccum / 60)}/${Math.round(dailyTargetSec / 60)}m plan=${plannedMinutes}m pubAllowed=${allowPublishInThisVisit} tz=${chosen.circadian.localTimeStr}`,
    };
  }

  /**
   * Commits a completed or interrupted visit into scheduler state and returns
   * the sampled nextEligibleAt ISO timestamp for the account.
   */
  commitVisitCompleted(
    profileId: string,
    actualMinutes: number,
    nowMs: number = Date.now(),
  ): { nextEligibleAt: string; gapMinutes: number } {
    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    this.lastVisitedProfileId = cleanId;
    this.globalVisitCounter += 1;
    this.recentGlobalBands.push(Math.floor(actualMinutes / 3));
    if (this.recentGlobalBands.length > 10) {
      this.recentGlobalBands.shift();
    }

    const gapMinutes = sampleInterVisitGapMinutes(this.config, this.rng);
    const nextEligibleAt = new Date(nowMs + Math.round(gapMinutes * 60_000)).toISOString();
    return { nextEligibleAt, gapMinutes };
  }

  /**
   * Records a failed visit (e.g. account switch failure, checkpoint, or session error).
   * Advances the global visit counter, records the last attempted profile to enforce anti-back-to-back,
   * and excludes profiles that repeatedly fail or encounter critical checkpoint barriers.
   */
  recordVisitFailed(profileId: string, reason?: string): void {
    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    this.lastVisitedProfileId = cleanId;
    this.globalVisitCounter += 1;
    const failures = (this.failedVisitsCount.get(cleanId) ?? 0) + 1;
    this.failedVisitsCount.set(cleanId, failures);

    // If checkpoint detected, account quarantined, or repeated failure, exclude from current cycle
    const isCritical =
      /checkpoint|капча|человек|quarantine|карантин|permanently|not found in switcher/i.test(reason ?? '');
    if (failures >= 2 || isCritical) {
      this.excludedProfiles.add(cleanId);
    }
  }

  isProfileExcluded(profileId: string): boolean {
    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    return this.excludedProfiles.has(cleanId);
  }

  getExcludedProfiles(): string[] {
    return Array.from(this.excludedProfiles);
  }

  private computePriorityScore(
    profileId: string,
    state: SessionState | null | undefined,
    circadian: CircadianEvaluation,
    nowMs: number,
    isInitialActiveOnDevice: boolean,
  ): number {
    const targetSec = (state?.warmupTargetSeconds ?? 0) > 0 ? state!.warmupTargetSeconds : 1800;
    const accumSec = state?.date === this.dateKey ? (state?.warmupSecondsAccumulated ?? 0) : 0;
    const remainingRatio = Math.max(0, Math.min(1, (targetSec - accumSec) / targetSec));

    // Staleness since last visit or action (0 to 1.2 over 3 hours)
    const lastTsStr = state?.lastVisitFinishedAt ?? state?.lastWarmupFinishedAt ?? state?.lastActionTimestamp;
    const lastTsMs = lastTsStr ? Date.parse(lastTsStr) : 0;
    const hoursSinceLast = !Number.isNaN(lastTsMs) && lastTsMs > 0
      ? Math.max(0, (nowMs - lastTsMs) / (3600 * 1000))
      : 4.0;
    const stalenessScore = Math.min(1.2, hoursSinceLast / 2.5);

    // Reach boost priority
    const needsBoost = state?.reachMetrics?.needsBoost ? 0.65 : 0.0;

    // Publish readiness bonus: if account is close to or past publish threshold and hasn't published
    const publishBonus =
      this.operationMode === 'warmup-publish' &&
      !state?.publishDoneToday &&
      accumSec >= targetSec * 0.45
        ? 0.45
        : 0.0;

    // Physical continuity bonus on the very first visit of the cycle
    const initialDeviceBonus = isInitialActiveOnDevice ? 0.85 : 0.0;

    return (
      2.2 * remainingRatio +
      1.3 * stalenessScore +
      needsBoost +
      0.8 * circadian.circadianFit +
      publishBonus +
      initialDeviceBonus
    );
  }
}
