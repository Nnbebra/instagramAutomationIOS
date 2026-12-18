import type { ContentPriorityTier } from '../content-keyword-filter.js';

export type FeedState = 'UNKNOWN' | 'RICH' | 'THIN' | 'STARVED';

export interface FeedObservation {
  tier: ContentPriorityTier;
  confidence: number;
  timestamp: number;
  isSearchProbe: boolean;
  subType?: string;
}

export interface FeedHealthOptions {
  minSamplesToDecide?: number;
  windowSize?: number;
  starvedThreshold?: number; // default 0.08 (8% P1)
  richThreshold?: number;    // default 0.25 (25% P1)
}

export interface SearchDecision {
  shouldSearch: boolean;
  reason: string;
  feedState: FeedState;
  p1Ratio: number;
  totalObserved: number;
}

export class FeedHealthEstimator {
  private readonly observations: FeedObservation[] = [];
  private readonly windowSize: number;
  private readonly minSamplesToDecide: number;
  private readonly starvedThreshold: number;
  private readonly richThreshold: number;

  private searchesCountThisSession = 0;
  private lastSearchTimestamp = 0;
  private videosWatchedSinceLastSearch = 0;

  constructor(options: FeedHealthOptions = {}) {
    this.windowSize = options.windowSize ?? 25;
    this.minSamplesToDecide = options.minSamplesToDecide ?? 8;
    this.starvedThreshold = options.starvedThreshold ?? 0.08;
    this.richThreshold = options.richThreshold ?? 0.25;
  }

  recordObservation(observation: FeedObservation): void {
    this.observations.push(observation);
    if (this.observations.length > this.windowSize) {
      this.observations.shift();
    }
    this.videosWatchedSinceLastSearch += 1;
  }

  recordVerdict(
    verdict: { tier: ContentPriorityTier | string; confidence?: number; subType?: string },
    isSearchProbe = false,
  ): void {
    this.recordObservation({
      tier: verdict.tier as ContentPriorityTier,
      confidence: verdict.confidence ?? 0.8,
      timestamp: Date.now(),
      isSearchProbe,
      subType: verdict.subType,
    });
  }

  seedFromHistory(tiers: (ContentPriorityTier | string)[]): void {
    if (this.observations.length > 0 || !Array.isArray(tiers) || tiers.length === 0) {
      return;
    }
    const recent = tiers.slice(-this.windowSize);
    const now = Date.now();
    recent.forEach((tier, idx) => {
      this.observations.push({
        tier: tier as ContentPriorityTier,
        confidence: 0.8,
        timestamp: now - (recent.length - idx) * 15_000,
        isSearchProbe: false,
      });
    });
  }

  recordSearchExecuted(): void {
    this.searchesCountThisSession += 1;
    this.lastSearchTimestamp = Date.now();
    this.videosWatchedSinceLastSearch = 0;
  }

  getRecentObservations(): readonly FeedObservation[] {
    return this.observations;
  }

  getSearchesCount(): number {
    return this.searchesCountThisSession;
  }

  /**
   * Calculates current feed state and empirical P1 ratio over rolling window
   */
  getFeedState(): { state: FeedState; p1Ratio: number; count: number; p1Count: number } {
    const regularObs = this.observations.filter(o => !o.isSearchProbe);
    if (regularObs.length < this.minSamplesToDecide) {
      return {
        state: 'UNKNOWN',
        p1Ratio: 0,
        count: regularObs.length,
        p1Count: 0,
      };
    }

    const p1Count = regularObs.filter(o => o.tier === 'english-cs2').length;
    const p1Ratio = p1Count / regularObs.length;

    let state: FeedState;
    if (p1Ratio >= this.richThreshold) {
      state = 'RICH';
    } else if (p1Ratio >= this.starvedThreshold) {
      state = 'THIN';
    } else {
      state = 'STARVED';
    }

    return { state, p1Ratio, count: regularObs.length, p1Count };
  }

  /**
   * Evaluates whether niche training search should trigger.
   * Strictly respects User Directives:
   * 1. Only triggers when feed is genuinely STARVED of English CS2 content.
   * 2. Pure-warmup (dry warmup) gets up to 3 searches per session for cold / recovery accounts.
   * 3. Prevents spamming searches (enforces cooldown).
   */
  evaluateSearchTrigger(options: {
    isPureWarmup: boolean;
    isRecoveryOrCold: boolean;
    consecutiveNonP1Streak: number;
    searchBlockedForSession?: boolean;
  }): SearchDecision {
    if (options.searchBlockedForSession) {
      return {
        shouldSearch: false,
        reason: 'Поиск заблокирован для текущей сессии аккаунта (защита от теневого бана).',
        feedState: 'UNKNOWN',
        p1Ratio: 0,
        totalObserved: this.observations.length,
      };
    }

    const { state, p1Ratio, count } = this.getFeedState();

    // 1. If we haven't observed enough videos yet, search is forbidden (prevent hasty premature probe)
    if (state === 'UNKNOWN') {
      return {
        shouldSearch: false,
        reason: `Изучение стартовой ленты (${count}/${this.minSamplesToDecide} роликов) — запуск поиска пока не требуется.`,
        feedState: state,
        p1Ratio,
        totalObserved: count,
      };
    }

    // 2. If recommendations already contain English CS2, never force search
    if (state === 'RICH' || state === 'THIN') {
      return {
        shouldSearch: false,
        reason: `Лента активна (${state}, доля CS2: ${(p1Ratio * 100).toFixed(0)}%) — рекомендации уже содержат целевой контент.`,
        feedState: state,
        p1Ratio,
        totalObserved: count,
      };
    }

    // 3. Max searches per session limit
    const maxSearches = (options.isPureWarmup && options.isRecoveryOrCold) ? 3 : 1;
    if (this.searchesCountThisSession >= maxSearches) {
      return {
        shouldSearch: false,
        reason: `Достигнут дневной лимит поисков ниши (${this.searchesCountThisSession}/${maxSearches}).`,
        feedState: state,
        p1Ratio,
        totalObserved: count,
      };
    }

    // 4. Cooldown: at least 10 videos between consecutive searches
    if (this.searchesCountThisSession > 0 && this.videosWatchedSinceLastSearch < 10) {
      return {
        shouldSearch: false,
        reason: `Кулдаун после прошлого поиска (${this.videosWatchedSinceLastSearch}/10 видео).`,
        feedState: state,
        p1Ratio,
        totalObserved: count,
      };
    }

    // 5. Must have a streak of at least 6 non-P1 videos
    const minStreak = options.isRecoveryOrCold ? 5 : 8;
    if (options.consecutiveNonP1Streak < minStreak) {
      return {
        shouldSearch: false,
        reason: `Ожидание серии (${options.consecutiveNonP1Streak}/${minStreak} видео без CS2).`,
        feedState: state,
        p1Ratio,
        totalObserved: count,
      };
    }

    return {
      shouldSearch: true,
      reason: `Лента истощена (STARVED, ${(p1Ratio * 100).toFixed(0)}% CS2, ${options.consecutiveNonP1Streak} видео без P1) -> запуск целевого поиска CS2 (${this.searchesCountThisSession + 1}/${maxSearches})`,
      feedState: state,
      p1Ratio,
      totalObserved: count,
    };
  }
}
