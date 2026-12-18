import { profilesToSelectors } from '../../shared/profile-utils';
import type { TestStandApi } from '../../preload/index.js';
import type { AppSnapshot, MediaQueueItem, RunConfig, SystemRecapData } from '../../shared/types';

const previewConfig: RunConfig = {
  scenario: 'master-pipeline',
  operationMode: 'warmup-publish',
  profileMode: 'rotate-all',
  activeProfileId: 'wexblood3',
  localMainProfileId: '_manavoid__',
  bundleId: 'com.burbn.instagram',
  cycles: 10,
  delayMinMs: 1_000,
  delayMaxMs: 3_000,
  clickProbability: 0,
  maxAllowlistClicks: 0,
  sequentialAccountMode: true,
  sessionTimeoutMinutes: 30,
  sessionJitterSeconds: 60,
  testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
  seed: 1_753_790_400,
  allowedClickSelectors: [
    '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]',
    '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "repost-button" AND visible == 1`]',
    '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "send-button" AND visible == 1`]',
  ],
  profileSwitcherSelector: '~user-switch-title-button',
  profileSelectors: profilesToSelectors(['wexblood3', 'wexbloodsoftware', 'wexbloood322']),
  manageAppium: true,
  mediaPath: '',
  mediaSeederBundleId: 'com.himaksim.MediaSeeder',
  mediaOpenPickerSelector: '~create',
  mediaPreviewSelector: '~share-sheet-share-button',
  useExistingPhotoLibraryMedia: true,
  enableLiveInteractions: false,
  enableShareConfirm: false,
  publishConfirmed: false,
  validationSessionSeconds: 0,
};

const previewDay = new Date().toLocaleDateString('sv-SE');

const previewSnapshot: AppSnapshot = {
  engineState: 'idle',
  activeRunId: null,
  currentStage: 'idle',
  currentAction: 'Ожидание запуска',
  currentActionStartedAt: null,
  currentActionTotalSeconds: null,
  runStartedAt: null,
  sessionState: {
    profileId: 'wexblood3',
    date: previewDay,
    warmupSecondsAccumulated: 940,
    warmupTargetSeconds: 1_500,
    publishDoneToday: false,
    plannedPublishMinute: null,
    lastActionTimestamp: new Date().toISOString(),
    sessionInterrupted: true,
    dailyCounters: {
      likesCount: 12,
      repostsCount: 2,
      commentsOpenedCount: 5,
      searchesDoneCount: 4,
      videosPublishedCount: 1,
    },
    actionHistoryLog: [],
  },
  sessionStates: [
    {
      profileId: 'wexblood3',
      date: previewDay,
      warmupSecondsAccumulated: 940,
      warmupTargetSeconds: 1_500,
      publishDoneToday: false,
      plannedPublishMinute: null,
      lastActionTimestamp: new Date().toISOString(),
      sessionInterrupted: true,
      dailyCounters: {
        likesCount: 12,
        repostsCount: 2,
        commentsOpenedCount: 5,
        searchesDoneCount: 4,
        videosPublishedCount: 1,
      },
      actionHistoryLog: [],
      localWarmupPlan: { mode: 'warmup-publish', tier: 'healthy', targetSeconds: 1_500 },
      kpdMetrics: {
        score: 84, tier: 'healthy', nicheAffinityScore: 90, publishDisciplineScore: 80,
        warmupDepthScore: 78, freshnessScore: 90, p1Ratio: 0.6, p1Count: 12,
        totalScannedCount: 20, recoveryModeActive: false, recommendation: '',
      },
    },
    {
      profileId: 'wexbloodsoftware',
      date: previewDay,
      warmupSecondsAccumulated: 0,
      warmupTargetSeconds: 1_800,
      publishDoneToday: true,
      plannedPublishMinute: 42,
      lastActionTimestamp: new Date().toISOString(),
      sessionInterrupted: false,
      dailyCounters: {
        likesCount: 7,
        repostsCount: 1,
        commentsOpenedCount: 3,
        searchesDoneCount: 2,
        videosPublishedCount: 1,
      },
      actionHistoryLog: [],
    },
  ],
  externalIp: '192.168.1.106',
  externalIpMessage: 'IP подтвержден: 192.168.1.106',
  interactionMode: 'live-engagement',
  wda: {
    reachable: true,
    ready: true,
    message: 'WebDriverAgent is ready to accept commands',
    version: '16.0.1',
    iosVersion: '15.8.5',
    deviceName: 'iphone',
  },
  appium: {
    reachable: true,
    ready: true,
    message: 'Appium is ready',
    version: '3.6.0',
  },
  stats: { total: 12, passed: 10, failed: 1, stopped: 1 },
  genericExecutionSuccessCount: 2,
  recentRuns: [
    {
      id: 'preview-1',
      scenario: 'connection',
      status: 'passed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 3_200,
      steps: 1,
      seed: previewConfig.seed,
    },
  ],
  logs: [
    {
      id: 'preview-log-1',
      timestamp: new Date().toISOString(),
      level: 'info',
      source: 'engine',
      message: 'Connection smoke passed; viewport 414x736',
    },
  ],
  mediaPreflight: [],
  plannedAction: null,
  actionQueue: [],
  activeCheckpoint: null,
};

const previewQueue: MediaQueueItem[] = [
  {
    name: 'reel-demo-01.mp4',
    path: 'C:\\Users\\hi Maxim\\Desktop\\traficAutomationSoftware\\video-queue\\reel-demo-01.mp4',
    sizeBytes: 18_430_000,
    modifiedAt: new Date().toISOString(),
    status: 'queued',
  },
];

const previewRecap: SystemRecapData = {
  timestamp: new Date().toISOString(),
  device: {
    udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    model: 'iPhone 7 Plus',
    iosVersion: '15.8.5',
    wdaReady: true,
    wdaMessage: 'WebDriverAgent is ready to accept commands',
    appiumReady: true,
    externalIp: '192.168.1.106',
  },
  queue: {
    totalVideosCount: 1,
    availablePaths: ['video-queue/reel-demo-01.mp4'],
  },
  accounts: [],
  summary: {
    totalAccounts: 0,
    healthyAccountsCount: 0,
    degradedAccountsCount: 0,
    publishedTodayCount: 0,
    readyToPublishCount: 0,
  },
};

export function installPreviewApi(): void {
  if ('testStand' in window || navigator.userAgent.includes('Electron')) return;

  let settings = structuredClone(previewConfig);
  let state = structuredClone(previewSnapshot);
  const listeners = new Set<Parameters<TestStandApi['onEvent']>[0]>();
  const emitSnapshot = (): void => {
    const snapshot = structuredClone(state);
    for (const listener of listeners) listener({ type: 'snapshot', snapshot });
  };
  const api: TestStandApi = {
    snapshot: async () => structuredClone(state),
    refresh: async () => structuredClone(state),
    checkDevice: async () => structuredClone(state),
    healthCheck: async () => structuredClone(state),
    getRecap: async () => structuredClone(state.recap ?? previewRecap),
    getRecentDuplicateGateAudits: async () => [],
    discoverAccounts: async () => ['wexbloodsoftware', 'wexbloood322', 'wexblood3'],
    analyzeAccountsReach: async () => ({
      analyzedAt: new Date().toISOString(),
      totalAccounts: 3,
      underperformingCount: 2,
      averagePerformanceScore: 64,
      accounts: [
        {
          profileId: 'wexbloood322',
          totalPostsCount: 1,
          publishedViaStandCount: 1,
          totalViews: 420,
          avgViews: 420,
          totalLikes: 28,
          avgLikes: 28,
          totalComments: 3,
          engagementRatePercent: 7.38,
          reachGrowthPercent: 62.5,
          performanceScorePercent: 48,
          needsBoost: true,
          boostReason: 'Мало видео (1 шт) и охваты ниже среднего — требуется усиленный разгон 1.5x',
          queuePriorityRank: 1,
          recommendedWarmupMultiplier: 1.5,
          lastAnalyzedAt: new Date().toISOString(),
        },
        {
          profileId: 'wexblood3',
          totalPostsCount: 2,
          publishedViaStandCount: 2,
          totalViews: 980,
          avgViews: 490,
          totalLikes: 64,
          avgLikes: 32,
          totalComments: 6,
          engagementRatePercent: 7.14,
          reachGrowthPercent: 73.0,
          performanceScorePercent: 58,
          needsBoost: true,
          boostReason: 'Охваты ниже нормы — требуется ускоренный прогрев 1.35x',
          queuePriorityRank: 2,
          recommendedWarmupMultiplier: 1.35,
          lastAnalyzedAt: new Date().toISOString(),
        },
        {
          profileId: 'wexbloodsoftware',
          totalPostsCount: 6,
          publishedViaStandCount: 4,
          totalViews: 4850,
          avgViews: 808,
          totalLikes: 312,
          avgLikes: 52,
          totalComments: 34,
          engagementRatePercent: 7.13,
          reachGrowthPercent: 120.5,
          performanceScorePercent: 86,
          needsBoost: false,
          queuePriorityRank: 3,
          recommendedWarmupMultiplier: 1.0,
          lastAnalyzedAt: new Date().toISOString(),
        },
      ],
      prioritizedQueueOrder: ['wexbloood322', 'wexblood3', 'wexbloodsoftware'],
    }),
    beginNewQaRun: async () => {
      state = {
        ...state,
        engineState: 'idle',
        activeRunId: null,
        currentStage: 'idle',
        currentAction: 'Новый QA-прогон подготовлен',
        sessionState: state.sessionState ? {
          ...state.sessionState,
          warmupSecondsAccumulated: 0,
          publishDoneToday: false,
          sessionInterrupted: false,
          dailyCounters: {
            likesCount: 0,
            repostsCount: 0,
            commentsOpenedCount: 0,
            searchesDoneCount: 0,
            videosPublishedCount: 0,
          },
          actionHistoryLog: [],
        } : null,
        sessionStates: state.sessionStates.map(item => ({
          ...item,
          warmupSecondsAccumulated: 0,
          publishDoneToday: false,
          sessionInterrupted: false,
          dailyCounters: {
            likesCount: 0,
            repostsCount: 0,
            commentsOpenedCount: 0,
            searchesDoneCount: 0,
            videosPublishedCount: 0,
          },
          actionHistoryLog: [],
        })),
      };
      emitSnapshot();
      return structuredClone(state);
    },
    setProfileVpnServer: async (profileId: string, server: string) => {
      state = {
        ...state,
        sessionStates: state.sessionStates.map(item =>
          item.profileId.toLowerCase() === profileId.toLowerCase()
            ? { ...item, assignedVpnServer: server }
            : item,
        ),
        sessionState: state.sessionState?.profileId.toLowerCase() === profileId.toLowerCase()
          ? { ...state.sessionState, assignedVpnServer: server }
          : state.sessionState,
      };
      emitSnapshot();
      return structuredClone(state);
    },
    getSettings: async () => structuredClone(settings),
    saveSettings: async config => {
      settings = structuredClone(config);
      return structuredClone(settings);
    },
    startRun: async () => {
      const now = new Date().toISOString();
      state = {
        ...state,
        engineState: 'running',
        activeRunId: 'preview-run',
        currentStage: 'warmup',
        currentAction: 'Preview: проверка UI без команд устройству',
        currentActionStartedAt: now,
        currentActionTotalSeconds: 15,
        runStartedAt: now,
      };
      emitSnapshot();
      return { runId: 'preview-run' };
    },
    stopRun: async () => {
      state = {
        ...state,
        engineState: 'idle',
        activeRunId: null,
        currentStage: 'paused',
        currentAction: 'Preview-сессия остановлена',
        currentActionStartedAt: null,
        currentActionTotalSeconds: null,
      };
      emitSnapshot();
    },
    runIsolatedDispatchTest: async () => { throw new Error('Isolated dispatcher is unavailable in preview mode'); },
    runGenericWdaTest: async () => { throw new Error('Generic WDA runner is unavailable in preview mode'); },
    runGenericEventTest: async () => { throw new Error('Generic event executor is unavailable in preview mode'); },
    chooseVideo: async () => 'C:\\test-media\\sample.mp4',
    getMediaQueue: async () => structuredClone(previewQueue),
    getMediaQueueDirectory: async () => 'C:\\Users\\hi Maxim\\Desktop\\traficAutomationSoftware\\video-queue',
    openMediaQueueDirectory: async () => undefined,
    getScreenStreamStatus: async () => ({
      running: true,
      connected: true,
      port: 8199,
      fps: 1.2,
      streamUrl: 'http://127.0.0.1:8199/stream.mjpeg',
      frameUrl: 'http://127.0.0.1:8199/frame.jpg',
      deviceName: 'iPhone 7 Plus (Preview)',
    }),
    toggleScreenStream: async (enabled: boolean) => ({
      running: enabled,
      connected: enabled,
      port: 8199,
      fps: enabled ? 1.2 : 0,
      streamUrl: 'http://127.0.0.1:8199/stream.mjpeg',
      frameUrl: 'http://127.0.0.1:8199/frame.jpg',
      deviceName: 'iPhone 7 Plus (Preview)',
    }),
    getScreenFrame: async () => null,
    tapScreen: async (_x: number, _y: number) => ({ success: true, message: `Тап (${_x}, ${_y})` }),
    swipeScreen: async () => ({ success: true, message: 'Свайп' }),
    pressHomeScreen: async () => ({ success: true, message: 'Кнопка Домой' }),
    onEvent: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  Object.defineProperty(window, 'testStand', {
    value: api,
    configurable: false,
    writable: false,
  });
}
