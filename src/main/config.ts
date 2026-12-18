import { z } from 'zod';
import type { RunConfig } from '../shared/types.js';
import { instagramPresetSelectors, instagramSelectors } from './scenarios/instagram-selectors.js';

const photosInventoryScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('full-library') }).strict(),
  z.object({ kind: z.literal('recent-videos'), count: z.number().int().min(15).max(20) }).strict(),
  z.object({
    kind: z.literal('album'),
    localIdentifier: z.string().trim().min(1).max(255),
    title: z.string().trim().min(1).max(255),
  }).strict(),
]);

export const runConfigSchema = z
  .object({
    scenario: z.enum(['connection', 'master-pipeline', 'instagram-feed', 'account-switcher', 'media-publish']),
    operationMode: z.enum(['pure-warmup', 'warmup-publish']),
    profileMode: z.enum(['single', 'rotate-all']),
    localMainProfileId: z.string().trim().regex(/^(?:|@?[a-zA-Z0-9._]{1,30})$/u).optional(),
    activeProfileId: z.string().trim().max(100),
    bundleId: z.string().trim().max(255),
    cycles: z.number().int().min(1).max(1_000),
    delayMinMs: z.number().int().min(100).max(120_000),
    delayMaxMs: z.number().int().min(100).max(120_000),
    clickProbability: z.number().min(0).max(1),
    maxAllowlistClicks: z.number().int().min(0).max(1),
    sequentialAccountMode: z.boolean(),
    sessionTimeoutMinutes: z.number().int().min(1).max(120),
    sessionJitterSeconds: z.number().int().min(0).max(600),
    testKeywords: z.array(z.string().trim().min(1).max(100)).max(100),
    seed: z.number().int(),
    allowedClickSelectors: z.array(z.string().trim().min(1).max(500)).max(50),
    profileSwitcherSelector: z.string().trim().max(500),
    // Generated localized predicates repeat the handle in several clauses;
    // a valid 30-character username can exceed 500 characters in total.
    profileSelectors: z.array(z.string().trim().min(1).max(768)).max(50),
    manageAppium: z.boolean(),
    mediaPath: z.string().trim().max(1_024),
    photosInventoryScope: photosInventoryScopeSchema.optional(),
    iphonePhotosInventoryScope: photosInventoryScopeSchema.optional(),
    ipadPhotosInventoryScope: photosInventoryScopeSchema.optional(),
    mediaSeederBundleId: z.string().trim().max(255),
    mediaOpenPickerSelector: z.string().trim().max(500),
    mediaPreviewSelector: z.string().trim().max(500),
    useExistingPhotoLibraryMedia: z.boolean(),
    enableLiveInteractions: z.boolean(),
    enableShareConfirm: z.boolean(),
    publishConfirmed: z.boolean(),
    validationSessionSeconds: z.number().int().min(0).max(900),
    devicePasscode: z.string().trim().max(20).optional().default(''),
    nicheSearchWindowSize: z.number().int().min(3).max(30).optional().default(10),
    searchTriggerAfterNonPriority1: z.number().int().min(3).max(50).optional().default(10),
    maxFollowsPerRun: z.number().int().min(0).max(20).optional().default(2),
    maxRepostsPerRun: z.number().int().min(0).max(20).optional().default(2),
    enableCommentLiking: z.boolean().optional().default(true),
    priority1LikeProb: z.number().min(0).max(1).optional().default(0.95),
    priority1CommentProb: z.number().min(0).max(1).optional().default(0.60),
    priority1RepostProb: z.number().min(0).max(1).optional().default(0.40),
    priority1FollowProb: z.number().min(0).max(1).optional().default(0.40),
    priority1CommentLikeProb: z.number().min(0).max(1).optional().default(0.65),
    profileVpnServers: z.record(z.string(), z.string()).optional().default({}),
    vpnSwapProfileId: z.string().trim().max(100).optional().default(''),
    iphoneVpnSwapProfileId: z.string().trim().max(100).optional().default(''),
    ipadVpnSwapProfileId: z.string().trim().max(100).optional().default(''),
    deviceModel: z.enum(['iphone-7-plus', 'ipad-5th-gen', 'both-devices']).optional().default('iphone-7-plus'),
    localDeviceTarget: z.enum(['iphone-11-pro-max', 'iphone-7-plus']).optional().default('iphone-11-pro-max'),
    localDeviceConfigs: z.object({
      'iphone-11-pro-max': z.object({
        activeProfileId: z.string().trim().max(100).optional(),
        profileSelectors: z.array(z.string().trim().min(1).max(768)).max(50).optional(),
        localMainProfileId: z.string().trim().max(100).optional(),
        operationMode: z.enum(['pure-warmup', 'warmup-publish']).optional(),
        publishConfirmed: z.boolean().optional(),
        useExistingPhotoLibraryMedia: z.boolean().optional(),
      }).optional(),
      'iphone-7-plus': z.object({
        activeProfileId: z.string().trim().max(100).optional(),
        profileSelectors: z.array(z.string().trim().min(1).max(768)).max(50).optional(),
        localMainProfileId: z.string().trim().max(100).optional(),
        operationMode: z.enum(['pure-warmup', 'warmup-publish']).optional(),
        publishConfirmed: z.boolean().optional(),
        useExistingPhotoLibraryMedia: z.boolean().optional(),
      }).optional(),
    }).optional().default({}),
    autoSelectDevices: z.boolean().optional().default(true),
    deviceUdid: z.string().trim().optional().default(''),
    deviceIosVersion: z.string().trim().optional().default(''),
    iphoneWdaUrl: z.string().trim().optional().default('http://127.0.0.1:8100'),
    ipadWdaUrl: z.string().trim().optional().default('http://192.168.1.39:8100'),
    ipadProfileSelectors: z.array(z.string()).optional().default([
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), solidmandrill35582"',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), gloomycod13166"',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), pitifullizard86700"',
    ]),
    ipadActiveProfileId: z.string().trim().optional().default('solidmandrill35582'),
    iphoneOperationMode: z.enum(['pure-warmup', 'warmup-publish']).optional().default('pure-warmup'),
    ipadOperationMode: z.enum(['pure-warmup', 'warmup-publish']).optional().default('pure-warmup'),
    iphonePublishConfirmed: z.boolean().optional().default(false),
    ipadPublishConfirmed: z.boolean().optional().default(false),
    enableIosDeviceEcoMode: z.boolean().optional().default(true),
    telegramBotToken: z.string().trim().optional().default(process.env.TELEGRAM_BOT_TOKEN ?? ''),
    telegramAllowedChatId: z.string().trim().optional().default(process.env.TELEGRAM_ALLOWED_CHAT_ID ?? ''),
    warmupBehavior: z
      .object({
        directorEnabled: z.boolean().optional().default(true),
        chaos: z.number().min(0).max(100).optional().default(50),
        preset: z.enum(['conservative', 'natural', 'explorer', 'custom']).optional().default('natural'),
        surfaceWeights: z.record(z.string(), z.number()).optional().default({}),
        allowFollowInExplore: z.boolean().optional().default(false),
        allowNotificationsPeek: z.boolean().optional().default(true),
        allowDmPeek: z.boolean().optional().default(false),
        maturityCurveEnabled: z.boolean().optional().default(true),
        seedMode: z.enum(['per-account', 'fixed']).optional().default('per-account'),
        sessionMinutesRange: z.tuple([z.number(), z.number()]).optional().default([24, 38]),
        debugForceCoverage: z.boolean().optional().default(false),
      })
      .optional()
      .default({
        directorEnabled: true,
        chaos: 50,
        preset: 'natural',
        surfaceWeights: {},
        allowFollowInExplore: false,
        allowNotificationsPeek: true,
        allowDmPeek: false,
        maturityCurveEnabled: true,
        seedMode: 'per-account',
        sessionMinutesRange: [24, 38],
        debugForceCoverage: false,
      }),
    swapSchedule: z
      .object({
        enabled: z.boolean().optional().default(true),
        visitMinMinutes: z.number().min(5).max(60).optional().default(11),
        visitMaxMinutes: z.number().min(10).max(90).optional().default(30),
        medianExtraMinutes: z.number().min(1).max(30).optional().default(6.0),
        sigma: z.number().min(0.1).max(2.0).optional().default(0.55),
        minGapMinutes: z.number().min(5).max(240).optional().default(20),
        medianGapMinutes: z.number().min(15).max(360).optional().default(70),
        wakeWindowLocal: z
          .object({
            start: z.string().optional().default('07:00'),
            end: z.string().optional().default('01:00'),
            jitterMin: z.number().int().min(0).max(120).optional().default(40),
          })
          .optional()
          .default({
            start: '07:00',
            end: '01:00',
            jitterMin: 40,
          }),
        allowOfflineAccountSwitch: z.boolean().optional().default(true),
      })
      .optional()
      .default({
        enabled: true,
        visitMinMinutes: 11,
        visitMaxMinutes: 30,
        medianExtraMinutes: 6.0,
        sigma: 0.55,
        minGapMinutes: 20,
        medianGapMinutes: 70,
        wakeWindowLocal: {
          start: '07:00',
          end: '01:00',
          jitterMin: 40,
        },
        allowOfflineAccountSwitch: true,
      }),
    vpnBackend: z.enum(['cyberghost-ui', 'gateway']).optional().default('cyberghost-ui'),
  })
  .superRefine((config, context) => {
    if (config.delayMinMs > config.delayMaxMs) {
      context.addIssue({
        code: 'custom',
        path: ['delayMaxMs'],
        message: 'Maximum delay must be greater than or equal to minimum delay',
      });
    }

    if (config.scenario !== 'connection' && !config.bundleId) {
      context.addIssue({
        code: 'custom',
        path: ['bundleId'],
        message: 'Bundle ID is required for interactive scenarios',
      });
    }

    if (config.scenario === 'account-switcher' && config.profileSelectors.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['profileSelectors'],
        message: 'At least one target profile selector is required',
      });
    }

    if (config.scenario === 'media-publish' && !config.useExistingPhotoLibraryMedia) {
      for (const [key, value] of [
        ['mediaPath', config.mediaPath],
        ['mediaSeederBundleId', config.mediaSeederBundleId],
        ['mediaOpenPickerSelector', config.mediaOpenPickerSelector],
        ['mediaPreviewSelector', config.mediaPreviewSelector],
      ] as const) {
        if (!value) {
          context.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is required for media scenario`,
          });
        }
      }
    }
  });

export const defaultRunConfig = {
  scenario: 'master-pipeline',
  operationMode: 'pure-warmup',
  profileMode: 'single',
  activeProfileId: 'wexblood007',
  bundleId: 'com.burbn.instagram',
  cycles: 10,
  delayMinMs: 1_000,
  delayMaxMs: 3_000,
  clickProbability: 0,
  maxAllowlistClicks: 0,
  sequentialAccountMode: true,
  sessionTimeoutMinutes: 30,
  sessionJitterSeconds: 300,
  testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
  seed: Math.floor(Date.now() / 1_000),
  allowedClickSelectors: instagramPresetSelectors.allowedClickSelectors,
  profileSwitcherSelector: '~user-switch-title-button',
  profileSelectors: [
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), herangel626" OR name BEGINSWITH "Profile (INSTAGRAM), herangel626" OR name == "herangel626" OR label CONTAINS[c] "herangel626")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), wexblood007" OR name BEGINSWITH "Profile (INSTAGRAM), wexblood007" OR name == "wexblood007" OR label CONTAINS[c] "wexblood007")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), wexbloodsoftware1" OR name BEGINSWITH "Profile (INSTAGRAM), wexbloodsoftware1" OR name == "wexbloodsoftware1" OR label CONTAINS[c] "wexbloodsoftware1")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), ezekiel56335" OR name BEGINSWITH "Profile (INSTAGRAM), ezekiel56335" OR name == "ezekiel56335" OR label CONTAINS[c] "ezekiel56335")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), celestelle40" OR name BEGINSWITH "Profile (INSTAGRAM), celestelle40" OR name == "celestelle40" OR label CONTAINS[c] "celestelle40")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), leah742621" OR name BEGINSWITH "Profile (INSTAGRAM), leah742621" OR name == "leah742621" OR label CONTAINS[c] "leah742621")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), dollface6381" OR name BEGINSWITH "Profile (INSTAGRAM), dollface6381" OR name == "dollface6381" OR label CONTAINS[c] "dollface6381")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), rosyfairy8" OR name BEGINSWITH "Profile (INSTAGRAM), rosyfairy8" OR name == "rosyfairy8" OR label CONTAINS[c] "rosyfairy8")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), softdreamer68" OR name BEGINSWITH "Profile (INSTAGRAM), softdreamer68" OR name == "softdreamer68" OR label CONTAINS[c] "softdreamer68")',
  ],
  manageAppium: true,
  mediaPath: '',
  photosInventoryScope: { kind: 'recent-videos', count: 20 },
  iphonePhotosInventoryScope: { kind: 'recent-videos', count: 20 },
  ipadPhotosInventoryScope: { kind: 'recent-videos', count: 20 },
  mediaSeederBundleId: 'com.himaksim.MediaSeeder',
  mediaOpenPickerSelector: '~create',
  mediaPreviewSelector: '~share-sheet-share-button',
  useExistingPhotoLibraryMedia: true,
  enableLiveInteractions: true,
  enableShareConfirm: false,
  publishConfirmed: false,
  validationSessionSeconds: 0,
  devicePasscode: '',
  nicheSearchWindowSize: 10,
  searchTriggerAfterNonPriority1: 10,
  maxFollowsPerRun: 2,
  enableCommentLiking: true,
  priority1LikeProb: 0.95,
  priority1CommentProb: 0.60,
  priority1RepostProb: 0.40,
  priority1FollowProb: 0.40,
  priority1CommentLikeProb: 0.65,
  profileVpnServers: {},
  enableAirplaneModeIpRotation: false,
  vpnSwapProfileId: '',
  iphoneVpnSwapProfileId: '',
  ipadVpnSwapProfileId: '',
  deviceModel: 'iphone-7-plus',
  localDeviceTarget: 'iphone-11-pro-max',
  localDeviceConfigs: {},
  autoSelectDevices: true,
  deviceUdid: '',
  deviceIosVersion: '',
  iphoneWdaUrl: 'http://127.0.0.1:8100',
  ipadWdaUrl: 'http://127.0.0.1:8101',
  ipadProfileSelectors: [
    '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), solidmandrill35582"',
    '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), gloomycod13166"',
    '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), pitifullizard86700"',
  ],
  ipadActiveProfileId: 'solidmandrill35582',
  iphoneOperationMode: 'pure-warmup',
  ipadOperationMode: 'pure-warmup',
  iphonePublishConfirmed: false,
  ipadPublishConfirmed: false,
  enableIosDeviceEcoMode: true,
  telegramBotToken: '',
  telegramAllowedChatId: '',
  warmupBehavior: {
    directorEnabled: true,
    chaos: 50,
    preset: 'natural',
    surfaceWeights: {},
    allowFollowInExplore: false,
    allowNotificationsPeek: true,
    allowDmPeek: false,
    maturityCurveEnabled: true,
    seedMode: 'per-account',
    sessionMinutesRange: [24, 38],
    debugForceCoverage: false,
  },
  swapSchedule: {
    enabled: true,
    visitMinMinutes: 11,
    visitMaxMinutes: 30,
    medianExtraMinutes: 6.0,
    sigma: 0.55,
    minGapMinutes: 20,
    medianGapMinutes: 70,
    wakeWindowLocal: {
      start: '07:00',
      end: '01:00',
      jitterMin: 40,
    },
    allowOfflineAccountSwitch: true,
  },
  vpnBackend: 'cyberghost-ui',
} as const;

export function normalizeRunConfig(value: Partial<RunConfig> | null): RunConfig {
  const legacyScenario = value?.scenario as string | undefined;
  const scenario = legacyScenario === 'scroll'
    ? 'instagram-feed'
    : legacyScenario === 'media'
      ? 'media-publish'
      : value?.scenario;

  // Safely normalize retired/invalid operation modes to valid production modes.
  // 'test-functions' and legacy test modes migrate directly to 'warmup-publish'.
  const validOperationModes: ReadonlyArray<string> = ['pure-warmup', 'warmup-publish'];
  const rawMode = value?.operationMode as string | undefined;
  let operationMode: RunConfig['operationMode'] = defaultRunConfig.operationMode;
  if (rawMode && validOperationModes.includes(rawMode)) {
    operationMode = rawMode as RunConfig['operationMode'];
  } else if (rawMode && (rawMode.includes('publish') || rawMode.includes('test'))) {
    operationMode = 'warmup-publish';
  }

  const rawIphoneMode = value?.iphoneOperationMode as string | undefined;
  const iphoneOperationMode: RunConfig['operationMode'] =
    rawIphoneMode && validOperationModes.includes(rawIphoneMode)
      ? (rawIphoneMode as RunConfig['operationMode'])
      : operationMode;

  const rawIpadMode = value?.ipadOperationMode as string | undefined;
  const ipadOperationMode: RunConfig['operationMode'] =
    rawIpadMode && validOperationModes.includes(rawIpadMode)
      ? (rawIpadMode as RunConfig['operationMode'])
      : operationMode;

  const allowedClickSelectors = value?.allowedClickSelectors?.map(selector => {
    if (selector.includes('like-button')) return instagramSelectors.reels.like;
    if (selector.includes('repost-button')) return instagramSelectors.reels.repost;
    if (selector.includes('send-button')) return instagramSelectors.reels.send;
    return selector;
  });
  const mediaPreviewSelector = value?.mediaPreviewSelector === '~share-button'
    ? instagramSelectors.publish.share[0]
    : value?.mediaPreviewSelector;

  return runConfigSchema.parse({
    ...defaultRunConfig,
    ...value,
    scenario: scenario ?? defaultRunConfig.scenario,
    operationMode,
    iphoneOperationMode,
    ipadOperationMode,
    iphonePublishConfirmed: value?.iphonePublishConfirmed ?? value?.publishConfirmed ?? defaultRunConfig.iphonePublishConfirmed,
    ipadPublishConfirmed: value?.ipadPublishConfirmed ?? value?.publishConfirmed ?? defaultRunConfig.ipadPublishConfirmed,
    iphoneVpnSwapProfileId: value?.iphoneVpnSwapProfileId ?? value?.vpnSwapProfileId ?? defaultRunConfig.iphoneVpnSwapProfileId,
    ipadVpnSwapProfileId: value?.ipadVpnSwapProfileId ?? defaultRunConfig.ipadVpnSwapProfileId,
    allowedClickSelectors: allowedClickSelectors ?? defaultRunConfig.allowedClickSelectors,
    mediaPreviewSelector: mediaPreviewSelector ?? defaultRunConfig.mediaPreviewSelector,
  }) as RunConfig;
}
