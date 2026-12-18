import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { delay, recordScenarioAction, throwIfAborted } from '../../scenarios/context.js';
import { lognormalSample } from '../humanize.js';

export interface IdleBreakEpisodeOptions {
  durationSec?: number;
}

export class IdleBreakEpisode implements Episode {
  readonly kind = 'idle-break' as const;

  constructor(private readonly options: IdleBreakEpisodeOptions = {}) {}

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, rng, sliceDeadlineMs } = ctx;
    const startTime = Date.now();
    throwIfAborted(scenarioContext.signal);

    // Natural idle duration: 15 to 45 seconds modulated by persona breakProneness
    const totalIdleSec = this.options.durationSec ?? lognormalSample(25 * (0.8 + persona.breakProneness * 2), 0.3, rng, 12, 50);

    scenarioContext.log?.('info', `[IdleBreakEpisode] Human distraction pause: idle for ${totalIdleSec}s`);
    scenarioContext.setCurrentAction?.('Естественная пауза (отвлёкся)', totalIdleSec);

    let remainingMs = Math.min(totalIdleSec * 1_000, Math.max(0, sliceDeadlineMs - Date.now()));

    // Heartbeat sleep loop (max 25s per chunk to avoid stall watchdog)
    while (remainingMs > 0) {
      throwIfAborted(scenarioContext.signal);
      const chunk = Math.min(remainingMs, 20_000);
      await delay(chunk, scenarioContext.signal);
      remainingMs -= chunk;
      if (remainingMs > 0) {
        scenarioContext.log?.('debug', `[IdleBreakEpisode] Idle heartbeat (${Math.round(remainingMs / 1000)}s remaining)`);
      }
    }

    await recordScenarioAction(scenarioContext, 'IDLE_BREAK', 'idle');

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'idle-break',
      steps: 1,
      elapsedSec,
      videosWatchedCount: 0,
      actionsPerformed: [{ action: 'idle_pause', target: `${elapsedSec}s` }],
      exitReason: 'completed',
      newSurface: ctx.directorState.currentSurface,
    };
  }
}
