import { EventEmitter } from 'node:events';
import { readLocalWdaForStatus } from './local-iphone-wda.js';
import { filterLocalIphoneDiscoveredAccounts, scopeLocalIphoneRun } from './local-iphone-account-scope.js';
import { getLocalAccountPolicy, getLocalDevicePreset, localIphoneRotationProfiles, normalizeInstagramHandle } from '../shared/local-iphone-profiles.js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolveProjectDataDirectory } from './data-root.js';
import { resolveMediaQueueDirectory } from './media-queue.js';
import { activeLocalWarmupBreak } from './local-warmup-schedule.js';
import { remote } from 'webdriverio';
import type {
  AppSnapshot,
  DeviceStatus,
  EngineState,
  ExecutionStage,
  EnduranceRuntimeConfig,
  GenericEventExecutorConfig,
  GenericEventRunReport,
  GenericUiDriverConfig,
  GenericUiRunReport,
  LogEntry,
  MediaPreflightStatus,
  RunConfig,
  RunRecord,
  SystemRecapData,
  AccountsReachAnalysisResult,
} from '../shared/types.js';
import { AccountReachAnalyzer } from './account-reach-analyzer.js';
import { buildSystemRecap } from './account-recap.js';
import {
  harvestAllAccountsRecap,
  discoverDeviceAccounts,
  discoverDeviceAccountsDetailed,
  WdaDirectClient,
} from './account-recap-harvester.js';
import { RecapDatabase, type DeviceAccountsSyncDiff } from './recap-database.js';
import { directWdaUnlock } from './device-unlock.js';
import { VideoVault } from './video-vault.js';
import { extractProfileFromSelector, profilesToSelectors, selectorsToProfiles } from '../shared/profile-utils.js';
import { AppiumService } from './appium-service.js';
import { WdaRelayService } from './wda-relay-service.js';
import { createSeededRandom } from './random.js';
import { RunStore } from './run-store.js';
import { normalizeRunConfig } from './config.js';
import { runAccountSwitcherScenario } from './scenarios/account-switcher.js';
import { runInstagramFeedScenario } from './scenarios/instagram-feed.js';
import { runMediaPublishScenario } from './scenarios/media-publish.js';
import { prepareStandalonePublication } from './standalone-publication-preflight.js';
import { runSequentialAccountMatrix, shouldRunSequentialMatrix } from './sequential-account-runner.js';
import { MediaHistory } from './media-history.js';
import { getAccountCooldownManager } from './account-cooldown-manager.js';
import { replayPublicationProjectionOutboxBeforeRun } from './publication-projection-outbox.js';
import { runMasterPipeline } from './master-pipeline.js';
import { createPreWarmupBarrier } from './pre-warmup-barrier.js';
import { ensureTargetApp } from './target-app-activator.js';
import { summarizeHealth, checkDeviceBattery } from './health-check.js';
import { resolveExternalIp } from './network-diagnostics.js';
import { SessionStateStore } from './session-state.js';
import { createDailySchedule, localDateKey } from './daily-schedule.js';
import { localWarmupSchedule } from './local-warmup-schedule.js';
import { isRecoverableAutomationError, waitForServiceRecovery } from './network-recovery.js';
import { withHardTimeout, ARTIFACT_CAPTURE_TIMEOUT_MS } from './hard-timeout.js';
import { reviveWda, probeWdaReady } from './wda-guard.js';
import { resolveActiveWdaEndpoint } from './wda-endpoint-resolver.js';
import { rotateIpViaAirplaneMode } from './airplane-mode.js';
import { windowsKeepAwake } from './windows-keep-awake.js';
import { resolveEffectiveVpnSwapProfileId } from './cyberghost-vpn.js';
import { getDeviceProfile, IPHONE_7_PLUS_PROFILE, IPAD_5TH_GEN_PROFILE } from './device-profile.js';
import type { ScenarioContext } from './scenarios/context.js';
import { attachDriverOptimizations } from './scenarios/context.js';
import { UI_WATCHDOG_TIMEOUT_MS } from './ui-watchdog.js';
import {
  createSvgDispatchAdapter,
  runIsolatedEventDispatch,
} from './isolated-event-dispatch.js';
import type { IsolatedDispatchReport } from '../shared/types.js';
import { executeGenericUiSequence } from './generic-wda-executor.js';
import { ActionExecutor } from './generic-event-executor.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { clickDisplayed, delay } from './scenarios/context.js';
import { dismissReelsOverlay } from './scenarios/reels-state-machine.js';
import { SessionCheckpointStore } from './session-checkpoint.js';
import { overnightFlightRecorder } from './overnight-flight-recorder.js';

type Driver = Awaited<ReturnType<typeof remote>>;

const DEVICE_UDID = '28524b0cfd99874281c1f9cc998870c9f4137c2c';
const IOS_VERSION = '15.8.5';
const WDA_URL = 'http://127.0.0.1:8100';

export class AutomationEngine extends EventEmitter {
  private state: EngineState = 'idle';

  public getEngineState(): EngineState {
    return this.state;
  }
  private activeRunId: string | null = null;
  private abortController: AbortController | null = null;
  private readonly logs: LogEntry[] = [];
  private currentStage: ExecutionStage = 'idle';
  private currentAction = 'Ожидание запуска';
  private currentActionStartedAt: string | null = null;
  private currentActionTotalSeconds: number | null = null;
  private readonly mediaPreflightByDevice = new Map<string, MediaPreflightStatus>();
  private plannedAction: string | null = null;
  private actionQueue: string[] = [];
  private readonly checkpointStore = new SessionCheckpointStore();
  private runStartedAt: string | null = null;
  private externalIp: string | null = null;
  private genericExecutionSuccessCount = 0;
  private externalIpMessage = 'IP ещё не проверен';

  // GLOBAL STALL WATCHDOG (2026-09-08 hang audit): scenario-level watchdogs
  // cover wrapped calls, but UNWRAPPED element-call chains can hang for
  // HOURS without ever throwing (the transport just stays silent). The
  // engine now tracks log-activity: 4 minutes without a single log line
  // during an active run = hung pipeline -> force-abort the run so the
  // recovery wrapper (3 attempts + fresh driver) takes over.
  private static readonly STALL_LIMIT_MS = 4 * 60_000;
  private static readonly STALL_POLL_MS = 30_000;
  private lastActivityAt = Date.now();
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  private stallAborted = false;
  /** True while a manual stop() is pending — distinguishes operator stops
   * from stall-watchdog aborts (which are recoverable). */
  private stopRequested = false;

  private readonly wdaRelay: WdaRelayService;
  private readonly reachAnalyzer: AccountReachAnalyzer;
  private lastReachAnalysis: AccountsReachAnalysisResult | null = null;
  private cachedAiDiagnostics: {
    timestampMs: number;
    diagnostics?: SystemRecapData['diagnostics'];
    infographicPath?: string;
  } | null = null;
  public readonly recapDb: RecapDatabase;
  public readonly videoVault: VideoVault;

  constructor(
    private readonly store: RunStore,
    private readonly appium: AppiumService,
    private readonly artifactsRoot: string,
    private readonly screenshotsDirectory: string,
    private readonly mediaHistory: MediaHistory,
    private readonly sessionStateStore: SessionStateStore,
    private readonly enduranceConfig: EnduranceRuntimeConfig,
    private readonly genericUiConfig: GenericUiDriverConfig,
    private readonly genericEventConfig: GenericEventExecutorConfig,
    wdaRelay?: WdaRelayService,
    dataDirectory: string = resolveProjectDataDirectory(),
  ) {
    super();
    this.recapDb = new RecapDatabase(path.join(dataDirectory, 'recap_analytics.sqlite'));
    this.videoVault = new VideoVault(path.join(dataDirectory, 'recap_analytics.sqlite'));
    this.wdaRelay = wdaRelay ?? new WdaRelayService();
    this.reachAnalyzer = new AccountReachAnalyzer(
      this.sessionStateStore,
      this.mediaHistory,
      () => normalizeRunConfig(this.store.getSettings()),
    );
    this.wdaRelay.on('log', (level: LogEntry['level'], message: string) => {
      this.log(level, 'wda', message);
    });
    this.wdaRelay.on('wda-healed', (data: { type: string; host?: string }) => {
      overnightFlightRecorder.recordWdaHealth({
        event: `auto-heal-${data.type}`,
        success: true,
      });
    });
    this.appium.on('log', (level: LogEntry['level'], message: string) => {
      this.log(level, 'appium', message);
    });
  }

  getState(): EngineState {
    return this.state;
  }

  async recoverPendingPublicationProjections(): Promise<number> {
    const recovered = await replayPublicationProjectionOutboxBeforeRun({
      videoVault: this.videoVault,
      mediaHistory: this.mediaHistory,
      cooldownManager: getAccountCooldownManager(),
      sessionStateStore: this.sessionStateStore,
    });
    if (recovered > 0) {
      this.log('info', 'engine', `Recovered ${recovered} verified publication projection event(s) before run startup.`);
    }
    return recovered;
  }

  async snapshot(): Promise<AppSnapshot> {
    const activeProfileId = normalizeRunConfig(this.store.getSettings()).activeProfileId;
    if (!this.activeRunId && activeProfileId) {
      this.sessionStateStore.setActiveProfileId(activeProfileId);
    }
    const [statuses, appium] = await Promise.all([this.checkDeviceStatuses(), this.appium.status()]);

    return {
      engineState: this.state,
      activeRunId: this.activeRunId,
      currentStage: this.currentStage,
      currentAction: this.currentAction,
      currentActionStartedAt: this.currentActionStartedAt,
      currentActionTotalSeconds: this.currentActionTotalSeconds,
      runStartedAt: this.runStartedAt,
      sessionState: this.activeRunId
        ? this.sessionStateStore.getActive()
        : this.sessionStateStore.getActive(activeProfileId),
      sessionStates: this.sessionStateStore.list(),
      externalIp: this.externalIp,
      externalIpMessage: this.externalIpMessage,
      interactionMode: this.enduranceConfig.interactionMode,
      wda: statuses.combined,
      iphoneStatus: statuses.iphone,
      ipadStatus: statuses.ipad,
      appium,
      stats: this.store.stats(),
      genericExecutionSuccessCount: this.genericExecutionSuccessCount,
      recentRuns: this.store.recentRuns(),
      logs: structuredClone(this.logs),
      recap: await this.getRecap({ skipAiProcess: true }).catch(() => undefined),
      reachAnalysis: this.lastReachAnalysis ?? undefined,
      plannedAction: this.plannedAction,
      actionQueue: structuredClone(this.actionQueue),
      activeCheckpoint: (activeProfileId ? this.checkpointStore.get(activeProfileId) : null) || this.checkpointStore.list()[0] || null,
      mediaPreflight: Array.from(this.mediaPreflightByDevice.values()).map(status => structuredClone(status)),
    };
  }

  async getRecap(options?: { persist?: boolean; skipAiProcess?: boolean }): Promise<SystemRecapData> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const profileIds = this.profileIdsForConfig(settings);
    const [wda, appium] = await Promise.all([this.wdaStatus(), this.appium.status()]);
    const queueDir = resolveMediaQueueDirectory();
    const recap = await buildSystemRecap({
      sessionStateStore: this.sessionStateStore,
      mediaHistory: this.mediaHistory,
      queueDirectory: queueDir,
      wdaStatus: wda,
      appiumStatus: appium,
      externalIp: this.externalIp,
      profileIds,
      profileVpnServers: settings.profileVpnServers,
    });

    const cacheFresh = this.cachedAiDiagnostics && (Date.now() - this.cachedAiDiagnostics.timestampMs) < 300_000;
    if (options?.skipAiProcess || (!options?.persist && cacheFresh)) {
      if (this.cachedAiDiagnostics?.diagnostics) {
        recap.diagnostics = this.cachedAiDiagnostics.diagnostics;
      }
      if (this.cachedAiDiagnostics?.infographicPath) {
        recap.infographicPath = this.cachedAiDiagnostics.infographicPath;
      }
    } else {
      // 1. Run local AI analyzer & infographic generator (with process cleanup on timeout)
      try {
        const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
        const scriptPath = path.resolve(process.cwd(), 'scripts', 'recap_ai_analyzer.py');
        const outImg = process.platform === 'win32'
          ? path.resolve(process.cwd(), 'data', 'recap_infographic.png')
          : '/tmp/recap_infographic.png';

        const child = spawn(pythonCmd, [scriptPath, this.recapDb.getDbPath(), outImg], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stdout = '';
        child.stdout.on('data', d => { stdout += d.toString(); });
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            finish();
          }, 4000);
          child.on('close', finish);
          child.on('error', finish);
        });

        if (stdout.includes('"status": "ok"')) {
          const match = stdout.match(/\{.*"status":\s*"ok".*\}/);
          if (match) {
            const parsed = JSON.parse(match[0]);
            if (parsed.diagnostics) {
              recap.diagnostics = {
                timestamp: new Date().toISOString(),
                healthScorePercent: parsed.diagnostics.health_score ?? 96,
                errorsDetectedCount: parsed.diagnostics.errors_count ?? 0,
                stallsDetectedCount: parsed.diagnostics.stalls_count ?? 0,
                misclicksDetectedCount: parsed.diagnostics.misclicks_count ?? 0,
                identifiedIssues: parsed.diagnostics.identified_issues ?? [],
                softwareFixes: parsed.diagnostics.software_fixes ?? [],
                warmupOptimizations: parsed.diagnostics.warmup_optimizations ?? [],
              };
            }
            recap.infographicPath = parsed.infographic_path;
            this.cachedAiDiagnostics = {
              timestampMs: Date.now(),
              diagnostics: recap.diagnostics,
              infographicPath: recap.infographicPath,
            };
          }
        }
      } catch {}
    }

    // 2. Persist to SQLite database only if explicitly requested
    if (options?.persist) {
      try {
        await this.recapDb.saveRecapRun(recap, recap.diagnostics);
      } catch {}
    }

    return recap;
  }

  /**
   * Performs deep live scraping and stats harvesting across all configured Instagram accounts,
   * gathers 3 recent reels stats, saves to SQLite DB, and classifies trajectory.
   */
  async harvestAllAccounts(options?: {
    onProgress?: (msg: string, currentAccount?: string, progressPct?: number) => void | Promise<void>;
    onDiscrepancy?: (discoveredAccount: string) => Promise<'add' | 'skip'>;
    onAccountAdded?: (profileId: string) => Promise<void> | void;
    deepInspectPlayer?: boolean;
    screenshotDir?: string;
  }): Promise<SystemRecapData> {
    if (this.activeRunId) {
      throw new Error('Нельзя запускать сбор аналитики во время активного прогона фермы. Дождитесь завершения или остановите прогон.');
    }
    const settings = normalizeRunConfig(this.store.getSettings());
    if (settings.deviceModel !== 'ipad-5th-gen') {
      await this.wdaRelay.ensureRunning().catch(() => {});
    }
    const configuredDbAccounts = await this.getAllKnownFarmAccounts();
    const vpnSwapProfileId = resolveEffectiveVpnSwapProfileId(settings);

    return harvestAllAccountsRecap({
      profileIds: configuredDbAccounts,
      sessionStateStore: this.sessionStateStore,
      mediaHistory: this.mediaHistory,
      recapDb: this.recapDb,
      videoVault: this.videoVault,
      vpnSwapProfileId,
      onProgress: options?.onProgress,
      onDiscrepancy: options?.onDiscrepancy,
      onAccountAdded: async (profileId: string) => {
        const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
        try {
          await this.recapDb.registerAccount(clean, { source: 'live_harvest_add' });
        } catch {}
        try {
          const currentSettings = normalizeRunConfig(this.store.getSettings());
          const currentSelectors = Array.isArray(currentSettings.profileSelectors) ? [...currentSettings.profileSelectors] : [];
          if (!selectorsToProfiles(currentSelectors).includes(clean)) {
            currentSelectors.push(`@${clean}`);
            await this.store.saveSettings({ ...currentSettings, profileSelectors: currentSelectors });
          }
          await this.sessionStateStore.beginNewRun(
            clean,
            localDateKey(),
            createDailySchedule(currentSettings.operationMode),
          );
        } catch {}
        await options?.onAccountAdded?.(profileId);
      },
      deepInspectPlayer: options?.deepInspectPlayer ?? true,
      screenshotDir: options?.screenshotDir,
    });
  }

  async healthCheck(): Promise<AppSnapshot> {
    try {
      await this.appium.ensureRunning();
    } catch (error) {
      this.log('warn', 'appium', `Appium start check: ${error instanceof Error ? error.message : String(error)}`);
    }

    const [snapshot, externalIp] = await Promise.all([
      this.snapshot(),
      resolveExternalIp(),
    ]);
    this.externalIp = externalIp.ip;
    this.externalIpMessage = externalIp.message;
    const health = summarizeHealth(snapshot.wda, snapshot.appium);
    this.log(health.ready ? 'info' : 'warn', 'engine', health.message);
    const updated = await this.snapshot();
    this.emit('snapshot', updated);
    return updated;
  }

  async beginNewQaRun(): Promise<AppSnapshot> {
    if (this.activeRunId) throw new Error('Остановите текущий прогон перед созданием нового');
    const settings = normalizeRunConfig(this.store.getSettings());
    const targets = this.profileIdsForConfig(settings);
    if (targets.length === 0) throw new Error('В настройках нет профилей для нового QA-прогона');
    for (const profileId of targets) {
      const day = localDateKey();
      const schedule = process.env.LOCAL_IPHONE_EDITION === '1'
        ? localWarmupSchedule(settings.operationMode, day, this.sessionStateStore.get(profileId), { forceFreshPlan: true })
        : createDailySchedule(settings.operationMode);
      await this.sessionStateStore.beginNewRun(profileId, day, schedule);
    }
    this.sessionStateStore.setActiveProfileId(targets[0]!);
    this.currentStage = 'idle';
    this.updateCurrentAction('Новый QA-прогон подготовлен');
    this.log('info', 'engine', `New local QA run prepared for ${targets.length} profile(s); previous results archived`);
    const snapshot = await this.snapshot();
    this.emit('snapshot', snapshot);
    return snapshot;
  }

  async migrateLegacyCompletedQaRun(): Promise<boolean> {
    await this.syncAndMigrateFarmAccounts().catch(() => {});
    const settings = normalizeRunConfig(this.store.getSettings());
    const targets = this.profileIdsForConfig(settings);
    const states = targets.map(profileId => this.sessionStateStore.get(profileId));
    const isLegacyCompletion = states.every(state =>
      state
      && (state.runSequence ?? 1) === 1
      && (state.previousRuns?.length ?? 0) === 0,
    );
    if (
      !isLegacyCompletion
      || !this.sessionStateStore.areProfilesComplete(targets, localDateKey(), settings.operationMode)
    ) return false;
    await this.resetProfilesForNewRun(targets, settings);
    this.log('info', 'engine', 'Legacy completed progress archived; a fresh QA run is ready');
    return true;
  }

  async start(config: RunConfig): Promise<{ runId: string }> {
    if (this.activeRunId) {
      if (this.abortController?.signal.aborted) {
        let waitAttempts = 0;
        while (this.activeRunId && waitAttempts < 20) {
          await new Promise(r => setTimeout(r, 250));
          waitAttempts += 1;
        }
      }
      if (this.activeRunId) throw new Error('Another run is already active');
    }

    // Enforce the local edition's explicit account list before any device action.
    config = scopeLocalIphoneRun(config);
    if (process.env.LOCAL_IPHONE_EDITION === '1' && config.scenario !== 'connection') {
      // Manual run launch must never be locked out by a leftover inter-visit pause;
      // clear any stale localWarmupBreak so rotation starts immediately.
      for (const st of this.sessionStateStore.list()) {
        if (st.localWarmupBreak) {
          await this.sessionStateStore.update(st.profileId, { localWarmupBreak: undefined });
        }
      }
    }

    // Replay verified publication side effects before every run mode,
    // including pure warmup, so stale cooldown/session projections cannot
    // survive a process restart merely because no publish scenario follows.
    await this.recoverPendingPublicationProjections();

    // Strict Pre-Run Account Validation (Physical Device Accounts vs SQLite DB Accounts)
    if (config.scenario !== 'connection') {
      const modelsToValidate: Array<'iphone-7-plus' | 'ipad-5th-gen'> =
        config.deviceModel === 'both-devices'
          ? ['iphone-7-plus', 'ipad-5th-gen']
          : [config.deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus'];

      for (const model of modelsToValidate) {
        // In both-devices mode, if one of the devices is offline, do not block the available device
        if (config.deviceModel === 'both-devices') {
          const isIpadModel = model === 'ipad-5th-gen';
          const testUrl = isIpadModel ? (config.ipadWdaUrl || 'http://127.0.0.1:8101') : (config.iphoneWdaUrl || 'http://127.0.0.1:8100');
          const quickProbe = await probeWdaReady(1_200, testUrl, isIpadModel);
          if (!quickProbe.ready) {
            this.log('warn', 'engine', `[Preflight Check] ${model === 'ipad-5th-gen' ? 'iPad' : 'iPhone'} недоступен в режиме обоих устройств — валидация пропущена для оффлайн устройства.`);
            continue;
          }
        }

        const validation = await this.validateDeviceAccountsMatchSqlDb(config, model);
        if (!validation.valid) {
          const deviceName = model === 'ipad-5th-gen' ? 'iPad (5th gen)' : getLocalDevicePreset(config.localDeviceTarget).label;
          let errMessage = `Остановка прогона: аккаунты в базе данных SQL не совпадают с аккаунтами на ${deviceName}!`;
          if (validation.missingInDb.length > 0) {
            errMessage += ` Отсутствуют в БД: @${validation.missingInDb.join(', @')}.`;
          }
          if (validation.missingOnDevice.length > 0) {
            errMessage += ` Отсутствуют на устройстве: @${validation.missingOnDevice.join(', @')}.`;
          }
          if (validation.invalidSwapAccount) {
            errMessage += ` Свап-аккаунт VPN @${validation.invalidSwapAccount} отсутствует на телефоне! Нажмите кнопку синхронизации для исправления.`;
          }

          this.log('error', 'engine', `[Preflight Abort] ${errMessage}`);
          this.emit('preflight-account-mismatch', validation);
          this.setState('idle');
          this.updateCurrentAction(`Прогон отменён: несоответствие аккаунтов на ${deviceName}`);
          await this.emitSnapshot();
          throw new Error(errMessage);
        }
      }
    }

    const targetProfiles = this.profileIdsForConfig(config);
    if (this.sessionStateStore.areProfilesComplete(targetProfiles, localDateKey(), config.operationMode)) {
      await this.resetProfilesForNewRun(targetProfiles, config);
      this.log('info', 'engine', `Completed QA run archived automatically before Start (${targetProfiles.length} profile(s))`);
    }
    if (this.enduranceConfig.interactionMode === 'validate-only' && config.enableLiveInteractions) {
      this.log('warn', 'engine', 'Live interaction flag ignored: runtime policy is validate-only');
      config = { ...config, enableLiveInteractions: false };
    }

    const runId = randomUUID();
    const startedAt = new Date();
    const liveRunDirectory = path.join(
      path.dirname(this.screenshotsDirectory),
      `live-run-${startedAt.toISOString().replace(/[:.]/gu, '-')}`,
    );
    let steps = 0;
    let finalStatus: RunRecord['status'] = 'passed';
    let finalError: string | undefined;

    this.activeRunId = runId;
    this.mediaPreflightByDevice.clear();
    this.wdaRelay.setRunActive?.(true);
    this.runStartedAt = startedAt.toISOString();
    this.abortController = new AbortController();
    this.stopRequested = false;
    this.currentStage = 'connecting';
    const deviceLabel = config.deviceModel === 'both-devices'
      ? 'устройствам (iPhone + iPad)'
      : config.deviceModel === 'ipad-5th-gen' ? 'iPad' : 'iPhone';
    this.updateCurrentAction(`Подключение к ${deviceLabel} (проверка WDA и Appium)`);
    this.setState('connecting');
    this.log('info', 'engine', `Run ${runId} started (${config.scenario}, device: ${config.deviceModel || 'iphone-7-plus'})`);
    overnightFlightRecorder.recordRunStart(config, runId);
    this.startStallWatchdog(runId);
    windowsKeepAwake.assertWindowsAwayMode();
    await this.emitSnapshot();

    if (config.deviceModel === 'both-devices') {
      void this.runDualDevicePipeline(config, runId, liveRunDirectory, startedAt);
      return { runId };
    }

    void (async () => {
      let driver: Driver | null = null;

      try {
        const statuses = await this.checkDeviceStatuses(config);
        const isIpad = config.deviceModel === 'ipad-5th-gen';
        const effectiveConfig: RunConfig = isIpad
          ? {
              ...config,
              photosInventoryScope: config.ipadPhotosInventoryScope,
              vpnSwapProfileId: config.ipadVpnSwapProfileId || config.vpnSwapProfileId,
              operationMode: config.ipadOperationMode ?? config.operationMode,
              publishConfirmed: config.ipadPublishConfirmed ?? config.publishConfirmed,
              enableShareConfirm: config.ipadPublishConfirmed ?? config.enableShareConfirm,
              profileSelectors: (config.ipadProfileSelectors && config.ipadProfileSelectors.length > 0)
                ? config.ipadProfileSelectors
                : config.profileSelectors,
              activeProfileId: config.ipadActiveProfileId || config.activeProfileId,
            }
          : {
              ...config,
              photosInventoryScope: config.iphonePhotosInventoryScope,
              vpnSwapProfileId: config.iphoneVpnSwapProfileId || config.vpnSwapProfileId,
              operationMode: config.iphoneOperationMode ?? config.operationMode,
              publishConfirmed: config.iphonePublishConfirmed ?? config.publishConfirmed,
              enableShareConfirm: config.iphonePublishConfirmed ?? config.enableShareConfirm,
            };
        const targetStatus = isIpad ? statuses.ipad : statuses.iphone;
        if (!targetStatus.ready) {
          throw new Error(`WDA на ${isIpad ? 'iPad' : 'iPhone'} не отвечает: ${targetStatus.message}. Проверьте, запущен ли WebDriverAgent на устройстве.`);
        }
        if (!isIpad) {
          this.wdaRelay.startAutoHealSentinel(10_000);
        }

        if (effectiveConfig.manageAppium) {
          this.updateCurrentAction('Запуск Appium сервера');
          await this.appium.ensureRunning();
        }

        this.updateCurrentAction(`Инициализация сессии Appium (${isIpad ? 'iPad' : 'iPhone'})`);
        this.log('info', 'engine', `Creating Appium session attached to ${isIpad ? 'iPad' : 'iPhone'} WDA`);
        driver = await this.createDriver(effectiveConfig);
        overnightFlightRecorder.setActiveDriver(driver);

        try {
          const battery = await checkDeviceBattery(driver);
          if (battery.level !== null) {
            const chargingStr = battery.charging ? ' (заряжается ⚡)' : ' (НЕ на зарядке ⚠️)';
            this.log(battery.warning ? 'warn' : 'info', 'engine', `[${isIpad ? 'iPad' : 'iPhone'}] Батарея: ${battery.level}%${chargingStr}`);
            if (battery.warning) this.log('warn', 'engine', `[${isIpad ? 'iPad' : 'iPhone'}] ⚠️ ${battery.warning}`);
          }
        } catch {}
        this.setState('running');
        await this.emitSnapshot();

        if (effectiveConfig.scenario !== 'connection') {
          this.updateCurrentAction(`Запуск Instagram на ${isIpad ? 'iPad' : 'iPhone'}`);
          const activation = await ensureTargetApp(driver, effectiveConfig.bundleId);
          this.log(
            'info',
            'engine',
            activation.activated
              ? `Activated target app from ${activation.previousBundleId}: ${activation.targetBundleId}`
              : `Target app is already active: ${activation.targetBundleId}`,
          );
        }

        const validationEventState = {
          searchDone: false,
          commentsDone: false,
          likesCount: 0,
          repostsCount: 0,
          commentsCount: 0,
        };
        // let (not const): the resilient master-pipeline wrapper rebinds the
        // driver after each transport recovery.
        let context = {
          driver,
          config: effectiveConfig,
          runId,
          screenshotsDirectory: liveRunDirectory,
          signal: this.abortController!.signal,
          random: createSeededRandom(effectiveConfig.seed),
          log: (level: LogEntry['level'], message: string): void => this.log(level, 'engine', message),
          mediaHistory: this.mediaHistory,
          videoVault: this.videoVault,
          sessionStateStore: this.sessionStateStore,
          setStage: (stage: ExecutionStage): void => {
            this.currentStage = stage;
            overnightFlightRecorder.setActiveStage(stage);
            void this.emitSnapshot();
          },
          setCurrentAction: (action: string, totalSeconds?: number | null): void => {
            this.updateCurrentAction(action, totalSeconds);
            void this.emitSnapshot();
          },
          setPlannedAction: (action: string | null): void => {
            this.setPlannedAction(action);
          },
          setActionPipeline: (current: string, planned: string | null, queue?: string[]): void => {
            this.setActionPipeline(current, planned, queue);
          },
          onMediaPreflightProgress: (progress: MediaPreflightStatus): void => {
            this.updateMediaPreflightProgress(progress);
          },
          checkpointStore: this.checkpointStore,
          onSessionState: (): void => {
            void this.emitSnapshot();
          },
          enduranceConfig: this.enduranceConfig,
          validationEventState,
          networkCheckpoint: async (): Promise<void> => {
            await this.runNetworkCheckpoint(context);
          },
        };

        if (config.scenario === 'connection') {
          const size = await driver.getWindowSize();
          steps += 1;
          this.log('info', 'engine', `Connection smoke passed; viewport ${size.width}x${size.height}`);
          this.currentStage = 'complete';
        } else if (effectiveConfig.scenario === 'master-pipeline') {
          const queueSize = Math.max(1, effectiveConfig.profileSelectors.length || 1);
          const MAX_CONSECUTIVE_RECOVERIES = 5;
          const MAX_TOTAL_RECOVERIES = Math.max(25, queueSize * 4);
          let consecutiveRecoveries = 0;
          let totalRecoveries = 0;
          const computeProgressScore = (): number => {
            const states = this.sessionStateStore.list();
            const warmupSum = states.reduce((acc, s) => acc + (s.warmupSecondsAccumulated || 0), 0);
            const publishCount = states.filter(s => s.publishDoneToday).length;
            const actionsSum = states.reduce((acc, s) => acc + (s.actionHistoryLog?.length || 0), 0);
            return steps + warmupSum + publishCount * 1000 + actionsSum;
          };
          let lastProgressScore = computeProgressScore();

          while (totalRecoveries < MAX_TOTAL_RECOVERIES) {
            this.abortController = new AbortController();
            if (this.stopRequested) this.abortController.abort();
            context = { ...context, driver, signal: this.abortController.signal };
            try {
              steps += await runMasterPipeline(context);
              break;
            } catch (error) {
              const stalled = this.stallAborted;
              if (stalled) {
                this.stallAborted = false;
              }
              const stoppedByUser = this.stopRequested && !stalled;
              if (
                (!isRecoverableAutomationError(error) && !stalled)
                || stoppedByUser
              ) throw error;

              const currentProgressScore = computeProgressScore();
              if (currentProgressScore > lastProgressScore) {
                consecutiveRecoveries = 1;
                lastProgressScore = currentProgressScore;
              } else {
                consecutiveRecoveries += 1;
              }
              totalRecoveries += 1;

              if (consecutiveRecoveries > MAX_CONSECUTIVE_RECOVERIES) {
                this.log('error', 'engine', `Master pipeline failed: ${consecutiveRecoveries} consecutive recovery failures without progress: ${String(error)}`);
                throw error;
              }
              if (totalRecoveries >= MAX_TOTAL_RECOVERIES) {
                this.log('error', 'engine', `Master pipeline reached maximum recovery limit (${MAX_TOTAL_RECOVERIES}): ${String(error)}`);
                throw error;
              }

              this.log('warn', 'engine', `WDA transport interruption (recovery ${totalRecoveries}/${MAX_TOTAL_RECOVERIES}, consecutive: ${consecutiveRecoveries}/${MAX_CONSECUTIVE_RECOVERIES}): ${String(error)}`);
              const recoveryStartedAt = Date.now();
              try {
                driver = await this.recoverDriverAndApp(effectiveConfig, driver);
                overnightFlightRecorder.recordWdaHealth({ event: 'driver-recovery', success: true, durationMs: Date.now() - recoveryStartedAt });
              } catch (recoveryError) {
                overnightFlightRecorder.recordWdaHealth({
                  event: 'driver-recovery', success: false, durationMs: Date.now() - recoveryStartedAt, error: String(recoveryError),
                });
                throw recoveryError;
              }
              context = { ...context, driver };
              this.log('info', 'engine', `Driver re-created; resuming pipeline (recovery #${totalRecoveries})`);
            }
          }
        } else if (config.scenario === 'instagram-feed') {
          const maxFeedAttempts = 3;
          for (let attempt = 1; attempt <= maxFeedAttempts; attempt += 1) {
            try {
              steps += shouldRunSequentialMatrix(context.config)
                ? await runSequentialAccountMatrix(context)
                : await runInstagramFeedScenario(context);
              break;
            } catch (feedError) {
              if (
                this.abortController?.signal.aborted ||
                this.stopRequested ||
                !isRecoverableAutomationError(feedError) ||
                attempt >= maxFeedAttempts
              ) {
                throw feedError;
              }
              this.log(
                'warn',
                'engine',
                `Сетевой/WDA сбой ленты при закрытой крышке (попытка ${attempt}/${maxFeedAttempts}): ${String(feedError)}. Автоматическое восстановление WDA...`,
              );
              driver = await this.recoverDriverAndApp(effectiveConfig, driver);
              context = { ...context, driver };
              this.log('info', 'engine', `WDA переподключен, продолжение сценария ленты...`);
            }
          }
        } else if (config.scenario === 'account-switcher') {
          const maxSwitchAttempts = 3;
          for (let attempt = 1; attempt <= maxSwitchAttempts; attempt += 1) {
            try {
              steps += await runAccountSwitcherScenario(context);
              break;
            } catch (switchError) {
              if (
                this.abortController?.signal.aborted ||
                this.stopRequested ||
                !isRecoverableAutomationError(switchError) ||
                attempt >= maxSwitchAttempts
              ) {
                throw switchError;
              }
              this.log(
                'warn',
                'engine',
                `Сбой WDA при переключении аккаунтов (попытка ${attempt}/${maxSwitchAttempts}): ${String(switchError)}. Автоматическое воскрешение WDA...`,
              );
              driver = await this.recoverDriverAndApp(effectiveConfig, driver);
              context = { ...context, driver };
              this.log('info', 'engine', `WDA переподключен, продолжение смены аккаунтов...`);
            }
          }
        } else if (config.scenario === 'media-publish') {
          const maxPublishAttempts = 3;
          for (let attempt = 1; attempt <= maxPublishAttempts; attempt += 1) {
            try {
              if (context.config.operationMode === 'warmup-publish') await prepareStandalonePublication(context);
              const outcome = await runMediaPublishScenario(context);
              steps += outcome.steps;
              if (outcome.status !== 'published_verified') {
                this.log(
                  outcome.status === 'submitted_unknown' ? 'error' : 'warn',
                  'engine',
                  `Media publish ended with status ${outcome.status}; no automatic Share retry will be issued.${outcome.reason ? ` ${outcome.reason}` : ''}`,
                );
                if (outcome.status !== 'dry_run_ready') {
                  finalStatus = 'failed';
                  finalError = `Media publication ended with ${outcome.status}${outcome.reason ? `: ${outcome.reason}` : ''}`;
                }
              }
              break;
            } catch (publishError) {
              if (
                this.abortController?.signal.aborted ||
                this.stopRequested ||
                !isRecoverableAutomationError(publishError) ||
                attempt >= maxPublishAttempts
              ) {
                throw publishError;
              }
              this.log(
                'warn',
                'engine',
                `Сбой WDA при публикации медиа (попытка ${attempt}/${maxPublishAttempts}): ${String(publishError)}. Автоматическое воскрешение WDA...`,
              );
              driver = await this.recoverDriverAndApp(effectiveConfig, driver);
              context = { ...context, driver };
              this.log('info', 'engine', `WDA переподключен, продолжение публикации...`);
            }
          }
        }
      } catch (error) {
        const stopped = this.abortController?.signal.aborted === true;
        finalStatus = stopped ? 'stopped' : 'failed';
        finalError = error instanceof Error ? error.message : String(error);
        this.currentStage = stopped ? 'paused' : 'idle';
        this.log(stopped ? 'warn' : 'error', 'engine', finalError);

        if (driver && !stopped) await this.captureFailureArtifacts(driver, runId);
      } finally {
        overnightFlightRecorder.setActiveDriver(null);
        if (driver) {
          try {
            await driver.deleteSession();
          } catch (error) {
            this.log('warn', 'engine', `Unable to close Appium session: ${String(error)}`);
          }
        }

        const anyProgressMade = steps > 0 || this.sessionStateStore.list().some(
          s => (s.warmupSecondsAccumulated || 0) > 0 || s.publishDoneToday,
        );
        if (finalStatus === 'passed' && !anyProgressMade && config.scenario === 'master-pipeline') {
          finalStatus = 'failed';
          finalError = 'Ни один шаг сценария не был выполнен (0 шагов).';
        }

        const finishedAt = new Date();
        const run: RunRecord = {
          id: runId,
          scenario: config.scenario,
          status: finalStatus,
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          durationMs: finishedAt.getTime() - startedAt.getTime(),
          steps,
          seed: config.seed,
          ...(finalError ? { error: finalError } : {}),
        };

        await this.store.addRun(run);
        overnightFlightRecorder.recordRunFinish(runId, finalStatus, run.durationMs);
        this.wdaRelay.setRunActive?.(false);
        this.wdaRelay.stopAutoHealSentinel();
        this.stopStallWatchdog();
        this.activeRunId = null;
        this.abortController = null;
        this.runStartedAt = null;
        this.currentActionStartedAt = null;
        this.currentActionTotalSeconds = null;
        this.currentAction = finalStatus === 'passed' ? 'Сессия завершена' : finalStatus === 'stopped' ? 'Сессия приостановлена' : 'Ошибка сценария';
        this.setState('idle');
        this.emit('run-finished', run);
        await this.emitSnapshot();
      }
    })();

    return { runId };
  }

  async stop(): Promise<void> {
    if (!this.abortController) return;
    this.wdaRelay.stopAutoHealSentinel();
    this.setState('stopping');
    this.log('warn', 'engine', 'Stop requested');
    this.stopRequested = true;
    this.abortController.abort();
    await this.emitSnapshot();
  }

  async runIsolatedEventDispatchDebug(): Promise<IsolatedDispatchReport> {
    if (process.env.UI_EVENT_DISPATCH_TEST !== '1') {
      throw new Error('Isolated event dispatcher is disabled');
    }
    if (this.activeRunId) throw new Error('Cannot run isolated dispatcher while automation is active');

    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const profileId = `isolated-dispatch-${stamp}`;
    const artifactsDirectory = path.join(
      path.dirname(this.screenshotsDirectory),
      `isolated-event-dispatch-${stamp}`,
    );
    await this.sessionStateStore.ensure(profileId, new Date().toISOString().slice(0, 10), {
      warmupTargetSeconds: 1,
      plannedPublishMinute: null,
    });
    const adapter = createSvgDispatchAdapter(artifactsDirectory);
    this.currentStage = 'warmup';
    this.updateCurrentAction('Изолированная проверка event-dispatcher');
    this.log('info', 'engine', 'Isolated event dispatcher armed; no external action will be sent');
    await this.emitSnapshot();

    try {
      const report = await runIsolatedEventDispatch({
        profileId,
        artifactsDirectory,
        flags: {
          eventDispatchEnabled: true,
          clickProbabilityOverride: 1,
          allowMediaDispatchConfirm: true,
          autoCommitDispatch: true,
        },
        adapter,
        recordAction: (action, targetId) => this.sessionStateStore.recordAction(profileId, action, targetId),
        onState: () => { void this.emitSnapshot(); },
        onLog: message => this.log('info', 'engine', `Dispatcher: ${message}`),
      });
      this.currentStage = 'complete';
      this.updateCurrentAction('Изолированный dispatch-тест завершён');
      await this.emitSnapshot();
      return report;
    } catch (error) {
      this.currentStage = 'idle';
      this.updateCurrentAction('Ошибка изолированного dispatch-теста');
      await this.emitSnapshot();
      throw error;
    }
  }

  async runGenericWdaFixtureTest(): Promise<GenericUiRunReport> {
    if (process.env.UI_GENERIC_WDA_TEST !== '1') {
      throw new Error('Generic WDA fixture runner is disabled');
    }
    if (!this.genericUiConfig.enabled || this.genericUiConfig.fixtureMode !== true) {
      throw new Error('genericUiDriver must be enabled in fixtureMode');
    }
    if (this.activeRunId) throw new Error('Cannot run generic WDA fixture while automation is active');

    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const profileId = `generic-fixture-${stamp}`;
    const artifactsDirectory = path.join(
      path.dirname(this.screenshotsDirectory),
      `generic-wda-${stamp}`,
    );
    await this.sessionStateStore.ensure(profileId, new Date().toISOString().slice(0, 10), {
      warmupTargetSeconds: 1,
      plannedPublishMinute: null,
    });
    this.currentStage = 'connecting';
    this.updateCurrentAction(`Fixture: ${this.genericUiConfig.bundleId}`);
    this.setState('connecting');
    await this.emitSnapshot();

    let driver: Driver | null = null;
    try {
      const wda = await this.wdaStatus();
      if (!wda.ready) throw new Error(`WDA is not ready: ${wda.message}`);
      await this.appium.ensureRunning();
      driver = await this.createDriver();
      let installed = true;
      try {
        const state = (await driver.executeScript('mobile: queryAppState', [{
          bundleId: this.genericUiConfig.bundleId,
        }])) as number;
        installed = typeof state === 'number' ? state >= 1 : true;
      } catch {
        installed = true;
      }
      await mkdir(artifactsDirectory, { recursive: true });
      await writeFile(
        path.join(artifactsDirectory, 'generic-wda-preflight.log'),
        [
          `${new Date().toISOString()} WDA ready=${wda.ready} device=${wda.deviceName ?? 'unknown'}`,
          `${new Date().toISOString()} Appium session=created`,
          `${new Date().toISOString()} isAppInstalled bundleId=${this.genericUiConfig.bundleId} result=${String(installed)}`,
        ].join('\n') + '\n',
        'utf8',
      );
      if (!installed) {
        throw new Error(`Fixture app is not installed: ${this.genericUiConfig.bundleId}`);
      }
      this.currentStage = 'warmup';
      this.setState('running');
      await this.emitSnapshot();

      const actions = await executeGenericUiSequence({
        driver,
        config: this.genericUiConfig,
        artifactsDirectory,
        onLog: message => this.log('info', 'wda', `Generic WDA: ${message}`),
        onVerified: async (actionId, action) => {
          await this.sessionStateStore.recordGenericAction(profileId, actionId, action.counter);
          this.updateCurrentAction(`Подтверждено: ${actionId}`);
          await this.emitSnapshot();
        },
      });
      const state = this.sessionStateStore.get(profileId)!;
      const report: GenericUiRunReport = {
        passed: true,
        bundleId: this.genericUiConfig.bundleId,
        profileId,
        actions,
        counters: state.dailyCounters,
        artifactsDirectory,
      };
      await writeFile(
        path.join(artifactsDirectory, 'generic-wda-report.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      );
      this.currentStage = 'complete';
      this.updateCurrentAction('Generic WDA fixture завершён');
      this.setState('idle');
      await this.emitSnapshot();
      return report;
    } catch (error) {
      this.currentStage = 'idle';
      this.updateCurrentAction('Generic WDA fixture: preflight failed');
      this.log('error', 'engine', error instanceof Error ? error.message : String(error));
      this.setState('idle');
      await this.emitSnapshot();
      throw error;
    } finally {
      if (driver) {
        try { await driver.deleteSession(); } catch { /* Best-effort fixture cleanup. */ }
      }
      this.setState('idle');
    }
  }

  async runGenericEventExecutorTest(): Promise<GenericEventRunReport> {
    if (process.env.UI_GENERIC_EVENT_TEST !== '1') {
      throw new Error('Generic event executor is disabled');
    }
    if (!this.genericEventConfig.enabled) {
      throw new Error('genericEventExecutor is disabled in runtime-config.json');
    }
    if (this.activeRunId) throw new Error('Cannot run generic event executor while automation is active');

    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const artifactsDirectory = path.join(
      path.dirname(this.screenshotsDirectory),
      `generic-event-${stamp}`,
    );
    this.currentStage = 'connecting';
    this.updateCurrentAction(`Generic target: ${this.genericEventConfig.targetPackageId}`);
    this.setState('connecting');
    await this.emitSnapshot();

    let driver: Driver | null = null;
    try {
      const wda = await this.wdaStatus();
      if (!wda.ready) throw new Error(`WDA is not ready: ${wda.message}`);
      await this.appium.ensureRunning();
      driver = await this.createDriver();
      let installed = true;
      try {
        const state = (await driver.executeScript('mobile: queryAppState', [{
          bundleId: this.genericEventConfig.targetPackageId,
        }])) as number;
        installed = typeof state === 'number' ? state >= 1 : true;
      } catch {
        installed = true;
      }
      await mkdir(artifactsDirectory, { recursive: true });
      await writeFile(
        path.join(artifactsDirectory, 'generic-event-preflight.log'),
        [
          `${new Date().toISOString()} WDA ready=${wda.ready} device=${wda.deviceName ?? 'unknown'}`,
          `${new Date().toISOString()} Appium session=created`,
          `${new Date().toISOString()} isAppInstalled targetPackageId=${this.genericEventConfig.targetPackageId} result=${String(installed)}`,
        ].join('\n') + '\n',
        'utf8',
      );
      if (!installed) {
        throw new Error(`Generic target app is not installed: ${this.genericEventConfig.targetPackageId}`);
      }

      this.currentStage = 'warmup';
      this.setState('running');
      await this.emitSnapshot();
      const executor = new ActionExecutor({
        driver,
        config: this.genericEventConfig,
        artifactsDirectory,
        onLog: message => this.log('info', 'wda', `Generic Event: ${message}`),
        onExecutionSuccess: async hookId => {
          this.genericExecutionSuccessCount += 1;
          this.updateCurrentAction(`Generic hook verified: ${hookId}`);
          await this.emitSnapshot();
        },
      });
      const actions = await executor.runWarmup();
      const report: GenericEventRunReport = {
        passed: true,
        targetPackageId: this.genericEventConfig.targetPackageId,
        executionSuccessCount: actions.length,
        actions,
        artifactsDirectory,
      };
      await writeFile(
        path.join(artifactsDirectory, 'generic-event-report.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      );
      this.currentStage = 'complete';
      this.updateCurrentAction('Generic event executor finished');
      this.setState('idle');
      await this.emitSnapshot();
      return report;
    } catch (error) {
      this.currentStage = 'idle';
      this.updateCurrentAction('Generic event executor: preflight failed');
      this.log('error', 'engine', error instanceof Error ? error.message : String(error));
      this.setState('idle');
      await this.emitSnapshot();
      throw error;
    } finally {
      if (driver) {
        try { await driver.deleteSession(); } catch { /* Best-effort generic cleanup. */ }
      }
      this.setState('idle');
    }
  }

  private async createDriver(
    config?: RunConfig,
    forcedModel?: 'iphone-7-plus' | 'ipad-5th-gen',
  ): Promise<Driver> {
    const targetModel = forcedModel ?? (config?.deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus');
    const profile = getDeviceProfile(targetModel, undefined, config?.localDeviceTarget);
    const isIpad = targetModel === 'ipad-5th-gen';

    const deviceName = isIpad ? 'iPad (5th generation)' : (profile.appiumDeviceName || 'iPhone 11 Pro Max');
    const udid = (isIpad ? null : config?.deviceUdid?.trim()) || profile.defaultUdid;
    const platformVersion = (isIpad ? null : config?.deviceIosVersion?.trim()) || profile.defaultIosVersion;
    const wdaUrl = isIpad
      ? (config?.ipadWdaUrl || 'http://127.0.0.1:8101')
      : (config?.iphoneWdaUrl || WDA_URL);

    const wdaLocalPort = isIpad ? 8101 : 8100;
    const mjpegServerPort = isIpad ? 9101 : 9100;
    const derivedDataSubdir = isIpad ? 'wda-derived-ipad' : 'wda-derived-iphone';
    const derivedDataPath = path.resolve(process.cwd(), 'data', derivedDataSubdir);

    const capabilities = {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': deviceName,
      'appium:platformVersion': platformVersion,
      'appium:udid': udid,
      'appium:webDriverAgentUrl': wdaUrl,
      'appium:wdaRemotePort': 8100,
      'appium:wdaLocalPort': wdaLocalPort,
      'appium:mjpegServerPort': mjpegServerPort,
      'appium:derivedDataPath': derivedDataPath,
      'appium:noReset': true,
      'appium:autoDismissAlerts': process.env.LOCAL_IPHONE_EDITION === '1' ? false : true,
      'appium:waitForQuiescence': false,
      'appium:settings[waitForIdleTimeout]': 0,
      'appium:settings[animationCoolOffTimeout]': 0,
      'appium:newCommandTimeout': process.env.LOCAL_IPHONE_EDITION === '1' ? 1_500 : 300,
    } as Parameters<typeof remote>[0]['capabilities'];

    const driver = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      path: '/',
      logLevel: 'error',
      connectionRetryTimeout: process.env.LOCAL_IPHONE_EDITION === '1' ? 120_000 : UI_WATCHDOG_TIMEOUT_MS,
      // A timed-out local WDA command may still be executing on the phone.
      // Do not replay it automatically: retries can overlap a gesture and
      // turn a two-minute transport failure into an eight-minute stall.
      connectionRetryCount: process.env.LOCAL_IPHONE_EDITION === '1' ? 0 : 3,
      capabilities,
    });
    await (driver as unknown as { updateSettings?: (s: Record<string, unknown>) => Promise<void> })
      .updateSettings?.({
        waitForIdleTimeout: 0, animationCoolOffTimeout: 0,
        // Keep visibility, geometry, state and identifiers used for UI verification.
        ...(process.env.LOCAL_IPHONE_EDITION === '1'
          ? { pageSourceExcludedAttributes: 'accessible,index,focused,hittable,placeholderValue' } : {}),
      })
      .catch(() => {});
    attachDriverOptimizations(driver);
    return driver;
  }

  private async recoverDriverAndApp(
    config: RunConfig,
    currentDriver?: Driver | null,
    forcedModel?: 'iphone-7-plus' | 'ipad-5th-gen',
  ): Promise<Driver> {
    const localUsb = process.env.LOCAL_IPHONE_EDITION === '1';
    // A command already stuck in Appium can also block DELETE /session. Restart
    // the owned local Appium process below to dispose of the stale session.
    if (!localUsb) await currentDriver?.deleteSession?.().catch(() => {});
    const targetModel = forcedModel ?? (config?.deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus');
    const isIpad = targetModel === 'ipad-5th-gen';
    const revived = localUsb
      ? await this.wdaRelay.resurrectDeviceAndWda('сбой команды в сессии Appium').catch(error => {
        this.log('error', 'wda', `[WDA USB] ${error instanceof Error ? error.message : String(error)}`);
        return false;
      })
      : await reviveWda(
      (level, message) => this.log(level, 'wda', message),
      {
        targetDevice: isIpad ? 'ipad' : 'iphone',
        targetUrl: isIpad ? (config.ipadWdaUrl || 'http://127.0.0.1:8101') : undefined,
        onAction: (action) => this.updateCurrentAction(action),
        passcode: config.devicePasscode,
        allowSupremeResurrect: !isIpad,
        allowDeviceReboot: !isIpad,
      },
    );
    if (!revived) {
      this.log('error', 'engine', 'WDA revival ladder failed — aborting pipeline recovery');
      throw new Error(`WDA на ${isIpad ? 'iPad' : 'iPhone'} не отвечает после попыток перезапуска. Проверьте USB-подключение и сертификат WDA на устройстве.`);
    }

    // Verify Appium is responsive before recreating driver session
    if (this.appium) {
      const appiumStatus = await this.appium.status();
      if (localUsb || !appiumStatus.ready) {
        this.log('warn', 'engine', 'Appium недоступен перед созданием драйвера — перезапуск Appium...');
        await this.appium.restart();
      }
    }

    let newDriver: Driver;
    try {
      newDriver = await this.createDriver(config, forcedModel);
    } catch (createErr) {
      this.log(
        'warn',
        'engine',
        `Сбой создания сессии драйвера (${createErr instanceof Error ? createErr.message : String(createErr)}) — перезапуск Appium и повторная попытка...`,
      );
      if (this.appium) {
        await this.appium.restart();
      }
      newDriver = await this.createDriver(config, forcedModel);
    }

    overnightFlightRecorder.setActiveDriver(newDriver);
    await ensureTargetApp(newDriver, config.bundleId);
    return newDriver;
  }

  public async checkDeviceStatuses(configOverride?: RunConfig): Promise<{
    iphone: DeviceStatus;
    ipad: DeviceStatus;
    combined: DeviceStatus;
  }> {
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      const iphone = await readLocalWdaForStatus(this.wdaRelay, Boolean(this.activeRunId)).catch((error): DeviceStatus => ({
        reachable: false,
        ready: false,
        connectionType: 'usb',
        endpointUrl: 'http://127.0.0.1:8100',
        message: error instanceof Error ? error.message : String(error),
      }));
      const ipad: DeviceStatus = { reachable: false, ready: false, message: 'Доступен только iPhone 11 Pro Max.' };
      return { iphone, ipad, combined: iphone };
    }
    const settings = configOverride || normalizeRunConfig(this.store.getSettings());
    const iphoneUrl = settings.iphoneWdaUrl || 'http://127.0.0.1:8100';
    const ipadUrl = settings.ipadWdaUrl || 'http://127.0.0.1:8101';

    const checkUrl = async (url: string, label: string, expectedType: 'iphone' | 'ipad'): Promise<DeviceStatus> => {
      const isLoopback = url.includes('127.0.0.1');
      const connectionType: 'usb' | 'wifi' = isLoopback ? 'usb' : 'wifi';
      try {
        const res = await fetch(`${url}/status`, { signal: AbortSignal.timeout(1_800) });
        if (!res.ok) {
          return {
            reachable: false,
            ready: false,
            message: `${label} WDA не отвечает (HTTP ${res.status})`,
            connectionType,
            endpointUrl: url,
          };
        }
        const b = (await res.json()) as any;
        const deviceName = b.value?.device;
        const isDeviceIpad = (deviceName || '').toLowerCase().includes('ipad');

        // Collision guard: if checking iPhone on loopback and iPad responds
        if (expectedType === 'iphone' && isDeviceIpad) {
          this.wdaRelay.stopProxy();
          this.wdaRelay.freePort();
          return {
            reachable: false,
            ready: false,
            message: `${label}: порт ${url} был перехвачен iPad. Прокси сброшен, ожидание подключения iPhone по USB.`,
            connectionType,
            endpointUrl: url,
          };
        }

        const ready = b.value?.ready === true;
        const connBadge = connectionType === 'usb' ? '🔌 USB' : '📶 Wi-Fi';
        return {
          reachable: true,
          ready,
          message: ready
            ? `${label} готов (${connBadge}: ${url.replace(/^https?:\/\//, '')})`
            : (b.value?.message || `${label} WDA занят`),
          deviceName,
          iosVersion: b.value?.os?.version,
          version: b.value?.build?.version,
          connectionType,
          endpointUrl: url,
        };
      } catch {
        const connLabel = connectionType === 'usb' ? 'USB-кабель' : 'Wi-Fi';
        return {
          reachable: false,
          ready: false,
          message: `${label} недоступен (${connLabel}: ${url})`,
          connectionType,
          endpointUrl: url,
        };
      }
    };

    let iphoneStatus: DeviceStatus;
    if (settings.deviceModel === 'ipad-5th-gen') {
      // iPad-only mode: never poll/heal the iPhone relay (its collision guard
      // could stop proxies / free ports while the iPad session is running).
      iphoneStatus = {
        reachable: false,
        ready: false,
        message: 'iPhone не используется (режим только iPad)',
        connectionType: 'usb',
        endpointUrl: iphoneUrl,
      };
    } else if (this.activeRunId || !iphoneUrl.includes('127.0.0.1')) {
      iphoneStatus = await checkUrl(iphoneUrl, getLocalDevicePreset(settings.localDeviceTarget).label, 'iphone');
    } else {
      iphoneStatus = await this.wdaRelay.ensureRunning();
    }
    iphoneStatus.endpointUrl = iphoneStatus.endpointUrl || iphoneUrl;
    iphoneStatus.connectionType = iphoneStatus.connectionType || (iphoneUrl.includes('127.0.0.1') ? 'usb' : 'wifi');

    const ipadStatus = await checkUrl(ipadUrl, 'iPad 5th Gen', 'ipad');
    ipadStatus.endpointUrl = ipadStatus.endpointUrl || ipadUrl;
    ipadStatus.connectionType = ipadStatus.connectionType || 'wifi';

    let combined: DeviceStatus;
    if (settings.deviceModel === 'both-devices') {
      const bothReady = iphoneStatus.ready && ipadStatus.ready;
      combined = {
        reachable: iphoneStatus.reachable || ipadStatus.reachable,
        ready: bothReady || (iphoneStatus.ready || ipadStatus.ready),
        message: bothReady
          ? 'Гибридный стенд готов: 📱 iPhone (USB) + 📟 iPad (Wi-Fi) подключены'
          : `📱 iPhone [USB]: ${iphoneStatus.ready ? 'готов ✅' : 'не подключен ❌'} | 📟 iPad [Wi-Fi]: ${ipadStatus.ready ? 'готов ✅' : 'не подключен ❌'}`,
        connectionType: 'loopback',
      };
    } else if (settings.deviceModel === 'ipad-5th-gen') {
      combined = ipadStatus;
    } else {
      combined = iphoneStatus;
    }

    return { iphone: iphoneStatus, ipad: ipadStatus, combined };
  }

  public async checkDeviceStatusAndSnapshot(targetDevice?: 'iphone' | 'ipad'): Promise<AppSnapshot> {
    const statuses = await this.checkDeviceStatuses();
    if (targetDevice === 'iphone') {
      const s = statuses.iphone;
      this.log(s.ready ? 'info' : 'warn', 'wda', `[iPhone WDA] ${s.message}`);
    } else if (targetDevice === 'ipad') {
      const s = statuses.ipad;
      this.log(s.ready ? 'info' : 'warn', 'wda', `[iPad WDA] ${s.message}`);
    } else {
      this.log(statuses.iphone.ready ? 'info' : 'warn', 'wda', `[iPhone WDA] ${statuses.iphone.message}`);
      this.log(statuses.ipad.ready ? 'info' : 'warn', 'wda', `[iPad WDA] ${statuses.ipad.message}`);
    }
    return this.snapshot();
  }

  private async wdaStatus(): Promise<DeviceStatus> {
    const statuses = await this.checkDeviceStatuses();
    return statuses.combined;
  }

  private async runDualDevicePipeline(
    config: RunConfig,
    runId: string,
    liveRunDirectory: string,
    startedAt: Date,
  ): Promise<void> {
    let finalStatus: RunRecord['status'] = 'passed';
    let finalError: string | undefined;
    let totalSteps = 0;

    try {
      const statuses = await this.checkDeviceStatuses(config);
      if (!statuses.iphone.ready && !statuses.ipad.ready) {
        throw new Error(
          `Ни одно из устройств не готово к запуску! iPhone: ${statuses.iphone.message}; iPad: ${statuses.ipad.message}`,
        );
      }

      if (config.manageAppium) {
        this.updateCurrentAction('Запуск Appium сервера для двух устройств');
        await this.appium.ensureRunning();
      }

      this.setState('running');
      this.currentStage = 'running';
      this.updateCurrentAction('Запуск трафика на iPhone и iPad (Dual Device Mode)');
      await this.emitSnapshot();

      const deviceActions: { iphone: string; ipad: string } = {
        iphone: statuses.iphone.ready ? 'Инициализация...' : 'Пропущен (нет связи)',
        ipad: statuses.ipad.ready ? 'Инициализация...' : 'Пропущен (нет связи)',
      };

      const updateDualAction = (device: 'iPhone' | 'iPad', action: string) => {
        if (device === 'iPhone') deviceActions.iphone = action;
        else deviceActions.ipad = action;
        this.updateCurrentAction(`📱 [iPhone] ${deviceActions.iphone}  |  📟 [iPad] ${deviceActions.ipad}`);
        void this.emitSnapshot();
      };

      const iphoneConfig: RunConfig = {
        ...config,
        deviceModel: 'iphone-7-plus',
        photosInventoryScope: config.iphonePhotosInventoryScope,
        vpnSwapProfileId: config.iphoneVpnSwapProfileId || config.vpnSwapProfileId,
        operationMode: config.iphoneOperationMode ?? config.operationMode,
        publishConfirmed: config.iphonePublishConfirmed ?? config.publishConfirmed,
        enableShareConfirm: config.iphonePublishConfirmed ?? config.enableShareConfirm,
        profileSelectors: config.profileSelectors,
        activeProfileId: config.activeProfileId,
      };

      const ipadConfig: RunConfig = {
        ...config,
        deviceModel: 'ipad-5th-gen',
        photosInventoryScope: config.ipadPhotosInventoryScope,
        vpnSwapProfileId: config.ipadVpnSwapProfileId || config.vpnSwapProfileId,
        operationMode: config.ipadOperationMode ?? config.operationMode,
        publishConfirmed: config.ipadPublishConfirmed ?? config.publishConfirmed,
        enableShareConfirm: config.ipadPublishConfirmed ?? config.enableShareConfirm,
        profileSelectors: (config.ipadProfileSelectors && config.ipadProfileSelectors.length > 0)
          ? config.ipadProfileSelectors
          : config.profileSelectors,
        activeProfileId: config.ipadActiveProfileId || config.activeProfileId,
      };

      const requiresInventoryBarrier = (workerConfig: RunConfig): boolean =>
        workerConfig.operationMode === 'warmup-publish'
        && ['master-pipeline', 'instagram-feed', 'media-publish'].includes(workerConfig.scenario);
      const barrierParticipants = [
        ...(statuses.iphone.ready && requiresInventoryBarrier(iphoneConfig) ? ['iPhone'] : []),
        ...(statuses.ipad.ready && requiresInventoryBarrier(ipadConfig) ? ['iPad'] : []),
      ];
      const preWarmupBarrier = barrierParticipants.length > 1
        ? createPreWarmupBarrier(barrierParticipants, this.abortController!.signal)
        : undefined;

      const runWorker = async (
        model: 'iphone-7-plus' | 'ipad-5th-gen',
        workerConfig: RunConfig,
        tag: 'iPhone' | 'iPad',
      ): Promise<number> => {
        let workerDriver: Driver | null = null;
        let workerSteps = 0;
        const participatesInInventoryBarrier = barrierParticipants.includes(tag);
        let arrivedAtInventoryBarrier = false;
        try {
          this.log('info', 'engine', `[${tag}] Создание сессии Appium (${model})...`);
          workerDriver = await this.createDriver(workerConfig, model);
          this.log('info', 'engine', `[${tag}] Сессия Appium готова`);

          try {
            const battery = await checkDeviceBattery(workerDriver);
            if (battery.level !== null) {
              const chargingStr = battery.charging ? ' (заряжается ⚡)' : ' (НЕ на зарядке ⚠️)';
              this.log(battery.warning ? 'warn' : 'info', 'engine', `[${tag}] Батарея: ${battery.level}%${chargingStr}`);
              if (battery.warning) this.log('warn', 'engine', `[${tag}] ⚠️ ${battery.warning}`);
            }
          } catch {}

          if (workerConfig.scenario !== 'connection') {
            updateDualAction(tag, 'Запуск Instagram');
            await ensureTargetApp(workerDriver, workerConfig.bundleId);
          }

          const workerRunDirectory = path.join(liveRunDirectory, tag.toLowerCase());
          await mkdir(workerRunDirectory, { recursive: true });

          const workerContext: ScenarioContext = {
            driver: workerDriver,
            config: workerConfig,
            runId: `${runId}_${tag.toLowerCase()}`,
            screenshotsDirectory: workerRunDirectory,
            signal: this.abortController!.signal,
            random: createSeededRandom(workerConfig.seed + (tag === 'iPad' ? 1000 : 0)),
            log: (level: LogEntry['level'], message: string): void =>
              this.log(level, 'engine', `[${tag}] ${message}`),
            mediaHistory: this.mediaHistory,
            videoVault: this.videoVault,
            sessionStateStore: this.sessionStateStore,
            setStage: (stage: ExecutionStage): void => {
              this.currentStage = stage;
              void this.emitSnapshot();
            },
            setCurrentAction: (action: string): void => {
              updateDualAction(tag, action);
            },
            setPlannedAction: (action: string | null): void => {
              this.setPlannedAction(action);
            },
            setActionPipeline: (current: string, planned: string | null, queue?: string[]): void => {
              this.setActionPipeline(current, planned, queue);
            },
            onMediaPreflightProgress: (progress: MediaPreflightStatus): void => {
              this.updateMediaPreflightProgress(progress);
            },
            checkpointStore: this.checkpointStore,
            onSessionState: (): void => {
              void this.emitSnapshot();
            },
            enduranceConfig: this.enduranceConfig,
            validationEventState: {
              searchDone: false,
              commentsDone: false,
              likesCount: 0,
              repostsCount: 0,
              commentsCount: 0,
            },
            networkCheckpoint: async (): Promise<void> => {
              await this.runNetworkCheckpoint(workerContext);
            },
            ...(participatesInInventoryBarrier && preWarmupBarrier ? {
              preWarmupBarrier: async (): Promise<void> => {
                arrivedAtInventoryBarrier = true;
                await preWarmupBarrier.arrive(tag);
              },
            } : {}),
          };

          if (workerConfig.scenario === 'connection') {
            const sz = await workerDriver.getWindowSize();
            workerSteps += 1;
            this.log('info', 'engine', `[${tag}] Связь установлена; экран ${sz.width}x${sz.height}`);
            updateDualAction(tag, 'Связь проверена');
          } else {
            updateDualAction(tag, 'Запуск Daily QA Pipeline');
            workerSteps += await runMasterPipeline(workerContext);
            updateDualAction(tag, 'Прогон завершен');
          }

          this.log('info', 'engine', `[${tag}] Завершил цикл успешно (${workerSteps} шагов)`);
          return workerSteps;
        } catch (err) {
          if (participatesInInventoryBarrier && preWarmupBarrier && !arrivedAtInventoryBarrier) {
            preWarmupBarrier.fail(err);
          }
          const msg = err instanceof Error ? err.message : String(err);
          this.log('error', 'engine', `[${tag}] Ошибка воркера: ${msg}`);
          updateDualAction(tag, `Ошибка: ${msg}`);
          throw err;
        } finally {
          if (participatesInInventoryBarrier && preWarmupBarrier && !arrivedAtInventoryBarrier) {
            preWarmupBarrier.fail(new Error(`${tag} worker ended before startup inventory barrier.`));
          }
          if (workerDriver) {
            try { await workerDriver.deleteSession(); } catch {}
          }
        }
      };

      const tasks: Promise<number>[] = [];
      if (statuses.iphone.ready) {
        tasks.push(runWorker('iphone-7-plus', iphoneConfig, 'iPhone'));
      } else {
        this.log('warn', 'engine', `[iPhone] Пропущен при старте Dual-режима: ${statuses.iphone.message}`);
      }

      if (statuses.ipad.ready) {
        tasks.push(runWorker('ipad-5th-gen', ipadConfig, 'iPad'));
      } else {
        this.log('warn', 'engine', `[iPad] Пропущен при старте Dual-режима: ${statuses.ipad.message}`);
      }

      const results = await Promise.allSettled(tasks);
      const errors: string[] = [];
      for (const res of results) {
        if (res.status === 'fulfilled') {
          totalSteps += res.value;
        } else {
          errors.push(res.reason instanceof Error ? res.reason.message : String(res.reason));
        }
      }

      if (this.abortController?.signal.aborted || this.stopRequested) {
        finalStatus = 'stopped';
      } else if (errors.length > 0 && totalSteps === 0) {
        finalStatus = 'failed';
        finalError = errors.join('; ');
      } else if (totalSteps === 0 && config.scenario === 'master-pipeline') {
        finalStatus = 'failed';
        finalError = 'Ни один шаг сценария не был выполнен (0 шагов).';
      } else {
        finalStatus = 'passed';
      }
    } catch (err) {
      finalStatus = (this.abortController?.signal.aborted || this.stopRequested) ? 'stopped' : 'failed';
      finalError = err instanceof Error ? err.message : String(err);
      this.log('error', 'engine', `Dual device pipeline error: ${finalError}`);
    } finally {
      const finishedAt = new Date();
      const run: RunRecord = {
        id: runId,
        scenario: config.scenario,
        status: finalStatus,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        steps: totalSteps,
        seed: config.seed,
        ...(finalError ? { error: finalError } : {}),
      };

      await this.store.addRun(run);
      overnightFlightRecorder.recordRunFinish(runId, finalStatus, run.durationMs);
      this.wdaRelay.setRunActive?.(false);
      this.wdaRelay.stopAutoHealSentinel();
      this.stopStallWatchdog();
      this.activeRunId = null;
      this.abortController = null;
      this.runStartedAt = null;
      this.currentActionStartedAt = null;
      this.currentActionTotalSeconds = null;
      this.currentAction = finalStatus === 'passed'
        ? `Dual прогон завершён (шагов: ${totalSteps})`
        : finalStatus === 'stopped'
          ? 'Dual прогон приостановлен'
          : `Ошибка Dual прогона: ${finalError ?? 'неизвестно'}`;
      this.setState('idle');
      this.emit('run-finished', run);
      await this.emitSnapshot();
    }
  }

  private async captureFailureArtifacts(driver: Driver, runId: string): Promise<void> {
    try {
      const directory = path.join(this.artifactsRoot, runId);
      await mkdir(directory, { recursive: true });
      // HARD-TIMEOUT WRAP (2026-09-07 audit): this runs in the engine's own
      // catch block — if the transport is dead, bare saveScreenshot/getPageSource
      // here froze the engine AFTER the failure was already handled.
      try {
        await withHardTimeout(async () => {
          await driver.saveScreenshot(path.join(directory, 'failure.png'));
          await writeFile(path.join(directory, 'page-source.xml'), await driver.getPageSource(), 'utf8');
        }, ARTIFACT_CAPTURE_TIMEOUT_MS, undefined, () =>
          this.log('warn', 'engine', 'Failure artifact capture timed out (transport unresponsive)'));
      } catch {
        try {
          const config = this.store.getSettings();
          const targetUdid = config?.deviceUdid?.trim() || DEVICE_UDID;
          const { execSync } = await import('node:child_process');
          const tideviceCmd = process.platform === 'win32' ? 'py -m tidevice' : 'tidevice';
          execSync(`${tideviceCmd} -u ${targetUdid} screenshot "${path.join(directory, 'failure.png')}"`, { windowsHide: true, timeout: 15_000 });
        } catch {}
      }
      this.log('info', 'engine', `Failure artifacts saved to ${directory}`);
    } catch (error) {
      this.log('warn', 'engine', `Unable to save failure artifacts: ${String(error)}`);
    }
  }

  private async runNetworkCheckpoint(context?: ScenarioContext): Promise<void> {
    if (process.env.LOCAL_IPHONE_EDITION === '1') return;
    const previousIp = this.externalIp;
    this.updateCurrentAction('Смена IP (Режим самолёта) [1/15с]', 15);
    await this.emitSnapshot();

    try {
      if (context && context.driver) {
        this.log('info', 'engine', `Triggering physical Airplane Mode IP rotation on device (Current IP: ${previousIp ?? 'unknown'})`);
        const rotationResult = await rotateIpViaAirplaneMode(context);
        if (rotationResult.newIp) {
          this.externalIp = rotationResult.newIp;
          this.externalIpMessage = rotationResult.message;
        }
      }

      const attempts = await waitForServiceRecovery(async () => {
        const [wda, external] = await Promise.all([this.wdaStatus(), resolveExternalIp()]);
        if (external.ip) {
          this.externalIp = external.ip;
          this.externalIpMessage = external.message;
        }
        return wda.ready;
      }, { timeoutMs: 20_000, intervalMs: 2_000 });

      this.log(
        'info',
        'engine',
        `Network checkpoint passed after ${attempts} probe(s); IP ${previousIp ?? 'unknown'} → ${this.externalIp ?? 'unknown'}`,
      );
    } catch (error) {
      this.log('warn', 'engine', `Network checkpoint notice: ${String(error)}. Proceeding with profile rotation.`);
    }
    await this.emitSnapshot();
  }

  private setState(state: EngineState): void {
    this.state = state;
    overnightFlightRecorder.setActiveStage(this.currentStage);
  }

  private updateCurrentAction(action: string, totalSeconds: number | null = null): void {
    this.currentAction = action;
    this.currentActionStartedAt = new Date().toISOString();
    this.currentActionTotalSeconds = totalSeconds ?? null;
    overnightFlightRecorder.setActiveAction(action);
  }

  private updateMediaPreflightProgress(progress: MediaPreflightStatus): void {
    const key = `${progress.deviceId}::${progress.profileId?.toLowerCase() ?? 'device'}`;
    this.mediaPreflightByDevice.set(key, {
      ...progress,
      updatedAt: new Date().toISOString(),
    });
    void this.emitSnapshot();
  }

  public setPlannedAction(action: string | null): void {
    this.plannedAction = action;
    void this.emitSnapshot();
  }

  public setActionPipeline(current: string, planned: string | null, queue: string[] = []): void {
    this.updateCurrentAction(current);
    this.plannedAction = planned;
    this.actionQueue = queue;
    void this.emitSnapshot();
  }

  private log(level: LogEntry['level'], source: LogEntry['source'], rawMessage: string): void {
    const message = rawMessage.replace(/\u001B\[[0-9;]*[a-zA-Z]/gu, '').trim();
    if (!message) return;
    // Heartbeat: ANY log line proves the pipeline is alive.
    this.lastActivityAt = Date.now();
    const entry: LogEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.splice(0, this.logs.length - 300);
    this.emit('log', entry);
    overnightFlightRecorder.recordLog(entry);
  }

  /** Start the stall watchdog for an active run. */
  private startStallWatchdog(runId: string): void {
    this.stopStallWatchdog();
    this.lastActivityAt = Date.now();
    this.stallAborted = false;
    this.stallTimer = setInterval(() => {
      if (this.stallAborted) return;
      const silentFor = Date.now() - this.lastActivityAt;
      const limit = process.env.LOCAL_IPHONE_EDITION === '1' ? 15 * 60_000 : AutomationEngine.STALL_LIMIT_MS;
      if (silentFor < limit) return;
      this.stallAborted = true;
      void overnightFlightRecorder.recordAnomaly(
        `GLOBAL_STALL: ${Math.round(silentFor / 1000)}s без логов`,
        undefined,
        { silentForSeconds: Math.round(silentFor / 1000), runId },
      );
      this.log(
        'error',
        'engine',
        `GLOBAL STALL: ни одного лога за ${Math.round(silentFor / 1000)}с — конвейер завис на мёртвом транспорте. Принудительный abort прогона ${runId} для авто-восстановления (пересоздание драйвера + продолжение с того же места).`,
      );
      // The resilient master-pipeline wrapper treats the resulting abort as a
      // recoverable transport failure and re-creates the driver.
      this.abortController?.abort(new Error(`Global stall watchdog: ${limit / 1000}s без логов`));
    }, AutomationEngine.STALL_POLL_MS);
  }

  private stopStallWatchdog(): void {
    if (this.stallTimer) {
      clearInterval(this.stallTimer);
      this.stallTimer = null;
    }
  }

  async discoverAccountsOnDevice(forcedModel?: 'iphone-7-plus' | 'ipad-5th-gen'): Promise<string[]> {
    if (this.activeRunId) throw new Error('Cannot discover accounts while automation is active');
    const settings = normalizeRunConfig(this.store.getSettings());
    const statuses = await this.checkDeviceStatuses(settings);
    if (!statuses.combined.ready) throw new Error(`WDA is not ready: ${statuses.combined.message}`);

    const discoverOn = async (model: 'iphone-7-plus' | 'ipad-5th-gen'): Promise<string[]> => {
      const isIpad = model === 'ipad-5th-gen';
      this.log('info', 'engine', `Probing connected ${isIpad ? 'iPad' : 'iPhone'} for logged-in Instagram accounts...`);
      const wdaUrl = isIpad ? (settings.ipadWdaUrl || 'http://127.0.0.1:8101') : (settings.iphoneWdaUrl || 'http://127.0.0.1:8100');
      try {
        const wda = new WdaDirectClient(wdaUrl);
        const fastAccounts = await discoverDeviceAccounts(wda, (msg) => this.log('info', 'engine', msg));
        if (fastAccounts.length > 0) {
          return filterLocalIphoneDiscoveredAccounts(fastAccounts, undefined, settings.localDeviceTarget);
        }
      } catch (err: any) {
        this.log('warn', 'engine', `Direct WDA drawer probing failed, falling back to Appium: ${err.message}`);
      }

      await this.appium.ensureRunning();
      let driver: Driver | null = null;
      try {
        driver = await this.createDriver(settings, model);
        await ensureTargetApp(driver, 'com.burbn.instagram');
        const profileTab = await driver.$('~profile-tab');
        if (await profileTab.isDisplayed().catch(() => false)) {
          await clickDisplayed(driver, '~profile-tab');
          await delay(1_500, new AbortController().signal);
        }

        const headerTitle = await driver.$(instagramSelectors.account.switcher);
        let headerUser: string | null = null;
        if (await headerTitle.isDisplayed().catch(() => false)) {
          headerUser = (await headerTitle.getAttribute('label')) ?? (await headerTitle.getAttribute('name'));
          await clickDisplayed(driver, instagramSelectors.account.switcher);
          await delay(2_000, new AbortController().signal);
        } else if (await profileTab.isDisplayed().catch(() => false)) {
          this.log('info', 'engine', 'Header title not exposed; using profile tab long-press gesture');
          await driver.touchAction([{ action: 'longPress', element: (await profileTab) as never }, { action: 'release' }]);
          await delay(2_000, new AbortController().signal);
        }

        const source = await driver.getPageSource();
        const discoveredSet = new Set<string>();

        if (headerUser) {
          const cleanHeader = extractProfileFromSelector(headerUser);
          if (cleanHeader) discoveredSet.add(cleanHeader);
        }

        const labelMatches = source.matchAll(/label="Профиль \(INSTAGRAM\),\s*([^"]+)"/g);
        for (const match of labelMatches) {
          const username = extractProfileFromSelector(match[1]?.split(',')[0] ?? '');
          if (username) discoveredSet.add(username);
        }

        const nameMatches = source.matchAll(/name="Профиль \(INSTAGRAM\),\s*([^"]+)"/g);
        for (const match of nameMatches) {
          const username = extractProfileFromSelector(match[1]?.split(',')[0] ?? '');
          if (username) discoveredSet.add(username);
        }

        await dismissReelsOverlay({ driver, log: () => {}, signal: new AbortController().signal } as unknown as Parameters<typeof dismissReelsOverlay>[0]).catch(() => {});
        return filterLocalIphoneDiscoveredAccounts(Array.from(discoveredSet), undefined, settings.localDeviceTarget);
      } finally {
        if (driver) {
          try { await driver.deleteSession(); } catch {}
        }
      }
    };

    let allDiscovered: string[] = [];
    try {
      const targetModel = forcedModel ?? settings.deviceModel;
      if (targetModel === 'both-devices') {
        let iphoneAccounts: string[] = [];
        let ipadAccounts: string[] = [];
        if (statuses.iphone.ready) {
          try { iphoneAccounts = await discoverOn('iphone-7-plus'); } catch {}
        }
        if (statuses.ipad.ready) {
          try { ipadAccounts = await discoverOn('ipad-5th-gen'); } catch {}
        }
        allDiscovered = Array.from(new Set([...iphoneAccounts, ...ipadAccounts]));
        const current = normalizeRunConfig(this.store.getSettings());
        await this.store.saveSettings({
          ...current,
          ...(iphoneAccounts.length > 0 ? { profileSelectors: profilesToSelectors(iphoneAccounts) } : {}),
          ...(ipadAccounts.length > 0 ? {
            ipadProfileSelectors: profilesToSelectors(ipadAccounts),
            ipadActiveProfileId: ipadAccounts[0],
          } : {}),
        });
      } else if (targetModel === 'ipad-5th-gen') {
        allDiscovered = await discoverOn('ipad-5th-gen');
        if (allDiscovered.length > 0) {
          const profileSelectors = profilesToSelectors(allDiscovered);
          const current = normalizeRunConfig(this.store.getSettings());
          await this.store.saveSettings({
            ...current,
            ipadProfileSelectors: profileSelectors,
            ipadActiveProfileId: allDiscovered[0] ?? current.ipadActiveProfileId,
          });
        }
      } else {
        allDiscovered = await discoverOn('iphone-7-plus');
        if (allDiscovered.length > 0) {
          const profileSelectors = profilesToSelectors(allDiscovered);
          const current = normalizeRunConfig(this.store.getSettings());
          const dbDeviceKey = process.env.LOCAL_IPHONE_EDITION === '1' && current.localDeviceTarget === 'iphone-7-plus'
            ? 'iphone-7-plus-actual'
            : 'iphone-7-plus';
          await this.recapDb.syncDeviceAccounts(dbDeviceKey, allDiscovered, 'device_discovery').catch(() => {});
          await this.store.saveSettings({
            ...current,
            profileSelectors,
            activeProfileId: allDiscovered.includes(current.activeProfileId) ? current.activeProfileId : (allDiscovered[0] ?? current.activeProfileId),
          });
          this.sessionStateStore.setActiveProfileId(allDiscovered.includes(current.activeProfileId) ? current.activeProfileId : (allDiscovered[0] ?? current.activeProfileId));
        }
      }

      this.log('info', 'engine', `Discovered ${allDiscovered.length} Instagram account(s): @${allDiscovered.join(', @')}`);
      await this.emitSnapshot();
      return allDiscovered;
    } catch (error) {
      this.log('warn', 'engine', `Device account discovery failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  async analyzeAccountsReach(): Promise<AccountsReachAnalysisResult> {
    if (this.activeRunId) {
      throw new Error('Нельзя запустить анализ охватов во время активного прогона');
    }
    this.log('info', 'engine', 'Запуск детального анализа охватов, видео и вовлеченности по всем аккаунтам...');

    let driver: Driver | null = null;
    try {
      const wda = await this.wdaStatus();
      if (wda.ready) {
        await this.appium.ensureRunning().catch(() => {});
        driver = await this.createDriver().catch(() => null);
      }
    } catch {
      // Best-effort device connection; offline analysis operates reliably with media history and session telemetry
    }

    try {
      const result = await this.reachAnalyzer.analyze(driver);
      this.lastReachAnalysis = result;
      this.log(
        'info',
        'engine',
        `Анализ охватов завершён: ${result.totalAccounts} акк., отстающих: ${result.underperformingCount}, ср. балл: ${result.averagePerformanceScore}%. Очередь пересчитана! 📊`,
      );
      await this.emitSnapshot();
      return result;
    } finally {
      if (driver) {
        try { await driver.deleteSession(); } catch {}
      }
    }
  }

  async setProfileVpnServer(profileId: string, server: string): Promise<AppSnapshot> {
    await this.sessionStateStore.setAssignedVpnServer(profileId, server);
    this.log('info', 'engine', `Assigned US VPN server "${server}" to profile @${profileId}`);
    const snapshot = await this.snapshot();
    this.emit('snapshot', snapshot);
    return snapshot;
  }

  private async emitSnapshot(): Promise<void> {
    this.emit('snapshot', await this.snapshot());
  }

  private profileIdsForConfig(config: RunConfig): string[] {
    const selectorProfiles = selectorsToProfiles(config.profileSelectors);
    const main = process.env.LOCAL_IPHONE_EDITION === '1' ? normalizeInstagramHandle(config.localMainProfileId ?? '') : '';
    const policy = getLocalAccountPolicy(config.localDeviceTarget);
    if (process.env.LOCAL_IPHONE_EDITION === '1' && config.scenario === 'master-pipeline' && (main || policy === 'all-discovered')) {
      return localIphoneRotationProfiles(selectorProfiles, main, policy);
    }
    const profiles = config.profileMode === 'rotate-all' && selectorProfiles.length > 0
      ? selectorProfiles
      : [config.activeProfileId.trim().toLocaleLowerCase()];
    // The dedicated VPN swap account is managed separately (IP rotation only).
    const swapProfileId = resolveEffectiveVpnSwapProfileId(config);
    return profiles.filter(Boolean).filter(id => id !== main && id !== swapProfileId);
  }

  private async resetProfilesForNewRun(profileIds: string[], config: RunConfig): Promise<void> {
    if (profileIds.length === 0) throw new Error('В настройках нет профилей для нового QA-прогона');
    const day = localDateKey();
    for (const profileId of profileIds) {
      const schedule = process.env.LOCAL_IPHONE_EDITION === '1'
        ? localWarmupSchedule(config.operationMode, day, this.sessionStateStore.get(profileId), { forceFreshPlan: true })
        : createDailySchedule(config.operationMode);
      await this.sessionStateStore.beginNewRun(profileId, day, schedule);
    }
    this.sessionStateStore.setActiveProfileId(profileIds[0]!);
  }

  /**
   * Returns registered active farm accounts from SQLite database.
   */
  async getAllKnownFarmAccounts(deviceModel?: 'iphone-7-plus' | 'ipad-5th-gen'): Promise<string[]> {
    await this.recapDb.initialize();
    const dbAccounts = await this.recapDb.getRegisteredAccounts(deviceModel);
    if (dbAccounts.length > 0) {
      return dbAccounts;
    }

    const settings = normalizeRunConfig(this.store.getSettings());
    const isIpad = deviceModel === 'ipad-5th-gen';
    const selectors = isIpad ? (settings.ipadProfileSelectors ?? []) : (settings.profileSelectors ?? []);
    return selectorsToProfiles(selectors);
  }

  /**
   * Synchronizes active farm accounts into RunStore settings if settings are empty.
   */
  async syncAndMigrateFarmAccounts(): Promise<string[]> {
    const known = await this.getAllKnownFarmAccounts();
    try {
      const currentSettings = normalizeRunConfig(this.store.getSettings());
      const currentProfiles = selectorsToProfiles(currentSettings.profileSelectors ?? []);
      if (currentProfiles.length === 0 && known.length > 0) {
        await this.store.saveSettings({
          ...currentSettings,
          profileSelectors: profilesToSelectors(known),
          activeProfileId: currentSettings.activeProfileId || known[0] || '',
        });
      }
    } catch {}
    return known;
  }

  /**
   * Ensures WDA is reachable and ready on the target device before making direct WDA calls,
   * checking configured URL, dynamically resolving network endpoint (Wi-Fi/LAN), or triggering reviveWda.
   */
  private async ensureWdaReadyForDirectClient(
    targetModel: 'iphone-7-plus' | 'ipad-5th-gen',
    preferredUrl?: string,
    passcode?: string,
    overrideDeviceLabel?: string,
  ): Promise<string> {
    const isIpad = targetModel === 'ipad-5th-gen';
    const deviceLabel = overrideDeviceLabel || (isIpad ? 'iPad (5th gen)' : 'iPhone 11 Pro Max');

    let relayEnsureError: string | null = null;
    if (!isIpad) {
      await this.wdaRelay.ensureRunning().catch((err: unknown) => {
        relayEnsureError = err instanceof Error ? err.message : String(err);
      });
    }

    let candidateUrl = preferredUrl || (isIpad ? 'http://127.0.0.1:8101' : 'http://127.0.0.1:8100');

    // 1. Quick probe of preferred URL
    let probe = await probeWdaReady(2_000, candidateUrl, isIpad);
    if (probe.ready) {
      return candidateUrl;
    }

    // 2. Try resolving via active endpoint resolver (checks cache and LAN like 192.168.1.39:8100)
    try {
      const resolved = await resolveActiveWdaEndpoint({
        targetDevice: isIpad ? 'ipad' : 'iphone',
        allowFullScan: false,
      });
      if (resolved?.url) {
        probe = await probeWdaReady(2_000, resolved.url, isIpad);
        if (probe.ready) {
          this.log('info', 'engine', `[WDA Discovery] WDA на ${deviceLabel} обнаружен по адресу ${resolved.url} (${resolved.networkType})`);
          return resolved.url;
        }
      }
    } catch {}

    // 3. Attempt revival ladder
    this.log('warn', 'engine', `[WDA Guard] WDA на ${deviceLabel} (${candidateUrl}) не отвечает — запуск восстановления...`);
    const revived = await reviveWda(
      (level, msg) => this.log(level, 'wda', msg),
      {
        targetDevice: isIpad ? 'ipad' : 'iphone',
        targetUrl: candidateUrl,
        passcode,
        allowSupremeResurrect: !isIpad,
        allowDeviceReboot: false,
        totalBudgetMs: 25_000,
        onAction: (act) => this.updateCurrentAction(act),
      },
    );

    if (revived) {
      probe = await probeWdaReady(2_500, candidateUrl, isIpad);
      if (probe.ready) return candidateUrl;

      // Re-check dynamic resolved endpoint after revival
      try {
        const reResolved = await resolveActiveWdaEndpoint({ targetDevice: isIpad ? 'ipad' : 'iphone' });
        if (reResolved?.url) {
          const reProbe = await probeWdaReady(2_000, reResolved.url, isIpad);
          if (reProbe.ready) return reResolved.url;
        }
      } catch {}
    }

    // Final probe
    probe = await probeWdaReady(2_000, candidateUrl, isIpad);
    if (probe.ready) {
      return candidateUrl;
    }

    const detail = relayEnsureError ? ` (${relayEnsureError})` : '';
    throw new Error(`WDA на ${deviceLabel} недоступен (${candidateUrl})${detail}. Проверьте USB/Wi-Fi подключение и службу WDA на устройстве.`);
  }

  /**
   * Preflight verification: checks whether accounts registered in SQLite DB match
   * accounts actually present in Instagram on the target device.
   * If discrepancy is detected, run must be aborted immediately.
   */
  async validateDeviceAccountsMatchSqlDb(
    config: RunConfig,
    forcedModel?: 'iphone-7-plus' | 'ipad-5th-gen'
  ): Promise<{
    valid: boolean;
    deviceModel: 'iphone-7-plus' | 'ipad-5th-gen';
    deviceAccounts: string[];
    dbAccounts: string[];
    missingInDb: string[];
    missingOnDevice: string[];
    activeAccountOnDevice: string | null;
    invalidSwapAccount: string | null;
  }> {
    const targetModel: 'iphone-7-plus' | 'ipad-5th-gen' =
      forcedModel ?? (config.deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus');
    const isIpad = targetModel === 'ipad-5th-gen';
    const deviceLabel = isIpad ? 'iPad (5th gen)' : getLocalDevicePreset(config.localDeviceTarget).label;
    const dbDeviceKey = !isIpad && process.env.LOCAL_IPHONE_EDITION === '1' && config.localDeviceTarget === 'iphone-7-plus'
      ? 'iphone-7-plus-actual'
      : targetModel;

    this.log('info', 'engine', `[Preflight Check] Сверка аккаунтов на ${deviceLabel} с базой данных SQL...`);
    this.updateCurrentAction(`Сверка аккаунтов на ${deviceLabel} с базой SQL`);

    // 1. Get accounts registered in SQLite DB for this specific device model
    let dbAccounts = await this.recapDb.getRegisteredAccounts(dbDeviceKey);
    let dbClean = Array.from(new Set(dbAccounts.map(a => a.toLowerCase().trim().replace(/^@+/u, '')).filter(a => a.length > 0)));

    // Bootstrap fallback: if target model has no active accounts in DB yet, seed from config selectors
    if (dbClean.length === 0) {
      const configSelectors = isIpad
        ? (config.ipadProfileSelectors && config.ipadProfileSelectors.length > 0 ? config.ipadProfileSelectors : [])
        : (config.profileSelectors && config.profileSelectors.length > 0 ? config.profileSelectors : []);
      const configuredProfiles = selectorsToProfiles(configSelectors);
      if (configuredProfiles.length > 0) {
        await this.recapDb.syncDeviceAccounts(dbDeviceKey, configuredProfiles, 'config_bootstrap').catch(() => {});
        dbAccounts = configuredProfiles;
        dbClean = Array.from(new Set(dbAccounts.map(a => a.toLowerCase().trim().replace(/^@+/u, '')).filter(a => a.length > 0)));
      }
    }

    // 2. Discover accounts physically on the device via WdaDirectClient with endpoint resolution & revival
    const preferredUrl = isIpad ? (config.ipadWdaUrl || 'http://127.0.0.1:8101') : (config.iphoneWdaUrl || 'http://127.0.0.1:8100');
    let effectiveWdaUrl: string;
    try {
      effectiveWdaUrl = await this.ensureWdaReadyForDirectClient(targetModel, preferredUrl, config.devicePasscode, deviceLabel);
    } catch (err: any) {
      this.log('warn', 'engine', `[Preflight Check] WDA не готов на ${deviceLabel}: ${err.message}`);
      throw new Error(`Не удалось опросить Instagram на ${deviceLabel}: ${err.message}`);
    }

    // Wake and unlock screen first
    try {
      await directWdaUnlock(effectiveWdaUrl, {
        passcode: config.devicePasscode,
        log: (_lvl: string, msg: string) => this.log('info', 'engine', msg),
      });
      await new Promise(r => setTimeout(r, 1000));
    } catch {}

    const wda = new WdaDirectClient(effectiveWdaUrl);

    let discovery;
    try {
      discovery = await discoverDeviceAccountsDetailed(wda, (msg) => this.log('info', 'engine', msg));
    } catch (err: any) {
      if (dbClean.length > 0) {
        this.log('warn', 'engine', `[Preflight Check] WDA опрос Instagram завершился с предупреждением (${err.message}), но аккаунты есть в базе SQL. Используем данные базы.`);
        discovery = {
          accounts: dbClean.map(h => ({ handle: h, isActive: false, label: h })),
          activeAccount: null,
          drawerOpenedSuccessfully: false,
          rawHandles: dbClean,
        };
      } else {
        this.log('warn', 'engine', `[Preflight Check] Не удалось автоматически считать аккаунты с ${deviceLabel} через WDA: ${err.message}`);
        throw new Error(`Не удалось опросить Instagram на ${deviceLabel}: ${err.message}`);
      }
    }

    if (!discovery.drawerOpenedSuccessfully && discovery.rawHandles.length === 0) {
      if (discovery.activeAccount) {
        discovery.rawHandles = [discovery.activeAccount];
      } else if (dbClean.length > 0) {
        this.log('warn', 'engine', `[Preflight Check] Не удалось открыть шторку переключения на ${deviceLabel} (возможно, открыт диалог или капча). Используем аккаунты из базы SQL (${dbClean.join(', ')}).`);
        discovery.rawHandles = dbClean;
      } else {
        throw new Error(`Не удалось открыть шторку переключения аккаунтов на ${deviceLabel}.`);
      }
    }

    let devClean = Array.from(new Set(discovery.rawHandles.map(a => a.toLowerCase().trim().replace(/^@+/u, '')).filter(a => a.length > 0)));
    if (!discovery.drawerOpenedSuccessfully && dbClean.length > 0) {
      // When drawer could not be opened, we may only see the active foreground account. Merge with registered DB accounts.
      devClean = Array.from(new Set([...devClean, ...dbClean]));
    }

    // 3. Compute discrepancies
    const dbSet = new Set(dbClean);
    const devSet = new Set(devClean);

    const configuredTargets = process.env.LOCAL_IPHONE_EDITION === '1'
      && (config.localMainProfileId || config.localDeviceTarget === 'iphone-7-plus')
      ? this.profileIdsForConfig(config)
      : [];
    const targets = configuredTargets.length > 0 ? configuredTargets : null;
    const missingInDb = (targets ?? devClean).filter(a => !dbSet.has(a));
    const missingOnDevice = (targets ?? dbClean).filter(a => !devSet.has(a));

    const swapProfileId = isIpad
      ? (config.ipadVpnSwapProfileId || config.vpnSwapProfileId)
      : (config.iphoneVpnSwapProfileId || config.vpnSwapProfileId);
    const cleanSwap = swapProfileId?.toLowerCase().trim().replace(/^@+/u, '');
    const invalidSwapAccount = (cleanSwap && !devSet.has(cleanSwap)) ? cleanSwap : null;

    const valid = missingInDb.length === 0 && missingOnDevice.length === 0 && !invalidSwapAccount;

    return {
      valid,
      deviceModel: targetModel,
      deviceAccounts: devClean,
      dbAccounts: dbClean,
      missingInDb,
      missingOnDevice,
      activeAccountOnDevice: discovery.activeAccount,
      invalidSwapAccount,
    };
  }

  /**
   * Synchronizes physically present device accounts into SQLite DB accounts table and RunStore settings,
   * calculating a full diff (added, removed, retained) and clearing stale VPN swap accounts.
   */
  async syncDeviceAccountsWithDb(
    deviceModel: 'iphone-7-plus' | 'ipad-5th-gen'
  ): Promise<{
    count: number;
    accounts: string[];
    diff: DeviceAccountsSyncDiff;
    clearedSwapAccount: string | null;
    activeAccount: string | null;
  }> {
    if (this.activeRunId) {
      throw new Error('Нельзя выполнять синхронизацию аккаунтов во время активного прогона фермы. Сначала остановите прогон.');
    }
    const isIpad = deviceModel === 'ipad-5th-gen';
    const settings = normalizeRunConfig(this.store.getSettings());
    const preferredUrl = isIpad ? (settings.ipadWdaUrl || 'http://127.0.0.1:8101') : (settings.iphoneWdaUrl || 'http://127.0.0.1:8100');

    let effectiveWdaUrl: string;
    try {
      effectiveWdaUrl = await this.ensureWdaReadyForDirectClient(deviceModel, preferredUrl, settings.devicePasscode);
    } catch (err: any) {
      throw new Error(`Не удалось связаться с WDA на ${isIpad ? 'iPad' : 'iPhone'}: ${err.message}`);
    }

    // Wake and unlock screen first
    try {
      await directWdaUnlock(effectiveWdaUrl, {
        passcode: settings.devicePasscode,
        log: (_lvl: string, msg: string) => this.log('info', 'engine', msg),
      });
      await new Promise(r => setTimeout(r, 1000));
    } catch {}

    const wda = new WdaDirectClient(effectiveWdaUrl);

    this.log('info', 'engine', `[Sync Accounts] Опрос Instagram на ${isIpad ? 'iPad' : 'iPhone'} для синхронизации с базой SQL...`);
    const discovery = await discoverDeviceAccountsDetailed(wda, (msg) => this.log('info', 'engine', msg));
    const cleanList = Array.from(new Set(discovery.rawHandles.map(a => a.toLowerCase().trim().replace(/^@+/u, '')).filter(a => a.length > 0)));

    if (cleanList.length === 0 && !discovery.drawerOpenedSuccessfully) {
      throw new Error(`Не удалось открыть шторку аккаунтов Instagram на ${deviceModel}.`);
    }

    if (cleanList.length === 0) {
      throw new Error(`На устройстве не обнаружено активных аккаунтов Instagram.`);
    }

    // 1. Sync with SQLite DB accounts table with diff calculation
    const diff = await this.recapDb.syncDeviceAccounts(deviceModel, cleanList, 'device_sync');

    // 2. Check and clean up orphaned VPN swap profile if deleted from device
    let clearedSwapAccount: string | null = null;
    const current = normalizeRunConfig(this.store.getSettings());
    const selectors = profilesToSelectors(cleanList);

    if (isIpad) {
      let ipadSwap = current.ipadVpnSwapProfileId;
      if (ipadSwap && !cleanList.includes(ipadSwap.toLowerCase().replace(/^@+/u, ''))) {
        clearedSwapAccount = ipadSwap;
        ipadSwap = '';
        this.log('warn', 'engine', `[Sync Accounts] 🛡 Устаревший VPN-свап аккаунт @${clearedSwapAccount} удалён из настроек iPad, так как отсутствует на устройстве.`);
      }

      const active = (current.ipadActiveProfileId && cleanList.includes(current.ipadActiveProfileId))
        ? current.ipadActiveProfileId
        : (discovery.activeAccount || cleanList[0] || '');

      await this.store.saveSettings({
        ...current,
        ipadProfileSelectors: selectors,
        ipadActiveProfileId: active,
        ipadVpnSwapProfileId: ipadSwap,
      });
    } else {
      let iphoneSwap = current.iphoneVpnSwapProfileId || current.vpnSwapProfileId;
      let clearMainVpnSwap = false;
      if (iphoneSwap && !cleanList.includes(iphoneSwap.toLowerCase().replace(/^@+/u, ''))) {
        clearedSwapAccount = iphoneSwap;
        iphoneSwap = '';
        clearMainVpnSwap = true;
        this.log('warn', 'engine', `[Sync Accounts] 🛡 Устаревший VPN-свап аккаунт @${clearedSwapAccount} удалён из настроек iPhone, так как отсутствует на устройстве.`);
      }

      const active = (current.activeProfileId && cleanList.includes(current.activeProfileId))
        ? current.activeProfileId
        : (discovery.activeAccount || cleanList[0] || '');

      await this.store.saveSettings({
        ...current,
        profileSelectors: selectors,
        activeProfileId: active,
        iphoneVpnSwapProfileId: iphoneSwap,
        vpnSwapProfileId: clearMainVpnSwap ? '' : current.vpnSwapProfileId,
      });
    }

    // 3. Update SessionStateStore for added/removed accounts
    for (const removedAcc of diff.removed) {
      const state = this.sessionStateStore.get(removedAcc);
      if (state) {
        state.quarantined = false;
      }
    }

    await this.emitSnapshot();
    this.log('info', 'engine', `[Sync Accounts] ✅ База SQL успешно синхронизирована с устройством ${deviceModel}: ${cleanList.length} активных аккаунтов: @${cleanList.join(', @')}. Добавлено: ${diff.added.length}, удалено: ${diff.removed.length}.`);

    return {
      count: cleanList.length,
      accounts: cleanList,
      diff,
      clearedSwapAccount,
      activeAccount: discovery.activeAccount,
    };
  }
}
