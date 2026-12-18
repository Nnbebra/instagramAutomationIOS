import type { Episode, EpisodeKind, EpisodeContext, DirectorState } from './episode-types.js';
import { ReelsEpisode } from './episodes/reels-episode.js';
import { HomeFeedEpisode } from './episodes/home-feed-episode.js';
import { StoriesEpisode } from './episodes/stories-episode.js';
import { ExploreEpisode } from './episodes/explore-episode.js';
import { SearchEpisode } from './episodes/search-episode.js';
import { ProfileSurfEpisode } from './episodes/profile-surf-episode.js';
import { NotificationsEpisode } from './episodes/notifications-episode.js';
import { IdleBreakEpisode } from './episodes/idle-break-episode.js';
import { CrossPromoEpisode } from './episodes/cross-promo-episode.js';

export const BASE_EPISODE_WEIGHTS: Record<EpisodeKind, number> = {
  'reels': 34,
  'home-feed': 22,
  'stories': 10,
  'explore': 10,
  'search': 8,
  'profile-surf': 7,
  'notifications': 3,
  'idle-break': 4,
  'cross-promo': 0, // conditionally triggered
};

export class EpisodePlanner {
  /**
   * Selects the next appropriate Episode based on persona, mood, feed health, and anti-repetition rules.
   */
  selectNextEpisode(ctx: EpisodeContext): Episode {
    const { directorState, persona, mood, rng, scenarioContext } = ctx;
    const history = directorState.episodeHistory;
    const lastEpisode = history.length > 0 ? history[history.length - 1] : undefined;

    // 0. Debug Force Coverage (W5 soak mode): ensure all 9 episode kinds run at least once
    if ((scenarioContext.config.warmupBehavior as any)?.debugForceCoverage) {
      const visited = new Set(history.map(h => h.kind));
      const allKinds: EpisodeKind[] = [
        'stories',
        'reels',
        'home-feed',
        'explore',
        'search',
        'profile-surf',
        'notifications',
        'idle-break',
        'cross-promo',
      ];
      const nextUnvisited = allKinds.find(
        k => !visited.has(k) && (directorState.failureBudgets[k] ?? 0) < 2,
      );
      if (nextUnvisited) {
        return this.instantiateEpisode(nextUnvisited);
      }
    }

    // 1. Session Launch Ritual: first episode of session
    // For cold/starved feeds prioritize Reels directly instead of empty Notifications
    if (history.length === 0) {
      const feedHealthLaunch = (directorState as any).feedHealthEstimator;
      const feedStateLaunch = typeof feedHealthLaunch?.getFeedState === 'function'
        ? feedHealthLaunch.getFeedState().state
        : 'UNKNOWN';
      const launchRoll = rng();
      if (feedStateLaunch === 'STARVED') {
        if (launchRoll < 0.65) return new ReelsEpisode();
        if (launchRoll < 0.90) return new HomeFeedEpisode();
        return new StoriesEpisode();
      }
      if (launchRoll < 0.45) return new HomeFeedEpisode();
      if (launchRoll < 0.70) return new StoriesEpisode();
      if (launchRoll < 0.95) return new ReelsEpisode();
      return new NotificationsEpisode();
    }

    // 2. Check if Cross-Promo is due (>= 180s elapsed, not yet done)
    const wallElapsedSec = (Date.now() - directorState.startedAt) / 1000;
    const elapsedSec = Math.max(wallElapsedSec, directorState.accumulatedWarmupSec ?? 0);
    if (!directorState.organicCrossPromoDone && elapsedSec >= 180 && rng() < 0.35) {
      return new CrossPromoEpisode();
    }

    // 3. Compute dynamic weights for each candidate
    const weights: Record<EpisodeKind, number> = { ...BASE_EPISODE_WEIGHTS };

    // Persona & Mood Modulation
    weights['reels'] *= persona.reelsAddiction;
    weights['home-feed'] *= persona.homebodyTrait;
    weights['stories'] *= persona.homebodyTrait * 0.85;
    weights['explore'] *= persona.explorerTrait;
    weights['search'] *= persona.explorerTrait * mood.nicheFocus;
    weights['profile-surf'] *= persona.explorerTrait * 0.9;
    weights['notifications'] *= 0.85;
    weights['idle-break'] *= Math.max(0.5, persona.breakProneness * 5);

    // 3b. Session Fatigue & Elapsed Time Modulation (W3):
    // As accumulatedWarmupSec grows (> 8 min), gradually boost idle-break and surface variety
    const sessionMinutes = (directorState.accumulatedWarmupSec ?? 0) / 60;
    if (sessionMinutes >= 8) {
      const fatigueBoost = Math.min(2.5, 1.0 + (sessionMinutes - 8) * 0.08);
      weights['idle-break'] *= fatigueBoost;
      weights['explore'] *= 1.15;
    }

    // 4. Feed Health / Niche Pressure Modulation
    const feedHealth = (directorState as any).feedHealthEstimator;
    if (feedHealth && typeof feedHealth.getFeedState === 'function') {
      const { state } = feedHealth.getFeedState();
      const check = feedHealth.evaluateSearchTrigger({
        isPureWarmup: true,
        isRecoveryOrCold: true,
        consecutiveNonP1Streak: directorState.videosSinceLastPriority1 ?? 0,
        searchBlockedForSession: directorState.nicheSearchBlocked || (directorState.failureBudgets['search'] ?? 0) >= 2,
      });

      if (state === 'RICH') {
        weights['search'] = 0; // No search needed when feed is already rich
        weights['reels'] = (weights['reels'] ?? 35) * 1.2;
        weights['home-feed'] *= 1.15;
      } else if (check.shouldSearch) {
        if (state === 'STARVED') {
          weights['search'] = (weights['search'] ?? 8) * 3.0;
          weights['explore'] = (weights['explore'] ?? 10) * 1.5;
          weights['reels'] = (weights['reels'] ?? 35) * 0.95;
          weights['home-feed'] *= 0.55;
          weights['notifications'] *= 0.4;
        } else {
          weights['search'] = (weights['search'] ?? 8) * 1.6;
        }
      } else {
        // If search trigger is false (cooldown, enough P1, or UNKNOWN), don't launch expensive search probe
        weights['search'] = 0;
      }
    }

    // 5. Hard Anti-Repetition Rules:
    // - Exclude kind if failure budget exceeded
    for (const [kindStr, failCount] of Object.entries(directorState.failureBudgets)) {
      const kind = kindStr as EpisodeKind;
      if ((failCount ?? 0) >= 2) {
        weights[kind] = 0;
      }
    }

    // - No identical episodes consecutively, except reels -> reels if previous was short
    if (lastEpisode) {
      if (lastEpisode.kind !== 'reels') {
        weights[lastEpisode.kind] = 0;
      } else if (lastEpisode.videosCount > 4) {
        // After long reels watch, force surface change
        weights['reels'] = 0;
      }
    }

    // - Ensure search blocked flag respected
    if (directorState.nicheSearchBlocked) {
      weights['search'] = 0;
    }

    // Reduce repeated A-B-A-B routes without bypassing eligibility or feed-health constraints.
    if (lastEpisode && history.length >= 2) {
      const previous = history[history.length - 2]!;
      weights[previous.kind] *= 0.55;
      for (let i = Math.max(0, history.length - 6); i < history.length - 1; i++) {
        if (history[i]?.kind === lastEpisode.kind) weights[history[i + 1]!.kind] *= 0.45;
      }
    }

    // 6. Weighted random selection
    const candidateEntries = Object.entries(weights) as Array<[EpisodeKind, number]>;
    const eligible = candidateEntries.filter(([_, w]) => w > 0);

    if (eligible.length === 0) {
      return new ReelsEpisode();
    }

    const totalWeight = eligible.reduce((acc, [_, w]) => acc + w, 0);
    let randomThreshold = rng() * totalWeight;

    let chosenKind: EpisodeKind = 'reels';
    for (const [kind, w] of eligible) {
      randomThreshold -= w;
      if (randomThreshold <= 0) {
        chosenKind = kind;
        break;
      }
    }

    return this.instantiateEpisode(chosenKind);
  }

  private instantiateEpisode(kind: EpisodeKind): Episode {
    switch (kind) {
      case 'reels':
        return new ReelsEpisode();
      case 'home-feed':
        return new HomeFeedEpisode();
      case 'stories':
        return new StoriesEpisode();
      case 'explore':
        return new ExploreEpisode();
      case 'search':
        return new SearchEpisode();
      case 'profile-surf':
        return new ProfileSurfEpisode();
      case 'notifications':
        return new NotificationsEpisode();
      case 'idle-break':
        return new IdleBreakEpisode();
      case 'cross-promo':
        return new CrossPromoEpisode();
      default:
        return new ReelsEpisode();
    }
  }
}
