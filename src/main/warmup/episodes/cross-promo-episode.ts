import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { performOrganicCrossPromoDuringWarmup } from '../../cross-promotion.js';
import { throwIfAborted } from '../../scenarios/context.js';
import { enterReelsPlayer } from '../../scenarios/reels-state-machine.js';
import { isRecoverableAutomationError } from '../../network-recovery.js';

export class CrossPromoEpisode implements Episode {
  readonly kind = 'cross-promo' as const;

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, directorState } = ctx;
    const startTime = Date.now();
    throwIfAborted(scenarioContext.signal);

    scenarioContext.log?.('info', '[CrossPromoEpisode] Initiating organic cross-promotion episode');
    let success = false;
    try {
      success = await performOrganicCrossPromoDuringWarmup(scenarioContext, directorState.profileId);
      directorState.organicCrossPromoDone = true;
    } catch (err) {
      if (isRecoverableAutomationError(err)) throw err;
      scenarioContext.log?.('warn', `[CrossPromoEpisode] Cross-promo notice: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      await enterReelsPlayer(scenarioContext).catch((e) => {
        if (isRecoverableAutomationError(e)) throw e;
      });
    }

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'cross-promo',
      steps: success ? 3 : 1,
      elapsedSec,
      videosWatchedCount: success ? 1 : 0,
      actionsPerformed: success ? [{ action: 'organic_cross_promo' }] : [],
      exitReason: 'completed',
      newSurface: 'reels',
    };
  }
}
