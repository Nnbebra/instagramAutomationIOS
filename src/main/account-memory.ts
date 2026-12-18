import type {
  AccountMemorySessionSummary,
  AccountMemoryState,
  OperationMode,
  SessionState,
} from '../shared/types.js';

export const MAX_RECENT_MEMORY_SESSIONS = 12;
export const MAX_ACTION_HISTORY_ENTRIES = 60;
export const MAX_VISITS_ENTRIES = 10;
export const MAX_PREVIOUS_RUNS_ENTRIES = 12;
export const MAX_INSPECTED_TIERS_ENTRIES = 30;
export const MAX_APPLIED_EVENT_IDS = 150;

export const LOCAL_WARMUP_MIN_SECONDS = 15 * 60; // 900s
export const LOCAL_WARMUP_MAX_SECONDS = 30 * 60; // 1800s

export interface AccountSessionCommitInput {
  endedAt?: string;
  deviceModel?: string;
  mode: OperationMode;
  targetWarmupSeconds: number;
  actualWarmupSeconds: number;
  wallClockSeconds: number;
  likes: number;
  follows: number;
  reposts: number;
  commentsOpened: number;
  searches: number;
  videosPublished: number;
  p1Ratio?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function nonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

/**
 * Computes a normalized [0..1] session intensity score based on warmup duration,
 * weighted engagement actions (likes, follows, reposts, comments, searches),
 * and whether a video was published.
 */
export function computeSessionLoadScore(input: {
  actualWarmupSeconds: number;
  likes: number;
  follows: number;
  reposts: number;
  commentsOpened: number;
  searches: number;
  videosPublished: number;
}): number {
  const durationRange = Math.max(1, LOCAL_WARMUP_MAX_SECONDS - LOCAL_WARMUP_MIN_SECONDS);
  const durationFactor = clamp01((input.actualWarmupSeconds - LOCAL_WARMUP_MIN_SECONDS) / durationRange);

  // Follows and reposts carry higher trust-load weight than passive likes.
  const weightedActions =
    Math.max(0, input.likes) * 1.0 +
    Math.max(0, input.commentsOpened) * 1.2 +
    Math.max(0, input.searches) * 1.5 +
    Math.max(0, input.reposts) * 2.5 +
    Math.max(0, input.follows) * 3.5;

  // ~26 weighted action points corresponds to a heavy 25-30m session.
  const engagementFactor = clamp01(weightedActions / 26);
  const publishFactor = input.videosPublished > 0 ? 1 : 0;

  return Number(clamp01(durationFactor * 0.45 + engagementFactor * 0.4 + publishFactor * 0.15).toFixed(3));
}

/**
 * Computes effective load score for the NEXT warmup session, taking into account
 * the most recent session (70%) + recent average (30%) + natural cooldown decay
 * if the account rested for >24 hours.
 */
export function computeEffectivePreviousLoadScore(
  memory: AccountMemoryState | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!memory) return null;
  const recent = Array.isArray(memory.recentSessions) ? memory.recentSessions : [];
  const last = memory.lastSession ?? recent.at(-1);
  if (!last) return null;

  const recentTail = recent.slice(-3);
  const tailAvg =
    recentTail.length > 0
      ? recentTail.reduce((sum, item) => sum + clamp01(item.loadScore), 0) / recentTail.length
      : clamp01(last.loadScore);

  let blended = clamp01(last.loadScore) * 0.72 + tailAvg * 0.28;

  const lastEndedMs = Date.parse(last.endedAt || memory.lastActiveAt);
  if (Number.isFinite(lastEndedMs) && nowMs > lastEndedMs) {
    const restHours = (nowMs - lastEndedMs) / (3600 * 1000);
    if (restHours > 24) {
      // Gently decay extreme load scores back toward neutral (0.45) after >24h rest.
      const decayRatio = Math.min(0.6, (restHours - 24) / 72);
      blended = blended * (1 - decayRatio) + 0.45 * decayRatio;
    }
  }

  return Number(clamp01(blended).toFixed(3));
}

/**
 * Bootstraps an AccountMemoryState from existing SessionState history without
 * losing prior warmup time or published video counts.
 */
export function bootstrapAccountMemory(
  state: Partial<SessionState>,
  nowIso: string = new Date().toISOString(),
): AccountMemoryState {
  if (state.accountMemory) {
    const existing = state.accountMemory;
    const recentSessions = Array.isArray(existing.recentSessions)
      ? existing.recentSessions.slice(-MAX_RECENT_MEMORY_SESSIONS)
      : [];
    const totalWarmupSeconds = Math.max(
      nonNegativeInt(existing.totalWarmupSeconds),
      nonNegativeInt(state.totalLifetimeWarmupSeconds),
    );
    const totalWallClockSeconds = Math.max(
      nonNegativeInt(existing.totalWallClockSeconds),
      totalWarmupSeconds,
    );
    return {
      totalWarmupSeconds,
      totalWallClockSeconds,
      totalVideosPublished: nonNegativeInt(existing.totalVideosPublished),
      totalSessionsCount: nonNegativeInt(existing.totalSessionsCount),
      totalLikes: nonNegativeInt(existing.totalLikes),
      totalFollows: nonNegativeInt(existing.totalFollows),
      totalReposts: nonNegativeInt(existing.totalReposts),
      totalCommentsOpened: nonNegativeInt(existing.totalCommentsOpened),
      totalSearches: nonNegativeInt(existing.totalSearches),
      firstSeenAt: existing.firstSeenAt || state.runStartedAt || nowIso,
      lastActiveAt: existing.lastActiveAt || state.lastActionTimestamp || nowIso,
      lastDeviceModel: existing.lastDeviceModel,
      lastSession: existing.lastSession ?? recentSessions.at(-1),
      recentSessions,
      lastCompactedAt: existing.lastCompactedAt,
    };
  }

  const prevRuns = Array.isArray(state.previousRuns) ? state.previousRuns : [];
  let totalWarmup = 0;
  let totalPublished = 0;
  let totalLikes = 0;
  let totalFollows = 0;
  let totalReposts = 0;
  let totalComments = 0;
  let totalSearches = 0;
  const recentSessions: AccountMemorySessionSummary[] = [];

  for (const run of prevRuns) {
    const warmupSec = nonNegativeInt(run.warmupSecondsAccumulated);
    const likes = nonNegativeInt(run.dailyCounters?.likesCount);
    const follows = nonNegativeInt(run.dailyCounters?.followsCount);
    const reposts = nonNegativeInt(run.dailyCounters?.repostsCount);
    const commentsOpened = nonNegativeInt(run.dailyCounters?.commentsOpenedCount);
    const searches = nonNegativeInt(run.dailyCounters?.searchesDoneCount);
    const videosPublished = Math.max(
      nonNegativeInt(run.dailyCounters?.videosPublishedCount),
      run.publishDone ? 1 : 0,
    );

    totalWarmup += warmupSec;
    totalPublished += videosPublished;
    totalLikes += likes;
    totalFollows += follows;
    totalReposts += reposts;
    totalComments += commentsOpened;
    totalSearches += searches;

    if (warmupSec >= 60 || videosPublished > 0) {
      recentSessions.push({
        endedAt: run.completedAt || nowIso,
        mode: videosPublished > 0 ? 'warmup-publish' : 'pure-warmup',
        targetWarmupSeconds: nonNegativeInt(run.warmupTargetSeconds) || LOCAL_WARMUP_MIN_SECONDS,
        actualWarmupSeconds: warmupSec,
        wallClockSeconds: warmupSec,
        likes,
        follows,
        reposts,
        commentsOpened,
        searches,
        videosPublished,
        p1Ratio: 0,
        loadScore: computeSessionLoadScore({
          actualWarmupSeconds: warmupSec,
          likes,
          follows,
          reposts,
          commentsOpened,
          searches,
          videosPublished,
        }),
      });
    }
  }

  const currentWarmup = nonNegativeInt(state.warmupSecondsAccumulated);
  const currentPublished = Math.max(
    nonNegativeInt(state.dailyCounters?.videosPublishedCount),
    state.publishDoneToday ? 1 : 0,
  );
  totalWarmup = Math.max(
    nonNegativeInt(state.totalLifetimeWarmupSeconds),
    totalWarmup + currentWarmup,
  );
  totalPublished += currentPublished;
  totalLikes += nonNegativeInt(state.dailyCounters?.likesCount);
  totalFollows += nonNegativeInt(state.dailyCounters?.followsCount);
  totalReposts += nonNegativeInt(state.dailyCounters?.repostsCount);
  totalComments += nonNegativeInt(state.dailyCounters?.commentsOpenedCount);
  totalSearches += nonNegativeInt(state.dailyCounters?.searchesDoneCount);

  const boundedRecent = recentSessions.slice(-MAX_RECENT_MEMORY_SESSIONS);
  return {
    totalWarmupSeconds: totalWarmup,
    totalWallClockSeconds: totalWarmup,
    totalVideosPublished: totalPublished,
    totalSessionsCount: prevRuns.length + (currentWarmup > 0 || currentPublished > 0 ? 1 : 0),
    totalLikes,
    totalFollows,
    totalReposts,
    totalCommentsOpened: totalComments,
    totalSearches,
    firstSeenAt: prevRuns[0]?.completedAt || state.runStartedAt || state.lastActionTimestamp || nowIso,
    lastActiveAt: state.lastWarmupFinishedAt || state.lastActionTimestamp || nowIso,
    lastSession: boundedRecent.at(-1),
    recentSessions: boundedRecent,
  };
}

/**
 * Commits a completed or interrupted account visit into durable AccountMemoryState,
 * rolling up lifetime aggregates and pruning recentSessions beyond the 12-session window.
 */
export function recordAccountSessionInMemory(
  existing: AccountMemoryState | undefined,
  stateFallback: Partial<SessionState>,
  input: AccountSessionCommitInput,
): AccountMemoryState {
  const endedAt = input.endedAt || new Date().toISOString();
  const base = existing ? bootstrapAccountMemory({ ...stateFallback, accountMemory: existing }, endedAt) : bootstrapAccountMemory(stateFallback, endedAt);

  const actualWarmupSeconds = nonNegativeInt(input.actualWarmupSeconds);
  const wallClockSeconds = Math.max(actualWarmupSeconds, nonNegativeInt(input.wallClockSeconds));
  const likes = nonNegativeInt(input.likes);
  const follows = nonNegativeInt(input.follows);
  const reposts = nonNegativeInt(input.reposts);
  const commentsOpened = nonNegativeInt(input.commentsOpened);
  const searches = nonNegativeInt(input.searches);
  const videosPublished = nonNegativeInt(input.videosPublished);
  const p1Ratio = clamp01(input.p1Ratio ?? 0);

  // Guard: an empty/aborted visit (<60s warmup and no publication) still accounts for
  // wall-clock time spent, but must NOT overwrite lastSession/loadScore or pollute recentSessions.
  if (actualWarmupSeconds < 60 && videosPublished === 0) {
    return {
      ...base,
      totalWarmupSeconds: Math.max(
        base.totalWarmupSeconds + actualWarmupSeconds,
        nonNegativeInt(stateFallback.totalLifetimeWarmupSeconds),
      ),
      totalWallClockSeconds: base.totalWallClockSeconds + wallClockSeconds,
      totalLikes: base.totalLikes + likes,
      totalFollows: base.totalFollows + follows,
      totalReposts: base.totalReposts + reposts,
      totalCommentsOpened: base.totalCommentsOpened + commentsOpened,
      totalSearches: base.totalSearches + searches,
      lastActiveAt: endedAt,
      lastDeviceModel: input.deviceModel ?? base.lastDeviceModel,
    };
  }

  const loadScore = computeSessionLoadScore({
    actualWarmupSeconds,
    likes,
    follows,
    reposts,
    commentsOpened,
    searches,
    videosPublished,
  });

  const summary: AccountMemorySessionSummary = {
    endedAt,
    deviceModel: input.deviceModel,
    mode: input.mode,
    targetWarmupSeconds: nonNegativeInt(input.targetWarmupSeconds),
    actualWarmupSeconds,
    wallClockSeconds,
    likes,
    follows,
    reposts,
    commentsOpened,
    searches,
    videosPublished,
    p1Ratio: Number(p1Ratio.toFixed(3)),
    loadScore,
  };

  const recentSessions = [...base.recentSessions, summary].slice(-MAX_RECENT_MEMORY_SESSIONS);

  return {
    ...base,
    totalWarmupSeconds: Math.max(
      base.totalWarmupSeconds + actualWarmupSeconds,
      nonNegativeInt(stateFallback.totalLifetimeWarmupSeconds),
    ),
    totalWallClockSeconds: base.totalWallClockSeconds + wallClockSeconds,
    totalVideosPublished: base.totalVideosPublished + videosPublished,
    totalSessionsCount: base.totalSessionsCount + 1,
    totalLikes: base.totalLikes + likes,
    totalFollows: base.totalFollows + follows,
    totalReposts: base.totalReposts + reposts,
    totalCommentsOpened: base.totalCommentsOpened + commentsOpened,
    totalSearches: base.totalSearches + searches,
    lastActiveAt: endedAt,
    lastDeviceModel: input.deviceModel ?? base.lastDeviceModel,
    lastSession: summary,
    recentSessions,
  };
}

/**
 * Compacts a single SessionState in place (returns a clean compacted copy) so
 * raw logs and old arrays never bloat session-state.json.
 */
export function compactSessionStateMemory(
  state: SessionState,
  currentDate: string = new Date().toISOString().slice(0, 10),
  nowIso: string = new Date().toISOString(),
): SessionState {
  const memory = bootstrapAccountMemory(state, nowIso);
  memory.recentSessions = memory.recentSessions.slice(-MAX_RECENT_MEMORY_SESSIONS);
  memory.lastCompactedAt = nowIso;

  // Keep only recent raw actions (capped to 60); drop stale previous-day raw logs
  // once the last action is older than 24h (so active/recently-written logs stay intact).
  const lastActionMs = Date.parse(state.lastActionTimestamp || '');
  const nowMs = Date.parse(nowIso);
  const isStaleActionLog = state.date !== currentDate
    && (!Number.isFinite(lastActionMs) || (Number.isFinite(nowMs) && nowMs - lastActionMs > 24 * 3600 * 1000));
  const compactedActions = isStaleActionLog
    ? []
    : Array.isArray(state.actionHistoryLog)
      ? state.actionHistoryLog.slice(-MAX_ACTION_HISTORY_ENTRIES)
      : [];

  return {
    ...state,
    actionHistoryLog: compactedActions,
    previousRuns: Array.isArray(state.previousRuns) ? state.previousRuns.slice(-MAX_PREVIOUS_RUNS_ENTRIES) : [],
    visits: Array.isArray(state.visits) ? state.visits.slice(-MAX_VISITS_ENTRIES) : [],
    inspectedTiersHistory: Array.isArray(state.inspectedTiersHistory)
      ? state.inspectedTiersHistory.slice(-MAX_INSPECTED_TIERS_ENTRIES)
      : [],
    totalLifetimeWarmupSeconds: Math.max(
      nonNegativeInt(state.totalLifetimeWarmupSeconds),
      memory.totalWarmupSeconds,
    ),
    accountMemory: memory,
  };
}

/**
 * Bounds appliedPublicationEventIds to the latest unique MAX_APPLIED_EVENT_IDS entries.
 */
export function compactAppliedEventIds(ids: readonly string[] | undefined): string[] {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const seen = new Set<string>();
  const uniqueTail: string[] = [];
  for (let i = ids.length - 1; i >= 0; i -= 1) {
    const id = ids[i];
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    uniqueTail.push(id);
    if (uniqueTail.length >= MAX_APPLIED_EVENT_IDS) break;
  }
  return uniqueTail.reverse();
}

export function formatDurationCompactRu(totalSeconds: number): string {
  const sec = nonNegativeInt(totalSeconds);
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  if (hours > 0) return `${hours}ч ${minutes}м`;
  if (minutes > 0) return `${minutes}м`;
  return sec > 0 ? '<1м' : '0м';
}
