export type ScenarioKind =
  | 'connection'
  | 'master-pipeline'
  | 'instagram-feed'
  | 'account-switcher'
  | 'media-publish';

export type OperationMode = 'pure-warmup' | 'warmup-publish';
export type ProfileMode = 'single' | 'rotate-all';
export const PURE_WARMUP_TARGET_SECONDS = 30 * 60;
export type ExecutionStage =
  | 'idle'
  | 'connecting'
  | 'warmup'
  | 'publishing'
  | 'switching-profile'
  | 'paused'
  | 'complete'
  | 'running'
  | 'resurrecting';

export interface DailyCounters {
  likesCount: number;
  followsCount?: number;
  repostsCount: number;
  commentsOpenedCount: number;
  searchesDoneCount: number;
  videosPublishedCount: number;
}

export type TrackedAction =
  | 'LIKE'
  | 'REPOST'
  | 'COMMENTS_OPENED'
  | 'SEARCH'
  | 'SAVE'
  | 'STORY_VIEW'
  | 'CREATOR_INSPECT'
  | 'SHARE_LINK'
  | 'AUDIO_INSPECT'
  | 'PUBLISH'
  | 'GENERIC_ACTION'
  | 'WATCHDOG_RECOVERY'
  | 'HOME_SCROLL'
  | 'POST_LIKE'
  | 'CAROUSEL_SWIPE'
  | 'EXPLORE_BROWSE'
  | 'NOTIF_CHECK'
  | 'IDLE_BREAK'
  | 'AD_SKIPPED'
  | 'NICHE_SEARCH'
  | 'FOLLOW';

export interface ActionHistoryEntry {
  timestamp: string;
  action: TrackedAction;
  targetId: string | null;
  eventId?: string;
}

export interface SessionRunArchive {
  runSequence: number;
  date: string;
  completedAt: string;
  warmupSecondsAccumulated: number;
  warmupTargetSeconds: number;
  publishDone: boolean;
  dailyCounters: DailyCounters;
}

export interface VisitRecord {
  visitIndex: number;
  startedAt: string;
  endedAt: string;
  plannedMinutes: number;
  actualMinutes: number;
  warmupDeltaSeconds: number;
  exitIp?: string | null;
  vpnServer?: string | null;
  endReason:
    | 'visit-budget-reached'
    | 'daily-target-completed'
    | 'publish-completed'
    | 'interrupted'
    | 'quarantined';
}

export interface AccountMemorySessionSummary {
  endedAt: string;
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
  p1Ratio: number;
  loadScore: number;
}

export interface AccountMemoryState {
  totalWarmupSeconds: number;
  totalWallClockSeconds: number;
  totalVideosPublished: number;
  totalSessionsCount: number;
  totalLikes: number;
  totalFollows: number;
  totalReposts: number;
  totalCommentsOpened: number;
  totalSearches: number;
  firstSeenAt: string;
  lastActiveAt: string;
  lastDeviceModel?: string;
  lastSession?: AccountMemorySessionSummary;
  recentSessions: AccountMemorySessionSummary[];
  lastCompactedAt?: string;
}

export interface SessionState {
  profileId: string;
  date: string;
  warmupSecondsAccumulated: number;
  warmupTargetSeconds: number;
  publishDoneToday: boolean;
  plannedPublishMinute: number | null;
  lastActionTimestamp: string;
  sessionInterrupted: boolean;
  dailyCounters: DailyCounters;
  actionHistoryLog: ActionHistoryEntry[];
  runSequence?: number;
  runStartedAt?: string;
  previousRuns?: SessionRunArchive[];
  totalLifetimeWarmupSeconds?: number;
  lastWarmupFinishedAt?: string;
  lastPublishedAt?: string | null;
  lastPublishedAsset?: string | null;
  assignedVpnServer?: string | null;
  kpdMetrics?: AccountKpdMetrics;
  inspectedTiersHistory?: string[];
  healingMetrics?: SelfHealingTelemetry;
  reachMetrics?: AccountReachMetrics;
  quarantined?: boolean;
  quarantineReason?: string;
  quarantineExpiresAt?: string;
  lastRestrictionDetected?: string;
  lastSafeLandingAt?: string;
  /** Multi-visit history for today's schedule (Part A) */
  visits?: VisitRecord[];
  lastVisitFinishedAt?: string | null;
  lastVisitLengthMin?: number | null;
  nextEligibleAt?: string | null;
  localWarmupPlan?: {
    mode: OperationMode;
    tier: AccountKpdTier | 'insufficient-data';
    targetSeconds: number;
    publishThresholdRatio?: number;
    loadScore?: number;
    reason?: string;
    generatedAt?: string;
  };
  localWarmupBreak?: { startedAt: string; endsAt: string };
  localPublishFailuresToday?: number;
  accountMemory?: AccountMemoryState;
}

export interface SelfHealingTelemetry {
  totalMisclicksDetected: number;
  healedWithoutRestart: number;
  forcedRestarts: number;
  avgHealingDurationMs: number;
  lastRecoveredScreen?: string;
  screenEncounterCounts?: Record<string, number>;
}

export interface AccountReachMetrics {
  profileId: string;
  totalPostsCount: number; // Общее количество видео/публикаций на аккаунте
  publishedViaStandCount: number; // Опубликовано через софт
  totalViews: number; // Суммарные просмотры видео
  avgViews: number; // Средние просмотры на 1 видео
  totalLikes: number; // Суммарные лайки
  avgLikes: number; // Средние лайки на 1 видео
  totalComments: number; // Суммарные комментарии
  engagementRatePercent: number; // Коэффициент вовлеченности (ER) в %
  reachGrowthPercent: number; // Относительный индекс охвата в %
  performanceScorePercent: number; // Итоговый процент эффективности аккаунта (0 - 100%)
  needsBoost: boolean; // Флаг: отстает ли по видео или охватам
  boostReason?: string; // Причина приоритетного разгона
  queuePriorityRank: number; // Место в очереди (1 = наивысший приоритет)
  recommendedWarmupMultiplier: number; // Множитель времени и усердия прогрева (1.35x - 1.5x)
  lastAnalyzedAt: string;
  shadowbanRisk?: boolean;
  shadowbanReason?: string;
}

export interface AccountsReachAnalysisResult {
  analyzedAt: string;
  totalAccounts: number;
  underperformingCount: number;
  averagePerformanceScore: number;
  accounts: AccountReachMetrics[];
  prioritizedQueueOrder: string[];
}

export type AccountKpdTier = 'healthy' | 'moderate' | 'degraded';

export interface AccountKpdMetrics {
  score: number; // 0 - 100
  tier: AccountKpdTier;
  nicheAffinityScore: number; // 0 - 100
  publishDisciplineScore: number; // 0 - 100
  warmupDepthScore: number; // 0 - 100
  freshnessScore: number; // 0 - 100
  p1Ratio: number; // 0.0 - 1.0
  p1Count: number;
  totalScannedCount: number;
  recoveryModeActive: boolean;
  recommendation: string;
}

export interface AccountVideoMetric {
  videoIndex: number; // 1 (oldest of last 5) .. 5 (newest)
  views: number;
  likes: number;
  comments: number;
  engagementRatePercent: number;
  publishedAt?: string;
  assetName?: string;
  velocityTrend: 'rocket' | 'up' | 'flat' | 'down';
}

export interface AccountTrajectoryData {
  profileId: string;
  currentAvgViews: number;
  previousAvgViews: number | null;
  viewsDeltaPercent: number; // e.g. +24% or -15%
  currentErPercent: number;
  previousErPercent: number | null;
  erDeltaPercent: number;
  trajectoryState: 'viral_breakout' | 'steady_growth' | 'plateau' | 'decay' | 'shadowban_risk';
  trajectoryBadge: string;
  recommendations: string[];
  warmupMultiplier: number;
  recentVideos: AccountVideoMetric[];
}

export interface SoftwareDiagnosticReport {
  timestamp: string;
  healthScorePercent: number;
  errorsDetectedCount: number;
  stallsDetectedCount: number;
  misclicksDetectedCount: number;
  identifiedIssues: string[];
  softwareFixes: string[];
  warmupOptimizations: string[];
}

export interface AccountRecapItem {
  profileId: string;
  assignedVpnServer: string;
  kpd: AccountKpdMetrics;
  reachMetrics?: AccountReachMetrics;
  trajectory?: AccountTrajectoryData;
  recentVideos?: AccountVideoMetric[];
  warmupMinutesAccumulated: number;
  warmupTargetMinutes: number;
  warmupPercent: number;
  publishDoneToday: boolean;
  totalPublishedLifetime: number;
  lastPublishedAt: string | null;
  lastPublishedAsset: string | null;
  cooldownRemainingMs: number;
  cooldownRemainingText: string;
  isCooldownActive: boolean;
  nextEligibleVideo: string | null;
  statusLabel: string;
}

export interface SystemRecapData {
  timestamp: string;
  device: {
    udid: string;
    model: string;
    iosVersion: string;
    wdaReady: boolean;
    wdaMessage: string;
    appiumReady: boolean;
    externalIp: string | null;
  };
  queue: {
    totalVideosCount: number;
    availablePaths: string[];
  };
  accounts: AccountRecapItem[];
  diagnostics?: SoftwareDiagnosticReport;
  infographicPath?: string;
  summary: {
    totalAccounts: number;
    healthyAccountsCount: number;
    degradedAccountsCount: number;
    publishedTodayCount: number;
    readyToPublishCount: number;
  };
}

export interface EnduranceRuntimeConfig {
  searchQueries: string[];
  searchProbability: number;
  likeProbability: number;
  repostProbability: number;
  commentModalProbability: number;
  viewDurationRangeSec: [number, number];
  interactionMode: 'validate-only' | 'live-engagement';
}

export type GenericUiCommand = 'click' | 'input' | 'swipe';
export type GenericUiVerificationMode =
  | 'attribute-equals'
  | 'attribute-changed'
  | 'element-hidden'
  | 'page-source-changed';

export interface GenericUiVerification {
  mode: GenericUiVerificationMode;
  selector?: string;
  attribute?: 'value' | 'label' | 'name' | 'visible';
  expected?: string;
  timeoutMs: number;
}

export interface GenericUiActionConfig {
  selector: string;
  command: GenericUiCommand;
  inputValue?: string;
  swipe?: {
    startXRatio: number;
    startYRatio: number;
    endXRatio: number;
    endYRatio: number;
    durationMs: number;
  };
  verification: GenericUiVerification;
  counter?: keyof DailyCounters;
}

export interface GenericUiDriverConfig {
  enabled: boolean;
  fixtureMode: true;
  bundleId: string;
  actionSequence: string[];
  actions: Record<string, GenericUiActionConfig>;
}

export interface GenericUiActionResult {
  actionId: string;
  selector: string;
  command: GenericUiCommand;
  verified: boolean;
  beforeValue: string | null;
  afterValue: string | null;
  screenshots: string[];
}

export interface GenericUiRunReport {
  passed: boolean;
  bundleId: string;
  profileId: string;
  actions: GenericUiActionResult[];
  counters: DailyCounters;
  artifactsDirectory: string;
}

export type GenericEventActionProtocol = 'touch-event' | 'input-event' | 'swipe-event' | 'confirm-chain';
export type GenericEventVerificationProtocol =
  | 'attribute-check'
  | 'attribute-changed'
  | 'visibility-hidden'
  | 'tree-changed';

export interface GenericEventSelectorConfig {
  selector: string;
  description?: string;
}

export interface GenericEventVerificationConfig {
  protocol: GenericEventVerificationProtocol;
  selectorId?: string;
  attribute?: 'value' | 'label' | 'name' | 'visible' | 'selected';
  expected?: string;
  timeoutMs: number;
}

export interface GenericEventActionConfig {
  id: string;
  selectorId: string;
  action: GenericEventActionProtocol;
  inputValue?: string;
  pauseBeforeMs?: number;
  pauseAfterMs?: number;
  swipe?: {
    startXRatio: number;
    startYRatio: number;
    endXRatio: number;
    endYRatio: number;
    durationMs: number;
  };
  verification: GenericEventVerificationConfig;
}

export interface GenericEventExecutorConfig {
  enabled: boolean;
  targetPackageId: string;
  warmup: {
    cycles: number;
    hooks: string[];
  };
  selectors: Record<string, GenericEventSelectorConfig>;
  hooks: Record<string, GenericEventActionConfig>;
}

export interface GenericEventActionResult {
  hookId: string;
  actionId: string;
  selectorId: string;
  selector: string;
  protocol: GenericEventActionProtocol;
  verified: boolean;
  beforeValue: string | null;
  afterValue: string | null;
  screenshots: string[];
}

export interface GenericEventRunReport {
  passed: boolean;
  targetPackageId: string;
  executionSuccessCount: number;
  actions: GenericEventActionResult[];
  artifactsDirectory: string;
}

export type EngineState =
  | 'idle'
  | 'connecting'
  | 'running'
  | 'stopping'
  | 'failed';

export interface RunConfig {
  scenario: ScenarioKind;
  operationMode: OperationMode;
  profileMode: ProfileMode;
  localMainProfileId?: string;
  activeProfileId: string;
  bundleId: string;
  cycles: number;
  delayMinMs: number;
  delayMaxMs: number;
  clickProbability: number;
  maxAllowlistClicks: number;
  sequentialAccountMode: boolean;
  sessionTimeoutMinutes: number;
  sessionJitterSeconds: number;
  testKeywords: string[];
  seed: number;
  allowedClickSelectors: string[];
  profileSwitcherSelector: string;
  profileSelectors: string[];
  manageAppium: boolean;
  mediaPath: string;
  /** Owner-selected publication inventory. Omitted means the complete Photos library. */
  photosInventoryScope?: { kind: 'full-library' } | { kind: 'recent-videos'; count: number } | { kind: 'album'; localIdentifier: string; title: string };
  /** Independent publication inventory for each physical device. */
  iphonePhotosInventoryScope?: RunConfig['photosInventoryScope'];
  ipadPhotosInventoryScope?: RunConfig['photosInventoryScope'];
  mediaSeederBundleId: string;
  mediaOpenPickerSelector: string;
  mediaPreviewSelector: string;
  useExistingPhotoLibraryMedia: boolean;
  enableLiveInteractions: boolean;
  enableShareConfirm: boolean;
  publishConfirmed: boolean;
  /** One-shot QA override. Zero keeps the normal daily schedule. */
  validationSessionSeconds: number;
  devicePasscode?: string;
  nicheSearchWindowSize?: number;
  /** Niche search fires after this many reels in a row without Priority #1 content. */
  searchTriggerAfterNonPriority1?: number;
  /** Hard cap of follow taps per run (account-health: unfollow/spam protection). */
  maxFollowsPerRun?: number;
  /** Hard cap of repost taps per run (misclick guard: sheet flapping). */
  maxRepostsPerRun?: number;
  enableCommentLiking?: boolean;
  priority1LikeProb?: number;
  priority1CommentProb?: number;
  priority1RepostProb?: number;
  priority1FollowProb?: number;
  priority1CommentLikeProb?: number;
  profileVpnServers?: Record<string, string>;
  enableAirplaneModeIpRotation?: boolean;
  /**
   * Dedicated Instagram account used ONLY as a staging ground for VPN
   * rotation. Before switching to the next managed account the runner
   * connects to this account, rotates the VPN there, and only then switches
   * to the real target — so the target never sits on a foreign IP.
   */
  vpnSwapProfileId?: string;
  /** Dedicated VPN swap account on iPhone */
  iphoneVpnSwapProfileId?: string;
  /** Dedicated VPN swap account on iPad */
  ipadVpnSwapProfileId?: string;
  /** Target device model: iPhone 7 Plus, iPad (5th generation), or both simultaneously. */
  deviceModel?: 'iphone-7-plus' | 'ipad-5th-gen' | 'both-devices';
  /** Selected local USB iPhone device profile in the standalone laptop edition. */
  localDeviceTarget?: 'iphone-11-pro-max' | 'iphone-7-plus';
  /** Per-device saved local iPhone account & mode preferences so switching phones preserves state. */
  localDeviceConfigs?: Partial<Record<'iphone-11-pro-max' | 'iphone-7-plus', {
    activeProfileId?: string;
    profileSelectors?: string[];
    localMainProfileId?: string;
    operationMode?: OperationMode;
    publishConfirmed?: boolean;
    useExistingPhotoLibraryMedia?: boolean;
  }>>;
  /** Select connected devices automatically when starting through Telegram or the server API. */
  autoSelectDevices?: boolean;
  /** Optional custom device UDID override. */
  deviceUdid?: string;
  /** Optional custom iOS / iPadOS version override. */
  deviceIosVersion?: string;
  /** Optional custom iPhone WDA URL (defaults to http://127.0.0.1:8100) */
  iphoneWdaUrl?: string;
  /** Optional custom iPad WDA URL (defaults to http://192.168.1.39:8100) */
  ipadWdaUrl?: string;
  /** Accounts configured specifically for the iPad */
  ipadProfileSelectors?: string[];
  /** Active account on iPad */
  ipadActiveProfileId?: string;
  /** Independent operation mode for iPhone (pure-warmup or warmup-publish) */
  iphoneOperationMode?: OperationMode;
  /** Independent operation mode for iPad (pure-warmup or warmup-publish) */
  ipadOperationMode?: OperationMode;
  /** Independent publish confirmation flag for iPhone */
  iphonePublishConfirmed?: boolean;
  /** Independent publish confirmation flag for iPad */
  ipadPublishConfirmed?: boolean;
  /** Automatically dim screen brightness to 0% during warmup and lock device on run finish */
  enableIosDeviceEcoMode?: boolean;
  /** Telegram bot token for remote headless management */
  telegramBotToken?: string;
  /** Authorized Telegram chat ID for remote commands */
  telegramAllowedChatId?: string;
  /** Advanced episodic chaotic warmup behavior configuration */
  warmupBehavior?: WarmupBehaviorConfig;
  /** Stochastic multi-visit swap schedule configuration (11-30 min lognormal visits) */
  swapSchedule?: SwapScheduleConfig;
  /** IP rotation backend: on-device CyberGhost UI or server-side FarmGateway */
  vpnBackend?: 'cyberghost-ui' | 'gateway';
}

export interface SwapScheduleConfig {
  enabled?: boolean;
  visitMinMinutes?: number;
  visitMaxMinutes?: number;
  medianExtraMinutes?: number;
  sigma?: number;
  minGapMinutes?: number;
  medianGapMinutes?: number;
  wakeWindowLocal?: {
    start: string;
    end: string;
    jitterMin: number;
  };
  allowOfflineAccountSwitch?: boolean;
}

export interface WarmupBehaviorConfig {
  directorEnabled?: boolean;
  chaos?: number;
  preset?: 'conservative' | 'natural' | 'explorer' | 'custom';
  surfaceWeights?: Partial<Record<string, number>>;
  allowFollowInExplore?: boolean;
  allowNotificationsPeek?: boolean;
  allowDmPeek?: boolean;
  maturityCurveEnabled?: boolean;
  seedMode?: 'per-account' | 'fixed';
  sessionMinutesRange?: [number, number];
  debugForceCoverage?: boolean;
}

export interface ServiceStatus {
  reachable: boolean;
  ready: boolean;
  message: string;
  version?: string;
}

export interface DeviceStatus extends ServiceStatus {
  iosVersion?: string;
  deviceName?: string;
  connectionType?: 'usb' | 'wifi' | 'loopback';
  endpointUrl?: string;
}

export interface RunRecord {
  id: string;
  scenario: ScenarioKind;
  status: 'passed' | 'failed' | 'stopped';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  steps: number;
  seed: number;
  error?: string;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  source: 'engine' | 'appium' | 'wda';
  message: string;
}

export interface MediaPreflightStatus {
  deviceId: string;
  deviceModel: 'iphone-7-plus' | 'ipad-5th-gen' | 'both-devices';
  profileId: string | null;
  stage: 'catalog' | 'photos-inventory' | 'instagram-history' | 'duplicate-check' | 'ready' | 'blocked' | 'failed';
  photosCoverage: 'not-started' | 'in-progress' | 'complete' | 'partial' | 'failed';
  photosProcessed: number;
  photosTotal: number | null;
  photosScope?: { kind: 'full-library' } | { kind: 'recent-videos'; count: number } | { kind: 'album'; localIdentifier: string; title: string };
  availableAlbums?: Array<{ localIdentifier: string; title: string; videoCount: number }>;
  instagramCoverage: 'not-started' | 'in-progress' | 'complete' | 'partial' | 'failed';
  instagramProcessed: number;
  instagramTotal: number | null;
  duplicateVerdict: 'pending' | 'duplicate' | 'clear' | 'unknown' | 'blocked';
  reason: string | null;
  updatedAt: string;
}

/** Safe, bounded view of a persisted Instagram duplicate-gate audit. */
export interface DuplicateGateAuditSummary {
  gateId: string;
  attemptId?: string;
  profileId: string;
  runId: string;
  deviceId: string;
  phase: 'candidate' | 'pre-share';
  verdict: 'duplicate' | 'clear' | 'unknown' | 'blocked';
  algorithmVersion: string;
  reason: string;
  matchedIdentifier?: string;
  recordedAt: string;
  matcher: {
    inventoryCoverage?: string;
    inventoryObservedItems?: number;
    candidateFrames?: number;
    informativeCandidateFrames?: number;
    comparedItems: number;
    matches: number;
    different: number;
    unavailable: number;
    ambiguous: number;
  };
}

export interface AppSnapshot {
  engineState: EngineState;
  activeRunId: string | null;
  currentStage: ExecutionStage;
  currentAction: string;
  currentActionStartedAt: string | null;
  currentActionTotalSeconds: number | null;
  runStartedAt: string | null;
  sessionState: SessionState | null;
  sessionStates: SessionState[];
  externalIp: string | null;
  externalIpMessage: string;
  interactionMode: EnduranceRuntimeConfig['interactionMode'];
  wda: DeviceStatus;
  iphoneStatus?: DeviceStatus;
  ipadStatus?: DeviceStatus;
  appium: ServiceStatus;
  stats: {
    total: number;
    passed: number;
    failed: number;
    stopped: number;
  };
  genericExecutionSuccessCount: number;
  recentRuns: RunRecord[];
  logs: LogEntry[];
  recap?: SystemRecapData;
  reachAnalysis?: AccountsReachAnalysisResult;
  plannedAction?: string | null;
  actionQueue?: string[];
  activeCheckpoint?: SessionCheckpoint | null;
  mediaPreflight: MediaPreflightStatus[];
}

export interface SessionCheckpoint {
  profileId: string;
  stage: ExecutionStage;
  workflow: 'warmup' | 'publishing' | 'switching-profile' | 'idle';
  step: string;
  stepStartedAt: string;
  stepExpiresAt?: string;
  details?: {
    cycleIndex?: number;
    mediaPath?: string;
    caption?: string;
    lastVerifiedScreen?: string;
    plannedPublishAtPcTime?: string;
    actionHistorySnippet?: string[];
  };
  interruptedAt?: string;
}

export interface MediaQueueItem {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  status: 'queued' | 'published';
}

export type EngineEvent =
  | { type: 'snapshot'; snapshot: AppSnapshot }
  | { type: 'log'; entry: LogEntry }
  | { type: 'run-finished'; run: RunRecord };

export interface IsolatedDispatchFlags {
  eventDispatchEnabled: boolean;
  clickProbabilityOverride: number;
  allowMediaDispatchConfirm: boolean;
  autoCommitDispatch: boolean;
}

export interface IsolatedDispatchReport {
  passed: boolean;
  profileId: string;
  dispatched: string[];
  artifacts: string[];
  counters: DailyCounters;
  finalFlags: IsolatedDispatchFlags;
}

export interface ScreenStreamStatus {
  running: boolean;
  connected: boolean;
  port: number;
  fps: number;
  streamUrl: string;
  frameUrl: string;
  deviceName?: string;
  error?: string | null;
}

export interface ScreenInteractionResult {
  success: boolean;
  message?: string;
}


