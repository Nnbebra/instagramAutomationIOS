import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { runReadOnlySearchProbe } from '../../scenarios/endurance-interactions.js';
import { CS2_SEARCH_QUERIES } from '../../scenarios/instagram-feed.js';
import { recordScenarioAction, throwIfAborted } from '../../scenarios/context.js';
import { enterReelsPlayer } from '../../scenarios/reels-state-machine.js';
import { registerAction } from '../engagement-model.js';
import { isRecoverableAutomationError } from '../../network-recovery.js';

export const EXPANDED_CS2_QUERIES = [
  ...CS2_SEARCH_QUERIES,
  '#cs2',
  '#cs2clips',
  '#counterstrike2',
  'cs2 funny moments',
  'cs2 pro highlights',
  'cs2 funny clips',
  'cs2 nade lineups',
  'cs2 skins showcase',
  'faceit cs2',
  'donk cs2',
  'cs2 awp clutch',
  'esl cs2',
];

const usedQueriesByProfile = new Map<string, Set<string>>();

function pickFreshSearchQuery(profileId: string | undefined, rng: () => number): string {
  const key = (profileId || 'default').replace(/^@+/u, '').trim().toLowerCase();
  let used = usedQueriesByProfile.get(key);
  if (!used) {
    used = new Set<string>();
    usedQueriesByProfile.set(key, used);
  }
  const uniquePool = [...new Set(EXPANDED_CS2_QUERIES)];
  let fresh = uniquePool.filter(q => !used!.has(q));
  if (fresh.length === 0) {
    used.clear();
    fresh = uniquePool;
  }
  const chosen = fresh[Math.floor(rng() * fresh.length)] ?? 'CS2 highlights';
  used.add(chosen);
  return chosen;
}

export interface SearchEpisodeOptions {
  query?: string;
}

export class SearchEpisode implements Episode {
  readonly kind = 'search' as const;

  constructor(private readonly options: SearchEpisodeOptions = {}) {}

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, directorState, rng } = ctx;
    const startTime = Date.now();
    throwIfAborted(scenarioContext.signal);

    // Pick a non-repeating CS2 query from the session pool
    const query = this.options.query ?? pickFreshSearchQuery(scenarioContext.profileId, rng);

    scenarioContext.log?.('info', `[SearchEpisode] Executing niche search probe for "${query}"`);
    scenarioContext.setCurrentAction?.(`Поиск ниши: ${query}`, 25);

    let steps = 0;
    let videosWatchedCount = 0;
    try {
      const maxSearchVideos = 3 + Math.floor(rng() * 3);
      steps = await runReadOnlySearchProbe(scenarioContext, query, 'niche_search', {
        maxVideos: maxSearchVideos,
        deadlineMs: ctx.sliceDeadlineMs,
        onVideoViewed: () => { videosWatchedCount++; },
      });

      if (videosWatchedCount > 0) {
        // Update FeedHealthEstimator search tracking only on real niche search success
        const feedHealth = (directorState as any).feedHealthEstimator;
        if (feedHealth && typeof feedHealth.recordSearchExecuted === 'function') {
          feedHealth.recordSearchExecuted();
        }
        directorState.failureBudgets['search'] = 0;

        await recordScenarioAction(scenarioContext, 'NICHE_SEARCH', query);
        registerAction(directorState, 'search_probe', {
          episode: 'search',
          target: query,
          log: scenarioContext.log,
        });
      } else {
        scenarioContext.log?.('warn', `[SearchEpisode] Probe failed to reach search videos for "${query}" (steps=${steps})`);
        directorState.failureBudgets['search'] = (directorState.failureBudgets['search'] ?? 0) + 1;
        if ((directorState.failureBudgets['search'] ?? 0) >= 2) {
          directorState.nicheSearchBlocked = true;
          scenarioContext.log?.('warn', '[SearchEpisode] Search failure budget exceeded -> search blocked for rest of session');
        }
      }
    } catch (err) {
      throwIfAborted(scenarioContext.signal);
      if (isRecoverableAutomationError(err)) {
        throw err;
      }
      scenarioContext.log?.('error', `[SearchEpisode] Search probe error: ${err instanceof Error ? err.message : String(err)}`);
      directorState.failureBudgets['search'] = (directorState.failureBudgets['search'] ?? 0) + 1;
      await enterReelsPlayer(scenarioContext, true).catch(() => {});
    }

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'search',
      steps,
      elapsedSec,
      videosWatchedCount,
      actionsPerformed: videosWatchedCount > 0 ? [{ action: 'niche_search', target: query }] : [],
      exitReason: videosWatchedCount > 0 ? 'completed' : 'degraded_surface',
      newSurface: 'reels',
    };
  }
}
