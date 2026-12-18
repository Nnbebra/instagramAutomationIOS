import type { ContentPriorityTier } from '../content-keyword-filter.js';
import type { Persona, DailyMood } from './persona.js';
import type { DirectorState } from './episode-types.js';
import type { AdaptiveWarmupPlan } from '../adaptive-warmup.js';

export interface ReelEngagementInput {
  tier: ContentPriorityTier;
  persona: Persona;
  mood: DailyMood;
  directorState: DirectorState;
  random: () => number;
  isSearchProbe?: boolean;
  languageUnverified?: boolean;
  subType?: string;
  isRewatch?: boolean;
  maxFollowsPerRun?: number;
  maxRepostsPerRun?: number;
  currentFollowsCount?: number;
  currentRepostsCount?: number;
  adaptivePlan?: AdaptiveWarmupPlan;
}

export type ActionType = 'like' | 'comment' | 'repost' | 'follow' | 'save' | 'creator';

export interface EngagementDecisions {
  shouldLike: boolean;
  shouldComment: boolean;
  shouldCommentLike: boolean;
  shouldRepost: boolean;
  shouldFollow: boolean;
  shouldSave: boolean;
  shouldInspectCreator: boolean;
  actionOrder: ActionType[];
}

/**
 * Fisher-Yates array shuffle using provided RNG
 */
function shuffle<T>(array: T[], random: () => number): T[] {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const temp = result[i]!;
    result[i] = result[j]!;
    result[j] = temp;
  }
  return result;
}

/**
 * Sophisticated human engagement decision engine.
 * Computes calibrated interaction decisions based on:
 * - Content Tier & Sub-genre
 * - Persona & Mood modifiers
 * - Action Fatigue (prevents spam bursts)
 * - Refractory Period (avoids consecutive robot-like actions)
 * - Strict User Directives (unverified visual CS2 = 0.5x like, 0 follow/repost; no ru-cs2 spam)
 */
export function decideReelEngagement(input: ReelEngagementInput): EngagementDecisions {
  const {
    tier,
    persona,
    mood,
    directorState,
    random,
    isSearchProbe = false,
    languageUnverified = false,
    subType,
    isRewatch = false,
    maxFollowsPerRun = 2,
    maxRepostsPerRun = 2,
    currentFollowsCount = 0,
    currentRepostsCount = 0,
  } = input;

  if (tier === 'non-target') {
    return {
      shouldLike: false,
      shouldComment: false,
      shouldCommentLike: false,
      shouldRepost: false,
      shouldFollow: false,
      shouldSave: false,
      shouldInspectCreator: false,
      actionOrder: [],
    };
  }

  // B0.3: Post-swap quiet period (45-150s passive browsing without likes/follows/reposts immediately after account/IP swap)
  const now = Date.now();
  if (directorState.postSwapQuietUntilMs && now < directorState.postSwapQuietUntilMs) {
    return {
      shouldLike: false,
      shouldComment: false,
      shouldCommentLike: false,
      shouldRepost: false,
      shouldFollow: false,
      shouldSave: false,
      shouldInspectCreator: false,
      actionOrder: [],
    };
  }

  // Calculate fatigue factor: increases with recent actions count, dampens excessive clicking
  const fatigueDampener = Math.max(0.65, 1.0 - (directorState.actionFatigueCounter * 0.04));

  // Refractory dampener: if last action was very recent, suppress another immediate like
  const msSinceLastLike = directorState.lastLikedTimestamp ? (now - directorState.lastLikedTimestamp) : 999_999;
  const likeRefractoryMultiplier = msSinceLastLike < 25_000 ? 0.65 : 1.0;

  // Rewatch interest multiplier: user watched multiple times -> much higher organic interest
  const interestMultiplier = isRewatch ? 1.35 : 1.0;

  let baseLikeProb = 0.0;
  let baseCommentProb = 0.0;
  let baseRepostProb = 0.0;
  let baseFollowProb = 0.0;
  let baseSaveProb = 0.0;
  let baseCreatorInspectProb = 0.0;

  if (tier === 'english-cs2') {
    // Priority #1 English CS2: high-affinity signals (Like + Save + Comments + occasional Follow/Repost)
    baseLikeProb = isSearchProbe ? 0.90 : 0.76;
    baseCommentProb = isSearchProbe ? 0.50 : 0.42;
    baseRepostProb = isSearchProbe ? 0.35 : 0.25;
    baseFollowProb = isSearchProbe ? 0.35 : 0.26;
    baseSaveProb = isSearchProbe ? 0.48 : 0.34;
    baseCreatorInspectProb = 0.16;

    // Sub-type tuning
    if (subType === 'tutorial-settings' || subType === 'lineup') {
      baseSaveProb = 0.55; // Lineups/tutorials get saved much more
    }

    // Adaptive warmup plan boosts for recovery mode
    if (input.adaptivePlan?.boostSaveBookmarks) {
      baseSaveProb = Math.min(0.60, baseSaveProb * 1.8);
    }
    if (input.adaptivePlan?.requireCreatorProfileInspect) {
      baseCreatorInspectProb = Math.max(0.25, baseCreatorInspectProb * 2.0);
    }
  } else if (tier === 'english-general') {
    // Priority #2 General English: moderate like & comment, no follow, no repost
    baseLikeProb = isSearchProbe ? 0.50 : 0.35;
    baseCommentProb = isSearchProbe ? 0.25 : 0.18;
    baseRepostProb = 0.0;
    baseFollowProb = 0.0;
    baseSaveProb = 0.08;
    baseCreatorInspectProb = 0.05;
  }

  // Apply user directive for languageUnverified (visual CS2 without language confirmation):
  // Like probability is cut by half (0.5x), follow and repost strictly disabled
  if (languageUnverified) {
    baseLikeProb *= 0.5;
    baseFollowProb = 0.0;
    baseRepostProb = 0.0;
    baseSaveProb *= 0.5;
  }

  // Combine with Persona, Mood, Fatigue, and Interest
  const effectiveLikeProb = Math.min(0.92, baseLikeProb * persona.likeiness * mood.energy * fatigueDampener * likeRefractoryMultiplier * interestMultiplier);
  const effectiveCommentProb = Math.min(0.65, baseCommentProb * persona.commenterTrait * mood.patience * fatigueDampener);
  const effectiveRepostProb = Math.min(0.40, baseRepostProb * fatigueDampener);
  const effectiveFollowProb = Math.min(0.40, baseFollowProb * mood.nicheFocus);
  const effectiveSaveProb = Math.min(0.50, baseSaveProb * persona.attention * interestMultiplier);
  const effectiveCreatorInspectProb = Math.min(0.25, baseCreatorInspectProb * persona.explorerTrait);

  const shouldLike = random() < effectiveLikeProb;
  const shouldComment = random() < effectiveCommentProb;
  const shouldCommentLike = shouldComment && (random() < 0.50);
  const shouldRepost = currentRepostsCount < maxRepostsPerRun && (random() < effectiveRepostProb);
  const shouldFollow = currentFollowsCount < maxFollowsPerRun && (random() < effectiveFollowProb);
  const shouldSave = random() < effectiveSaveProb;
  const shouldInspectCreator = directorState.profilesInspectedCount < 2 && (random() < effectiveCreatorInspectProb);

  // Natural interleaved execution order (not always Like -> Comment -> Repost)
  const activeActions: ActionType[] = [];
  if (shouldLike) activeActions.push('like');
  if (shouldComment) activeActions.push('comment');
  if (shouldRepost) activeActions.push('repost');
  if (shouldFollow) activeActions.push('follow');
  if (shouldSave) activeActions.push('save');
  if (shouldInspectCreator) activeActions.push('creator');

  // Randomize action order to prevent fingerprintable sequence
  const actionOrder = shuffle(activeActions, random);

  return {
    shouldLike,
    shouldComment,
    shouldCommentLike,
    shouldRepost,
    shouldFollow,
    shouldSave,
    shouldInspectCreator,
    actionOrder,
  };
}

export type ExtendedActionType =
  | ActionType
  | 'post_like'
  | 'post_comments_peek'
  | 'carousel_swipe'
  | 'story_pause'
  | 'story_view'
  | 'explore_item_view'
  | 'profile_view'
  | 'notifications_peek'
  | 'search_probe';

export function updateFatigueAfterAction(
  currentFatigue: number,
  action: ExtendedActionType,
): number {
  switch (action) {
    case 'like':
    case 'post_like':
      return currentFatigue + 1;
    case 'comment':
    case 'post_comments_peek':
      return currentFatigue + 2;
    case 'repost':
      return currentFatigue + 2;
    case 'follow':
      return currentFatigue + 3;
    case 'save':
      return currentFatigue + 1.5;
    case 'carousel_swipe':
    case 'story_pause':
    case 'profile_view':
      return currentFatigue + 0.5;
    case 'story_view':
    case 'explore_item_view':
    case 'notifications_peek':
      return currentFatigue + 0.25;
    case 'search_probe':
      return currentFatigue + 1.0;
    default:
      return currentFatigue + 1;
  }
}

/**
 * Centralized action registration (W1/W3):
 * Updates fatigue counter, lastLikedTimestamp, and emits structured [Action] log line.
 */
export function registerAction(
  state: DirectorState,
  action: ExtendedActionType,
  options: {
    episode?: string;
    target?: string;
    prob?: number;
    roll?: number;
    log?: (level: 'info' | 'debug', message: string) => void;
  } = {},
): number {
  state.actionFatigueCounter = updateFatigueAfterAction(state.actionFatigueCounter ?? 0, action);
  if (action === 'like' || action === 'post_like') {
    state.lastLikedTimestamp = Date.now();
  }
  if (options.log) {
    const ep = options.episode ?? state.currentSurface ?? 'unknown';
    const tgt = options.target ?? 'general';
    const pStr = options.prob !== undefined ? ` p=${options.prob.toFixed(2)}` : '';
    const rStr = options.roll !== undefined ? ` roll=${options.roll.toFixed(2)}` : '';
    options.log(
      'info',
      `[Action] ep=${ep} act=${action} target=${tgt}${pStr}${rStr} -> YES (fatigue=${state.actionFatigueCounter.toFixed(1)})`,
    );
  }
  return state.actionFatigueCounter;
}


