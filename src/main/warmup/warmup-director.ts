import type { ScenarioContext } from '../scenarios/context.js';
import type { DirectorState, EpisodeContext, EpisodeResult, WarmupDirectorCallbacks } from './episode-types.js';
import { deriveAccountPersona, deriveDailyMood } from './persona.js';
import { createAccountSessionRng } from './session-rng.js';
import { EpisodePlanner } from './episode-planner.js';
import { FeedHealthEstimator } from '../niche/feed-health.js';
import { recoverToKnown } from './surface-navigator.js';
import { throwIfAborted } from '../scenarios/context.js';
import { isRecoverableAutomationError } from '../network-recovery.js';

export function createInitialDirectorState(
  profileId: string,
  targetWarmupSec: number,
  options: {
    videosSinceLastPriority1?: number;
    consecutiveP1Streak?: number;
    nicheSearchBlocked?: boolean;
    dateKey?: string;
    postSwapQuietSec?: number;
    accumulatedWarmupSec?: number;
    visitIndex?: number;
    feedHealthEstimator?: FeedHealthEstimator;
    organicCrossPromoDone?: boolean;
  } = {},
): DirectorState {
  const dateKey = options.dateKey ?? new Date().toISOString().slice(0, 10);
  const feedHealthEstimator = options.feedHealthEstimator ?? new FeedHealthEstimator({
    minSamplesToDecide: 8,
    starvedThreshold: 0.08,
  });

  const now = Date.now();
  const state: DirectorState = {
    profileId,
    dateKey,
    startedAt: now,
    accumulatedWarmupSec: options.accumulatedWarmupSec ?? 0,
    targetWarmupSec,
    episodeHistory: [],
    currentSurface: 'reels',
    videosSinceLastPriority1: options.videosSinceLastPriority1 ?? 0,
    consecutiveP1Streak: options.consecutiveP1Streak ?? 0,
    nicheSearchBlocked: options.nicheSearchBlocked ?? false,
    profilesInspectedCount: 0,
    storiesWatchedCount: 0,
    organicCrossPromoDone: options.organicCrossPromoDone ?? false,
    failureBudgets: {},
    actionFatigueCounter: 0,
    visitIndex: options.visitIndex ?? 1,
    postSwapQuietUntilMs: options.postSwapQuietSec && options.postSwapQuietSec > 0
      ? now + options.postSwapQuietSec * 1_000
      : undefined,
    feedHealthEstimator,
  };

  return state;
}

export class WarmupDirector {
  private readonly planner = new EpisodePlanner();

  constructor(private readonly callbacks: WarmupDirectorCallbacks = {}) {}

  /**
   * Executes a warmup slice (e.g. 90-180 seconds of multi-surface chaotic activity)
   * allowing the daily QA runner to periodically check mid-session publication timing.
   */
  async runSlice(
    context: ScenarioContext,
    state: DirectorState,
    sliceSeconds = 120,
    runtimeCallbacks?: WarmupDirectorCallbacks,
  ): Promise<number> {
    throwIfAborted(context.signal);
    const persona = deriveAccountPersona(state.profileId);
    const mood = deriveDailyMood(state.profileId, state.dateKey);
    const rngStepSeed =
      ((state.visitIndex ?? 1) * 100) +
      (state.episodeHistory.length * 7) +
      Math.floor(state.accumulatedWarmupSec / 30);
    const rng = createAccountSessionRng(state.profileId, state.dateKey, rngStepSeed);

    const sliceStart = Date.now();
    const deadlineMs = Math.min(
      context.sessionDeadlineMs ?? (sliceStart + 300_000),
      sliceStart + sliceSeconds * 1_000,
    );

    const onStart = runtimeCallbacks?.onEpisodeStart ?? this.callbacks.onEpisodeStart;
    const onEnd = runtimeCallbacks?.onEpisodeEnd ?? this.callbacks.onEpisodeEnd;

    let totalSliceSteps = 0;
    let episodesInSlice = 0;
    context.log?.(
      'info',
      `[WarmupDirector] Starting warmup slice (${sliceSeconds}s) for @${state.profileId} [Persona: att=${persona.attention}, like=${persona.likeiness}, exp=${persona.explorerTrait}, accum=${state.accumulatedWarmupSec}s]`,
    );

    while (Date.now() < deadlineMs) {
      throwIfAborted(context.signal);
      const remainingSliceMs = deadlineMs - Date.now();
      if (episodesInSlice > 0 && remainingSliceMs < 25_000) {
        context.log?.(
          'info',
          `[WarmupDirector] До дедлайна слайса осталось ${Math.round(remainingSliceMs / 1000)}с (< 25с) — завершаем слайс без запуска короткого эпизода`,
        );
        break;
      }

      const epContext: EpisodeContext = {
        scenarioContext: context,
        persona,
        mood,
        directorState: state,
        rng,
        sliceDeadlineMs: deadlineMs,
      };

      const episode = this.planner.selectNextEpisode(epContext);
      context.log?.('info', `[WarmupDirector] >>> Launching episode: ${episode.kind.toUpperCase()}`);

      if (onStart) {
        await Promise.resolve(onStart(episode.kind, state)).catch(() => {});
      }

      let result: EpisodeResult;
      try {
        result = await episode.execute(epContext);
      } catch (epError) {
        throwIfAborted(context.signal);
        if (isRecoverableAutomationError(epError)) {
          context.log?.(
            'error',
            `[WarmupDirector] Transport interruption during episode ${episode.kind}: ${epError instanceof Error ? epError.message : String(epError)} — bubbling up for driver recovery`,
          );
          throw epError;
        }
        context.log?.('error', `[WarmupDirector] Episode ${episode.kind} threw error: ${epError instanceof Error ? epError.message : String(epError)}`);
        result = {
          kind: episode.kind,
          steps: 0,
          elapsedSec: 0,
          videosWatchedCount: 0,
          actionsPerformed: [],
          exitReason: 'aborted',
          newSurface: 'unknown',
          isFailure: true,
          failureReason: epError instanceof Error ? epError.message : String(epError),
        };
        // Record failure against budget
        state.failureBudgets[episode.kind] = (state.failureBudgets[episode.kind] ?? 0) + 1;
        // Recover to known surface
        await recoverToKnown(context).catch((recErr) => {
          if (isRecoverableAutomationError(recErr)) throw recErr;
        });
      }

      totalSliceSteps += result.steps;
      episodesInSlice += 1;
      const active = !result.isFailure && result.exitReason !== 'aborted'
        && result.exitReason !== 'degraded_surface' && result.kind !== 'idle-break'
        && (result.videosWatchedCount > 0 || result.actionsPerformed.length > 0);
      if (!context.onWarmupDwell && (active || process.env.LOCAL_IPHONE_EDITION !== '1')) {
        state.accumulatedWarmupSec = (state.accumulatedWarmupSec ?? 0) + Math.max(0, result.elapsedSec);
      }
      state.episodeHistory.push({
        kind: result.kind,
        durationSec: result.elapsedSec,
        videosCount: result.videosWatchedCount,
        actionsPerformed: result.actionsPerformed,
        stepTimingsMs: result.stepTimingsMs,
      });

      if (result.actionsPerformed && result.actionsPerformed.length > 0) {
        const actionsSummary = result.actionsPerformed
          .map(a => (a.target ? `${a.action}(${a.target})` : a.action))
          .join(', ');
        context.log?.(
          'info',
          `[WarmupDirector] Episode ${result.kind} completed in ${result.elapsedSec}s (${result.videosWatchedCount} items) -> actions: [${actionsSummary}]`,
        );
      } else {
        context.log?.(
          'info',
          `[WarmupDirector] Episode ${result.kind} completed in ${result.elapsedSec}s (${result.videosWatchedCount} items) -> passive browse`,
        );
      }

      if (result.isFailure || result.exitReason === 'aborted' || result.exitReason === 'degraded_surface') {
        if (result.isFailure && result.kind !== 'search' && result.exitReason !== 'aborted') {
          state.failureBudgets[result.kind] = (state.failureBudgets[result.kind] ?? 0) + 1;
        }
        context.log?.(
          'warn',
          `[WarmupDirector][Diag] Episode failed: kind=${result.kind} exit=${result.exitReason} elapsed=${result.elapsedSec}s items=${result.videosWatchedCount} surface=${result.newSurface} reason=${result.failureReason ?? 'none'} budget=${state.failureBudgets[result.kind] ?? 0}`,
        );
      } else if (
        result.videosWatchedCount === 0 &&
        (result.kind === 'reels' || result.kind === 'home-feed' || result.kind === 'explore' || result.kind === 'stories' || result.kind === 'profile-surf')
      ) {
        context.log?.(
          'warn',
          `[WarmupDirector][Diag] Episode yielded 0 items: kind=${result.kind} exit=${result.exitReason} elapsed=${result.elapsedSec}s surface=${result.newSurface}`,
        );
      }

      // Update surface state
      state.currentSurface = result.newSurface;

      if (onEnd) {
        await Promise.resolve(onEnd(result, state)).catch(() => {});
      }

      // Credit progress via onWarmupCycleProgress if supplied
      if (context.onWarmupCycleProgress) {
        const completed = await context.onWarmupCycleProgress(totalSliceSteps, totalSliceSteps, active);
        if (completed) {
          context.log?.('info', `[WarmupDirector] Session target reached after episode ${episode.kind}`);
          break;
        }
      }

      // Check if deadline passed
      if (Date.now() >= deadlineMs) break;
    }

    context.log?.(
      'info',
      `[WarmupDirector] Slice completed: ${totalSliceSteps} step(s), ${state.episodeHistory.length} total episode(s) executed (accum=${state.accumulatedWarmupSec}s)`,
    );
    return totalSliceSteps;
  }
}

