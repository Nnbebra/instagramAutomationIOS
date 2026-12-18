import type { ScenarioContext } from '../scenarios/context.js';
import type { Persona, DailyMood } from './persona.js';
import type { FeedHealthEstimator } from '../niche/feed-health.js';

export type EpisodeKind =
  | 'reels'
  | 'home-feed'
  | 'stories'
  | 'explore'
  | 'search'
  | 'profile-surf'
  | 'notifications'
  | 'idle-break'
  | 'cross-promo';

export type SurfaceKind =
  | 'reels'
  | 'home'
  | 'stories-viewer'
  | 'explore'
  | 'search-results'
  | 'profile'
  | 'notifications'
  | 'unknown';

export interface EpisodeHistoryItem {
  kind: EpisodeKind;
  durationSec: number;
  videosCount: number;
  actionsPerformed?: Array<{ action: string; target?: string }>;
  stepTimingsMs?: Record<string, number>;
}

export interface EpisodeResult {
  kind: EpisodeKind;
  steps: number;
  elapsedSec: number;
  videosWatchedCount: number;
  actionsPerformed: Array<{ action: string; target?: string }>;
  exitReason: 'completed' | 'timeout' | 'quota_reached' | 'degraded_surface' | 'aborted';
  newSurface: SurfaceKind;
  isFailure?: boolean;
  failureReason?: string;
  stepTimingsMs?: Record<string, number>;
}

export interface DirectorState {
  profileId: string;
  dateKey: string;
  startedAt: number;
  accumulatedWarmupSec: number;
  targetWarmupSec: number;
  episodeHistory: EpisodeHistoryItem[];
  currentSurface: SurfaceKind;
  videosSinceLastPriority1: number;
  consecutiveP1Streak: number;
  nicheSearchBlocked: boolean;
  profilesInspectedCount: number;
  storiesWatchedCount: number;
  organicCrossPromoDone: boolean;
  failureBudgets: Partial<Record<EpisodeKind, number>>;
  actionFatigueCounter: number;
  lastLikedTimestamp?: number;
  /** Timestamp (ms) until which active engagement (likes/follows/reposts) is suppressed after an account/IP swap (B0.3) */
  postSwapQuietUntilMs?: number;
  visitIndex?: number;
  feedHealthEstimator?: FeedHealthEstimator;
}

export interface WarmupDirectorCallbacks {
  onEpisodeStart?: (kind: EpisodeKind, state: DirectorState) => Promise<void> | void;
  onEpisodeEnd?: (result: EpisodeResult, state: DirectorState) => Promise<void> | void;
}

export interface EpisodeContext {
  scenarioContext: ScenarioContext;
  persona: Persona;
  mood: DailyMood;
  directorState: DirectorState;
  rng: () => number;
  sliceDeadlineMs: number;
}

export interface Episode {
  readonly kind: EpisodeKind;
  execute(ctx: EpisodeContext): Promise<EpisodeResult>;
}

