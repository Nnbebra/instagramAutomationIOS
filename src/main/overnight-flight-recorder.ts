import { appendFile, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { existsSync, createWriteStream, type WriteStream } from 'node:fs';
import path from 'node:path';
import type { LogEntry, RunConfig, ExecutionStage, DailyCounters } from '../shared/types.js';

export const DEFAULT_LOG_RETENTION_HOURS = 24;

export type OvernightEventType =
  | 'RUN_START'
  | 'RUN_FINISH'
  | 'STAGE_CHANGE'
  | 'ACTION_CHANGE'
  | 'ACCOUNT_START'
  | 'ACCOUNT_FINISH'
  | 'FEED_INTERACTION'
  | 'FEED_CYCLE_SUMMARY'
  | 'VPN_ROTATION'
  | 'PUBLISH_STEP'
  | 'VISION_VERDICT'
  | 'WDA_HEARTBEAT'
  | 'WDA_HEAL'
  | 'ANOMALY';

export interface StructuredFlightEvent {
  timestamp: string;
  type: OvernightEventType;
  runId?: string | null;
  profileId?: string | null;
  deviceId?: string | null;
  stage?: ExecutionStage;
  action?: string | null;
  data: Record<string, unknown>;
}

export interface AnomalyRecord {
  id: string;
  timestamp: string;
  reason: string;
  category: string;
  profileId?: string | null;
  stage?: ExecutionStage;
  action?: string | null;
  activeBundleId?: string | null;
  deviceLocked?: boolean | null;
  screenshotPath?: string | null;
  xmlPath?: string | null;
  metadataPath?: string | null;
  errorStack?: string | null;
  details?: Record<string, unknown>;
}

export interface DiagnosticIssueSummary {
  timestamp: string;
  level: 'warn' | 'error';
  category: string;
  profileId: string | null;
  stage: ExecutionStage;
  source: string;
  message: string;
}

export interface OvernightSummary {
  runId: string | null;
  deviceKey?: string | null;
  deviceUdid?: string | null;
  deviceIosVersion?: string | null;
  startedAt: string | null;
  lastUpdatedAt: string;
  finishedAt: string | null;
  status: 'running' | 'completed' | 'stopped' | 'interrupted' | 'failed' | 'idle';
  totalLogs: number;
  totalErrors: number;
  totalWarnings: number;
  totalAnomalies: number;
  wdaAutoHeals: number;
  vpnRotations: number;
  warningCategories: Record<string, number>;
  errorCategories: Record<string, number>;
  anomalyCountsByCategory: Record<string, number>;
  recentIssues: DiagnosticIssueSummary[];
  accountsProcessed: Record<
    string,
    {
      order?: number;
      warmupTargetSeconds?: number;
      warmupAchievedSeconds: number;
      reelsWatched: number;
      interactions: {
        likes: number;
        reposts: number;
        comments: number;
        searches: number;
        saves: number;
      };
      published: boolean;
      publishAttempts: number;
      lastPublishError?: string | null;
      vpnServer?: string | null;
      externalIp?: string | null;
      completed: boolean;
    }
  >;
  visionStats: {
    totalVerifications: number;
    passed: number;
    rejected: number;
    byProvider: Record<string, number>;
  };
}

export class OvernightFlightRecorder {
  private logsDirectory: string;
  private anomaliesDirectory: string;
  private errorScreenshotsDirectory: string;
  private flightLogPath: string;
  private jsonlPath: string;
  private summaryPath: string;

  private logStream: WriteStream | null = null;
  private jsonlStream: WriteStream | null = null;

  private activeRunId: string | null = null;
  private activeProfileId: string | null = null;
  private currentStage: ExecutionStage = 'idle';
  private currentAction: string | null = null;
  private activeDriver: any | null = null;

  // Rate limiting for anomalies: category/reason -> lastCaptureTimestamp
  private anomalyThrottleMap = new Map<string, number>();
  private errorScreenshotThrottleMap = new Map<string, number>();
  private static readonly ANOMALY_THROTTLE_MS = 8_000;
  private static readonly ERROR_SCREENSHOT_THROTTLE_MS = 1_500;

  // Running summary
  private summary: OvernightSummary;
  private summaryWrite: Promise<void> = Promise.resolve();
  private isInitialized = false;

  constructor(customLogsDirectory?: string) {
    const baseDir = customLogsDirectory ?? path.resolve(process.env.TRAFFIC_AUTOMATION_LOGS_DIRECTORY?.trim() || 'logs');
    this.logsDirectory = baseDir;
    this.anomaliesDirectory = path.join(baseDir, 'anomalies');
    this.errorScreenshotsDirectory = path.join(baseDir, 'error-screenshots');
    this.flightLogPath = path.join(baseDir, 'overnight-flight-recorder.log');
    this.jsonlPath = path.join(baseDir, 'overnight-flight-recorder.jsonl');
    this.summaryPath = path.join(baseDir, 'overnight-summary.json');

    this.summary = {
      runId: null,
      deviceKey: null,
      deviceUdid: null,
      deviceIosVersion: null,
      startedAt: null,
      lastUpdatedAt: new Date().toISOString(),
      finishedAt: null,
      status: 'idle',
      totalLogs: 0,
      totalErrors: 0,
      totalWarnings: 0,
      totalAnomalies: 0,
      wdaAutoHeals: 0,
      vpnRotations: 0,
      warningCategories: {},
      errorCategories: {},
      anomalyCountsByCategory: {},
      recentIssues: [],
      accountsProcessed: {},
      visionStats: {
        totalVerifications: 0,
        passed: 0,
        rejected: 0,
        byProvider: {},
      },
    };
  }

  public setLogsDirectory(directory: string): void {
    if (this.isInitialized) throw new Error('Cannot change the flight recorder directory after initialization');
    this.logsDirectory = directory;
    this.anomaliesDirectory = path.join(directory, 'anomalies');
    this.errorScreenshotsDirectory = path.join(directory, 'error-screenshots');
    this.flightLogPath = path.join(directory, 'overnight-flight-recorder.log');
    this.jsonlPath = path.join(directory, 'overnight-flight-recorder.jsonl');
    this.summaryPath = path.join(directory, 'overnight-summary.json');
  }

  public async initialize(): Promise<void> {
    if (this.isInitialized) return;
    try {
      await mkdir(this.logsDirectory, { recursive: true });
      await mkdir(this.anomaliesDirectory, { recursive: true });
      await mkdir(this.errorScreenshotsDirectory, { recursive: true });

      // Automatically prune logs, anomaly dumps, error screenshots & old run folders older than 24 hours
      await this.pruneOldLogs(DEFAULT_LOG_RETENTION_HOURS).catch(() => {});

      // Non-blocking file streams with append mode
      this.logStream = createWriteStream(this.flightLogPath, { flags: 'a', encoding: 'utf8' });
      this.jsonlStream = createWriteStream(this.jsonlPath, { flags: 'a', encoding: 'utf8' });

      // Handle stream errors silently to avoid crashing host application
      this.logStream.on('error', (err) => console.error('[FlightRecorder] Log stream error:', err));
      this.jsonlStream.on('error', (err) => console.error('[FlightRecorder] JSONL stream error:', err));

      this.isInitialized = true;
      this.writeLogLine('SYSTEM', 'Flight Recorder initialized (24h log retention + auto error screenshots enabled)');
    } catch (err) {
      console.error('[FlightRecorder] Failed to initialize logs directories:', err);
    }
  }

  /**
   * Prunes log lines and artifact files older than maxAgeHours (default 24h)
   * so disk usage stays bounded without deleting current-day diagnostics.
   */
  public async pruneOldLogs(
    maxAgeHours: number = DEFAULT_LOG_RETENTION_HOURS,
    nowMs: number = Date.now(),
  ): Promise<{ deletedFiles: number; deletedDirs: number; trimmedLogLines: number; trimmedJsonlLines: number }> {
    const cutoffMs = nowMs - Math.max(1, maxAgeHours) * 3600 * 1000;
    let deletedFiles = 0;
    let deletedDirs = 0;
    let trimmedLogLines = 0;
    let trimmedJsonlLines = 0;

    // 1. Prune old files in anomalies/ and error-screenshots/
    for (const dir of [this.anomaliesDirectory, this.errorScreenshotsDirectory]) {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          try {
            const st = await stat(full);
            if (st.mtimeMs < cutoffMs) {
              if (entry.isDirectory()) {
                await rm(full, { recursive: true, force: true });
                deletedDirs += 1;
              } else {
                await unlink(full);
                deletedFiles += 1;
              }
            }
          } catch {}
        }
      } catch {}
    }

    // 2. Prune old sibling test-results/live-run-* directories (>24h)
    const testResultsDir = path.join(path.dirname(this.logsDirectory), 'test-results');
    try {
      const entries = await readdir(testResultsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('live-run-')) continue;
        const full = path.join(testResultsDir, entry.name);
        try {
          const st = await stat(full);
          if (st.mtimeMs < cutoffMs) {
            await rm(full, { recursive: true, force: true });
            deletedDirs += 1;
          }
        } catch {}
      }
    } catch {}

    // 3. Trim overnight-flight-recorder.log lines older than cutoffMs
    if (existsSync(this.flightLogPath)) {
      try {
        const raw = await readFile(this.flightLogPath, 'utf8');
        const lines = raw.split(/\r?\n/u);
        const kept: string[] = [];
        let keepingCurrentEntry = false;
        for (const line of lines) {
          const tsMatch = /^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\]/u.exec(line);
          if (tsMatch?.[1]) {
            const parsed = Date.parse(tsMatch[1]);
            keepingCurrentEntry = !Number.isFinite(parsed) || parsed >= cutoffMs;
          }
          if (keepingCurrentEntry) {
            kept.push(line);
          } else if (line.length > 0) {
            trimmedLogLines += 1;
          }
        }
        if (trimmedLogLines > 0) {
          const trimmedText = kept.join('\n');
          await writeFile(this.flightLogPath, trimmedText.length > 0 && !trimmedText.endsWith('\n') ? `${trimmedText}\n` : trimmedText, 'utf8');
        }
      } catch {}
    }

    // 4. Trim overnight-flight-recorder.jsonl lines older than cutoffMs
    if (existsSync(this.jsonlPath)) {
      try {
        const raw = await readFile(this.jsonlPath, 'utf8');
        const lines = raw.split(/\r?\n/u);
        const kept: string[] = [];
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const obj = JSON.parse(line) as { timestamp?: string };
            const parsed = obj.timestamp ? Date.parse(obj.timestamp) : NaN;
            if (!Number.isFinite(parsed) || parsed >= cutoffMs) {
              kept.push(line);
            } else {
              trimmedJsonlLines += 1;
            }
          } catch {
            kept.push(line);
          }
        }
        if (trimmedJsonlLines > 0) {
          await writeFile(this.jsonlPath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8');
        }
      } catch {}
    }

    return { deletedFiles, deletedDirs, trimmedLogLines, trimmedJsonlLines };
  }

  public setActiveDriver(driver: any | null): void {
    this.activeDriver = driver;
  }

  public setActiveProfileId(profileId: string | null): void {
    this.activeProfileId = profileId ? profileId.replace(/^@+/u, '').toLowerCase().trim() : null;
    if (this.activeProfileId && !this.summary.accountsProcessed[this.activeProfileId]) {
      this.summary.accountsProcessed[this.activeProfileId] = {
        warmupAchievedSeconds: 0,
        reelsWatched: 0,
        interactions: { likes: 0, reposts: 0, comments: 0, searches: 0, saves: 0 },
        published: false,
        publishAttempts: 0,
        completed: false,
      };
    }
  }

  public setActiveStage(stage: ExecutionStage): void {
    if (this.currentStage !== stage) {
      this.currentStage = stage;
      this.recordEvent('STAGE_CHANGE', { stage });
    }
  }

  public setActiveAction(action: string | null): void {
    if (this.currentAction !== action) {
      this.currentAction = action;
      if (action) {
        this.recordEvent('ACTION_CHANGE', { action });
      }
    }
  }

  public recordRunStart(config: RunConfig, runId: string): void {
    void this.initialize();
    this.activeRunId = runId;
    const now = new Date().toISOString();
    const deviceKey = config.localDeviceTarget ?? config.deviceModel ?? 'unknown';
    const deviceUdid = config.deviceUdid ?? null;
    const deviceIosVersion = config.deviceIosVersion ?? null;
    this.summary.runId = runId;
    this.summary.deviceKey = deviceKey;
    this.summary.deviceUdid = deviceUdid;
    this.summary.deviceIosVersion = deviceIosVersion;
    this.summary.startedAt = now;
    this.summary.finishedAt = null;
    this.summary.status = 'running';
    this.summary.lastUpdatedAt = now;
    this.summary.totalLogs = 0;
    this.summary.totalErrors = 0;
    this.summary.totalWarnings = 0;
    this.summary.totalAnomalies = 0;
    this.summary.wdaAutoHeals = 0;
    this.summary.vpnRotations = 0;
    this.summary.warningCategories = {};
    this.summary.errorCategories = {};
    this.summary.anomalyCountsByCategory = {};
    this.summary.recentIssues = [];
    this.summary.accountsProcessed = {};
    this.summary.visionStats = {
      totalVerifications: 0,
      passed: 0,
      rejected: 0,
      byProvider: {},
    };

    this.writeLogLine(
      'RUN_START',
      `═══════════════════════════════════════════════════════════════════════════\n` +
      `🚀 OVERNIGHT RUN STARTED [${runId}]\n` +
      `📅 Timestamp: ${now}\n` +
      `📱 Device: ${deviceKey} | UDID: ${deviceUdid ?? 'auto'} | iOS: ${deviceIosVersion ?? 'auto'}\n` +
      `⚙️  Scenario: ${config.scenario} | Mode: ${config.operationMode} | Profiles: ${config.profileMode}\n` +
      `🎯 Targets: ${config.profileSelectors.join(', ') || config.activeProfileId}\n` +
      `═══════════════════════════════════════════════════════════════════════════`
    );

    this.recordEvent('RUN_START', {
      scenario: config.scenario,
      operationMode: config.operationMode,
      profileMode: config.profileMode,
      profileSelectors: config.profileSelectors,
      activeProfileId: config.activeProfileId,
      deviceKey,
      deviceUdid,
      deviceIosVersion,
    });

    void this.persistSummary();
  }

  public recordRunFinish(runId: string, status: string, durationMs: number): void {
    const now = new Date().toISOString();
    this.summary.finishedAt = now;
    this.summary.status = status === 'passed' ? 'completed' : status === 'stopped' ? 'stopped' : 'failed';
    this.summary.lastUpdatedAt = now;

    const formatCategoryCounts = (counts: Record<string, number>): string => {
      const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      return entries.length > 0 ? entries.map(([k, v]) => `${k}:${v}`).join(', ') : 'none';
    };

    this.writeLogLine(
      'RUN_FINISH',
      `═══════════════════════════════════════════════════════════════════════════\n` +
      `🏁 OVERNIGHT RUN FINISHED [${runId}]\n` +
      `📅 Timestamp: ${now} | Status: ${status.toUpperCase()} | Duration: ${Math.round(durationMs / 1000)}s\n` +
      `📱 Device: ${this.summary.deviceKey ?? 'unknown'} | UDID: ${this.summary.deviceUdid ?? 'auto'}\n` +
      `📊 Total Logs: ${this.summary.totalLogs} | Warnings: ${this.summary.totalWarnings} | Errors: ${this.summary.totalErrors} | Anomalies: ${this.summary.totalAnomalies}\n` +
      `🔍 Anomalies By Category: ${formatCategoryCounts(this.summary.anomalyCountsByCategory)}\n` +
      `⚠️  Warnings By Category: ${formatCategoryCounts(this.summary.warningCategories)} | Errors By Category: ${formatCategoryCounts(this.summary.errorCategories)}\n` +
      `═══════════════════════════════════════════════════════════════════════════`
    );

    this.recordEvent('RUN_FINISH', {
      status,
      durationMs,
      deviceKey: this.summary.deviceKey,
      totalWarnings: this.summary.totalWarnings,
      totalErrors: this.summary.totalErrors,
      totalAnomalies: this.summary.totalAnomalies,
      anomalyCountsByCategory: this.summary.anomalyCountsByCategory,
      warningCategories: this.summary.warningCategories,
      errorCategories: this.summary.errorCategories,
    });
    void this.persistSummary();
  }

  public recordAccountStart(meta: {
    profileId: string;
    deviceId?: string;
    runId?: string;
    order: number;
    totalAccounts: number;
    visit?: boolean;
    targetSeconds: number;
    publishDue: boolean;
  }): void {
    const cleanId = meta.profileId.replace(/^@+/u, '').toLowerCase().trim();
    this.setActiveProfileId(cleanId);

    const acc = this.summary.accountsProcessed[cleanId] ?? {
      warmupAchievedSeconds: 0,
      reelsWatched: 0,
      interactions: { likes: 0, reposts: 0, comments: 0, searches: 0, saves: 0 },
      published: false,
      publishAttempts: 0,
      completed: false,
    };
    acc.order ??= meta.order;
    acc.warmupTargetSeconds = meta.targetSeconds;
    this.summary.accountsProcessed[cleanId] = acc;

    const label = meta.visit ? 'Visit' : `Queue ${meta.order}/${meta.totalAccounts}`;
    this.writeLogLine(
      'ACCOUNT_START',
      `👤 [${label}] Starting Account @${cleanId} (Target Warmup: ${Math.round(meta.targetSeconds / 60)}m, Publish Due: ${meta.publishDue ? 'YES' : 'NO'})`
    );

    this.recordEvent('ACCOUNT_START', meta);
    void this.persistSummary();
  }

  public recordAccountFinish(meta: {
    profileId: string;
    deviceId?: string;
    runId?: string;
    warmupAchievedSeconds: number;
    publishDone: boolean;
    completed?: boolean;
    targetSeconds?: number;
    counters?: DailyCounters | Record<string, number>;
    interrupted?: boolean;
  }): void {
    const cleanId = meta.profileId.replace(/^@+/u, '').toLowerCase().trim();
    const acc = this.summary.accountsProcessed[cleanId] ?? {
      warmupAchievedSeconds: 0,
      reelsWatched: 0,
      interactions: { likes: 0, reposts: 0, comments: 0, searches: 0, saves: 0 },
      published: false,
      publishAttempts: 0,
      completed: false,
    };

    acc.warmupAchievedSeconds = meta.warmupAchievedSeconds;
    acc.published = meta.publishDone;
    if (meta.targetSeconds !== undefined) acc.warmupTargetSeconds = meta.targetSeconds;
    acc.completed = meta.completed ?? (!meta.interrupted
      && (acc.warmupTargetSeconds === undefined || meta.warmupAchievedSeconds >= acc.warmupTargetSeconds));
    if (meta.counters) {
      acc.interactions.likes = meta.counters.likesCount ?? acc.interactions.likes;
      acc.interactions.reposts = meta.counters.repostsCount ?? acc.interactions.reposts;
      acc.interactions.comments = meta.counters.commentsOpenedCount ?? acc.interactions.comments;
      acc.interactions.searches = meta.counters.searchesDoneCount ?? acc.interactions.searches;
    }
    this.summary.accountsProcessed[cleanId] = acc;

    this.writeLogLine(
      'ACCOUNT_FINISH',
      `👤 Finished Account @${cleanId}: Warmup: ${Math.round(meta.warmupAchievedSeconds)}s, Published: ${meta.publishDone}, Status: ${meta.interrupted ? '⚠️ Interrupted' : acc.completed ? '✅ Complete' : 'In progress'}`
    );

    this.recordEvent('ACCOUNT_FINISH', meta);
    void this.persistSummary();
  }

  public recordFeedInteraction(meta: {
    runId?: string;
    profileId: string;
    action: string;
    targetId?: string | null;
    durationMs?: number;
  }): void {
    if (meta.runId && this.summary.runId !== meta.runId) return;
    const cleanId = meta.profileId.replace(/^@+/u, '').toLowerCase().trim();
    const acc = this.summary.accountsProcessed[cleanId];
    if (acc) {
      if (meta.action === 'LIKE') acc.interactions.likes += 1;
      else if (meta.action === 'REPOST') acc.interactions.reposts += 1;
      else if (meta.action === 'COMMENTS_OPENED') acc.interactions.comments += 1;
      else if (meta.action === 'SEARCH') acc.interactions.searches += 1;
      else if (meta.action === 'SAVE') acc.interactions.saves += 1;
      else if (meta.action === 'REEL_VIEW') acc.reelsWatched += 1;
    }

    this.recordEvent('FEED_INTERACTION', meta);
  }

  public recordFeedCycleSummary(meta: {
    profileId: string;
    deviceId?: string;
    runId?: string;
    cycleIndex: number;
    accumulatedWarmupSeconds: number;
    targetSeconds: number;
    videosWatchedTotal?: number;
  }): void {
    const cleanId = meta.profileId.replace(/^@+/u, '').toLowerCase().trim();
    const acc = this.summary.accountsProcessed[cleanId];
    if (acc) {
      acc.warmupAchievedSeconds = meta.accumulatedWarmupSeconds;
      if (meta.videosWatchedTotal !== undefined) acc.reelsWatched = meta.videosWatchedTotal;
    }
    this.recordEvent('FEED_CYCLE_SUMMARY', { ...meta, videosWatchedTotal: acc?.reelsWatched ?? meta.videosWatchedTotal ?? 0 });
  }

  public recordPublishStep(meta: {
    profileId: string;
    step: string;
    success: boolean;
    durationMs?: number;
    details?: Record<string, unknown>;
  }): void {
    const cleanId = meta.profileId.replace(/^@+/u, '').toLowerCase().trim();
    const acc = this.summary.accountsProcessed[cleanId];
    if (acc) {
      if (meta.step === 'publish_start') acc.publishAttempts += 1;
      if (meta.step === 'profile_confirmed' && meta.success) acc.published = true;
      if (!meta.success && meta.details?.error) {
        acc.lastPublishError = String(meta.details.error);
      }
    }

    this.writeLogLine(
      'PUBLISH_STEP',
      `📤 [@${cleanId}] Step "${meta.step}": ${meta.success ? 'SUCCESS' : 'FAILED'} ${meta.details?.error ? `(${meta.details.error})` : ''}`
    );

    this.recordEvent('PUBLISH_STEP', meta);
    void this.persistSummary();
  }

  public recordVisionVerdict(verdict: {
    step: string;
    verified: boolean;
    provider: string;
    confidence: number;
    explanation: string;
    details?: Record<string, unknown>;
  }): void {
    this.summary.visionStats.totalVerifications += 1;
    if (verdict.verified) {
      this.summary.visionStats.passed += 1;
    } else {
      this.summary.visionStats.rejected += 1;
    }
    this.summary.visionStats.byProvider[verdict.provider] =
      (this.summary.visionStats.byProvider[verdict.provider] ?? 0) + 1;

    this.writeLogLine(
      'VISION',
      `👁️ [${verdict.provider}] Step "${verdict.step}": ${verdict.verified ? 'VERIFIED' : 'REJECTED'} (Confidence: ${verdict.confidence}%) -> ${verdict.explanation}`
    );

    this.recordEvent('VISION_VERDICT', verdict as unknown as Record<string, unknown>);
  }

  public recordVpnRotation(meta: {
    profileId: string;
    server: string;
    previousIp?: string | null;
    currentIp?: string | null;
    success: boolean;
    durationMs?: number;
  }): void {
    this.summary.vpnRotations += 1;
    const cleanId = meta.profileId.replace(/^@+/u, '').toLowerCase().trim();
    const acc = this.summary.accountsProcessed[cleanId];
    if (acc) {
      acc.vpnServer = meta.server;
      acc.externalIp = meta.currentIp ?? acc.externalIp;
    }

    this.writeLogLine(
      'VPN_ROTATION',
      `🛡️ VPN Switch for @${cleanId} -> Server "${meta.server}": ${meta.success ? 'SUCCESS' : 'FAILED'} (IP: ${meta.previousIp ?? 'unknown'} → ${meta.currentIp ?? 'unknown'})`
    );

    this.recordEvent('VPN_ROTATION', meta);
    void this.persistSummary();
  }

  public recordWdaHealth(meta: {
    event: string;
    success: boolean;
    durationMs?: number;
    error?: string;
  }): void {
    if (meta.event.includes('auto-heal') || meta.event === 'driver-recovery') {
      this.summary.wdaAutoHeals += 1;
    }

    this.writeLogLine(
      'WDA_HEALTH',
      `⚡ WDA Sentinel [${meta.event}]: ${meta.success ? 'HEALTHY' : 'UNRESPONSIVE'} ${meta.durationMs ? `(${meta.durationMs}ms)` : ''} ${meta.error ? `Error: ${meta.error}` : ''}`
    );

    this.recordEvent('WDA_HEAL', meta);
  }

  /**
   * Primary entry point for general logs piped from AutomationEngine
   */
  public recordLog(entry: LogEntry): void {
    if (!this.isInitialized) {
      void this.initialize();
    }

    // Filter Appium raw HTTP request/response logs from bloating the overnight log file
    if (entry.source === 'appium' && (entry.message.includes('[HTTP] -->') || entry.message.includes('[HTTP] <--'))) {
      return;
    }

    this.summary.totalLogs += 1;
    if (entry.level === 'error') {
      this.summary.totalErrors += 1;
    } else if (entry.level === 'warn') {
      this.summary.totalWarnings += 1;
    }

    // Format human-readable log line
    const logTag = entry.level.toUpperCase().padEnd(5, ' ');
    const sourceTag = entry.source.padEnd(7, ' ');
    const line = `[${entry.timestamp}] [${logTag}] [${sourceTag}] ${entry.message}`;
    this.writeToStream(this.logStream, line + '\n');

    // Track categorized diagnostics for all non-benign warnings and errors
    if ((entry.level === 'error' || entry.level === 'warn') && !this.isBenignDiagnosticNoise(entry.message)) {
      const category = this.categorizeAnomaly(entry.message);
      const bucket = entry.level === 'error' ? this.summary.errorCategories : this.summary.warningCategories;
      bucket[category] = (bucket[category] ?? 0) + 1;
      this.summary.recentIssues.push({
        timestamp: entry.timestamp,
        level: entry.level,
        category,
        profileId: this.activeProfileId,
        stage: this.currentStage,
        source: entry.source,
        message: entry.message.slice(0, 320),
      });
      if (this.summary.recentIssues.length > 50) {
        this.summary.recentIssues.splice(0, this.summary.recentIssues.length - 50);
      }
    }

    // Always capture a dedicated phone screenshot on EVERY error log (with direct WDA HTTP fallback!)
    if (entry.level === 'error') {
      void this.captureErrorScreenshot(entry);
    }

    // Auto-capture forensic anomalies (screenshot + XML + app/lock state) for errors AND suspicious warnings
    if (this.shouldAutoCaptureAnomaly(entry.level, entry.message)) {
      void this.recordAnomaly(entry.message, this.activeDriver, {
        source: entry.source,
        level: entry.level,
      });
    }
  }

  /**
   * Captures a PNG screenshot via active WebDriver or direct WDA HTTP fallback
   * (`GET http://127.0.0.1:8100/screenshot`) so screenshots succeed even if Appium dropped.
   */
  private async capturePhoneScreenshotBase64(driver: any | null = this.activeDriver): Promise<string | null> {
    if (driver && typeof driver.takeScreenshot === 'function') {
      try {
        const base64 = await Promise.race([
          Promise.resolve(driver.takeScreenshot()).catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 4_000)),
        ]);
        if (typeof base64 === 'string' && base64.length > 100) {
          return base64;
        }
      } catch {}
    }

    // Direct WDA HTTP fallback (works even when Appium session is dead or not yet attached)
    const wdaBase = (
      process.env.LOCAL_IPHONE_EDITION === '1'
        ? 'http://127.0.0.1:8100'
        : (process.env.IPHONE_WDA_URL || 'http://127.0.0.1:8100')
    ).replace(/\/+$/u, '');
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const resp = await fetch(`${wdaBase}/screenshot`, { signal: controller.signal });
        if (resp.ok) {
          const payload = (await resp.json()) as { value?: unknown };
          if (typeof payload.value === 'string' && payload.value.length > 100) {
            return payload.value;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {}
    return null;
  }

  /**
   * Automatically saves a screenshot + metadata JSON to logs/error-screenshots/
   * for every error-level log entry.
   */
  public async captureErrorScreenshot(entry: LogEntry): Promise<string | null> {
    if (!this.isInitialized) await this.initialize();
    const dedupeKey = `${this.activeProfileId ?? 'unknown'}:${entry.message.slice(0, 80)}`;
    const now = Date.now();
    const lastCapture = this.errorScreenshotThrottleMap.get(dedupeKey) ?? 0;
    if (now - lastCapture < OvernightFlightRecorder.ERROR_SCREENSHOT_THROTTLE_MS) {
      return null;
    }
    this.errorScreenshotThrottleMap.set(dedupeKey, now);

    const base64 = await this.capturePhoneScreenshotBase64(this.activeDriver);
    if (!base64) return null;

    const timestampStr = new Date().toISOString().replace(/[:.]/gu, '-');
    const safeDevice = (this.summary.deviceKey ?? process.env.LOCAL_IPHONE_DEVICE_KEY ?? 'iphone').replace(/[^a-zA-Z0-9_-]/gu, '_');
    const safeProfile = (this.activeProfileId ?? 'unknown').replace(/[^a-zA-Z0-9_-]/gu, '_');
    const category = this.categorizeAnomaly(entry.message).replace(/[^a-zA-Z0-9_-]/gu, '_').slice(0, 28);
    const baseName = `err_${timestampStr}_${safeDevice}_${safeProfile}_${category}`;
    const pngPath = path.join(this.errorScreenshotsDirectory, `${baseName}.png`);
    const metaPath = path.join(this.errorScreenshotsDirectory, `${baseName}.json`);

    try {
      await mkdir(this.errorScreenshotsDirectory, { recursive: true });
      await writeFile(pngPath, Buffer.from(base64, 'base64'));
      await writeFile(
        metaPath,
        JSON.stringify(
          {
            timestamp: entry.timestamp,
            deviceKey: this.summary.deviceKey ?? process.env.LOCAL_IPHONE_DEVICE_KEY ?? null,
            profileId: this.activeProfileId,
            stage: this.currentStage,
            action: this.currentAction,
            source: entry.source,
            category,
            message: entry.message,
            screenshotPath: pngPath,
          },
          null,
          2,
        ),
        'utf8',
      );
      this.writeLogLine('ERROR_SHOT', `📸 Error screenshot saved: ${pngPath} (profile=@${safeProfile}, reason="${entry.message.slice(0, 140)}")`);
      return pngPath;
    } catch {
      return null;
    }
  }

  /**
   * Record structured event into JSONL file
   */
  public recordEvent(type: OvernightEventType, data: Record<string, unknown>): void {
    if (!this.isInitialized) void this.initialize();

    const event: StructuredFlightEvent = {
      timestamp: new Date().toISOString(),
      type,
      runId: typeof data.runId === 'string' ? data.runId : this.activeRunId,
      profileId: typeof data.profileId === 'string' ? data.profileId : this.activeProfileId,
      deviceId: typeof data.deviceId === 'string' ? data.deviceId : null,
      stage: this.currentStage,
      action: this.currentAction,
      data,
    };

    this.writeToStream(this.jsonlStream, JSON.stringify(event) + '\n');
  }

  /**
   * Captures screen state (screenshot + DOM XML + active app/lock state + diagnostic json) on any unexpected failure or anomaly
   */
  public async recordAnomaly(
    reason: string,
    driver: any | null = this.activeDriver,
    meta?: Record<string, unknown>,
  ): Promise<AnomalyRecord | null> {
    if (!this.isInitialized) await this.initialize();

    // Rate-limiting to prevent filling disk during fast error loops
    const category = this.categorizeAnomaly(reason);
    const now = Date.now();
    const lastTime = this.anomalyThrottleMap.get(category) ?? 0;
    if (now - lastTime < OvernightFlightRecorder.ANOMALY_THROTTLE_MS) {
      return null;
    }
    this.anomalyThrottleMap.set(category, now);

    this.summary.totalAnomalies += 1;
    this.summary.anomalyCountsByCategory[category] = (this.summary.anomalyCountsByCategory[category] ?? 0) + 1;
    const timestampStr = new Date().toISOString().replace(/[:.]/gu, '-');
    const metadataProfileId = typeof meta?.profileId === 'string' ? meta.profileId : this.activeProfileId;
    const safeProfile = metadataProfileId ?? 'unknown';
    const safeSlug = category.replace(/[^a-zA-Z0-9_-]/gu, '_').slice(0, 30);
    const baseFilename = `anomaly_${timestampStr}_${safeProfile}_${safeSlug}`;

    const record: AnomalyRecord = {
      id: baseFilename,
      timestamp: new Date().toISOString(),
      reason,
      category,
      profileId: metadataProfileId,
      stage: this.currentStage,
      action: this.currentAction,
      activeBundleId: null,
      deviceLocked: null,
      screenshotPath: null,
      xmlPath: null,
      metadataPath: null,
      details: meta,
    };

    // Safe diagnostic probes + screenshot/XML capture
    // Capture screenshot via active driver OR direct WDA HTTP fallback even if driver is null/dropped
    const anomalyScreenshotBase64 = await this.capturePhoneScreenshotBase64(driver);
    if (anomalyScreenshotBase64) {
      try {
        const screenshotPath = path.join(this.anomaliesDirectory, `${baseFilename}.png`);
        await writeFile(screenshotPath, Buffer.from(anomalyScreenshotBase64, 'base64'));
        record.screenshotPath = screenshotPath;
      } catch {
        // Screenshot write failed
      }
    }

    if (driver) {
      if (typeof driver.execute === 'function') {
        try {
          const activeInfo = await Promise.race([
            Promise.resolve(driver.execute('mobile: activeAppInfo')).catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 2_000)),
          ]);
          if (activeInfo && typeof activeInfo === 'object' && typeof (activeInfo as { bundleId?: unknown }).bundleId === 'string') {
            record.activeBundleId = (activeInfo as { bundleId: string }).bundleId;
          }
        } catch {
          // activeAppInfo probe failed
        }
      }

      if (typeof driver.isLocked === 'function') {
        try {
          const locked = await Promise.race([
            Promise.resolve(driver.isLocked()).catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 2_000)),
          ]);
          if (typeof locked === 'boolean') {
            record.deviceLocked = locked;
          }
        } catch {
          // isLocked probe failed
        }
      }

      if (typeof driver.getPageSource === 'function') {
        try {
          const xmlPath = path.join(this.anomaliesDirectory, `${baseFilename}.xml`);
          const pageSource = await Promise.race([
            Promise.resolve(driver.getPageSource()).catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 5_000)),
          ]);
          if (pageSource) {
            await writeFile(xmlPath, pageSource, 'utf8');
            record.xmlPath = xmlPath;
          }
        } catch {
          // XML capture failed
        }
      }
    }

    // Save diagnostic metadata JSON
    try {
      const metaPath = path.join(this.anomaliesDirectory, `${baseFilename}.json`);
      await writeFile(metaPath, JSON.stringify(record, null, 2), 'utf8');
      record.metadataPath = metaPath;
    } catch {}

    this.writeLogLine(
      'ANOMALY',
      `🚨 [ANOMALY DETECTED] Category: ${category} | Reason: "${reason}" | Profile: @${safeProfile} | Stage: ${this.currentStage} | App: ${record.activeBundleId ?? 'unknown'} | Locked: ${record.deviceLocked ?? 'unknown'} | Screenshot: ${record.screenshotPath ?? 'none'} | XML: ${record.xmlPath ?? 'none'}`
    );

    this.recordEvent('ANOMALY', record as unknown as Record<string, unknown>);
    void this.persistSummary();

    return record;
  }

  public getSummary(): OvernightSummary {
    return structuredClone(this.summary);
  }

  public async flush(): Promise<void> {
    await this.persistSummary();
  }

  private writeLogLine(category: string, message: string): void {
    const timestamp = new Date().toISOString();
    const line = `[${timestamp}] [${category.padEnd(11, ' ')}] ${message}\n`;
    this.writeToStream(this.logStream, line);
  }

  private writeToStream(stream: WriteStream | null, content: string): void {
    if (!stream) return;
    try {
      if (!stream.write(content)) {
        stream.once('drain', () => {});
      }
    } catch {
      // Stream error ignored
    }
  }

  private persistSummary(): Promise<void> {
    this.summary.lastUpdatedAt = new Date().toISOString();
    const destination = this.summaryPath;
    const snapshot = JSON.stringify(this.summary, null, 2);
    this.summaryWrite = this.summaryWrite
      .then(() => writeFile(destination, snapshot, 'utf8'))
      .catch(() => {});
    return this.summaryWrite;
  }

  private isBenignDiagnosticNoise(message: string): boolean {
    const lower = message.toLowerCase();
    return (
      lower.includes('failed to create crash reports client') ||
      lower.includes('run stopped by user') ||
      lower.includes('stop requested') ||
      lower.includes('waituntil') ||
      lower.includes('probing') ||
      lower.includes('retrying')
    );
  }

  private shouldAutoCaptureAnomaly(level: LogEntry['level'], message: string): boolean {
    if (level !== 'error' && level !== 'warn') {
      return false;
    }
    if (this.isBenignDiagnosticNoise(message)) {
      return false;
    }
    if (level === 'error') {
      return true;
    }
    const lower = message.toLowerCase();
    return (
      lower.includes('failed to land') ||
      lower.includes('feedfreeze') ||
      lower.includes('зацикливан') ||
      lower.includes('перезапуск instagram') ||
      lower.includes('не удалось') ||
      lower.includes('заблокирован') ||
      lower.includes('не на переднем плане') ||
      lower.includes('switcher sheet not detected') ||
      lower.includes('overlay remains visible') ||
      lower.includes('миссклик') ||
      lower.includes('нецелевой экран') ||
      lower.includes('чужом экране') ||
      lower.includes('alert guard') ||
      lower.includes('системный алерт') ||
      lower.includes('action block') ||
      lower.includes('checkpoint') ||
      lower.includes('карантин') ||
      lower.includes('could not open') ||
      lower.includes('aborting episode') ||
      lower.includes('tabbar скрыт') ||
      lower.includes('discover people') ||
      lower.includes('застреван') ||
      lower.includes('не отвечает') ||
      lower.includes('отклонен') ||
      lower.includes('ошибка') ||
      lower.includes('stuck') ||
      lower.includes('stall') ||
      lower.includes('timeout') ||
      lower.includes('таймаут') ||
      lower.includes('episode failed') ||
      lower.includes('0 items')
    );
  }

  private categorizeAnomaly(reason: string): string {
    const lower = reason.toLowerCase();
    if (lower.includes('stall') || lower.includes('без логов')) return 'GLOBAL_STALL';
    if (lower.includes('session does not exist') || lower.includes('transport') || lower.includes('транспортн') || lower.includes('socket hang up') || lower.includes('appium') || lower.includes('wda') || lower.includes('econnrefused')) return 'WDA_TRANSPORT';
    if (lower.includes('passcode') || lower.includes('unlock') || lower.includes('заблокирован') || lower.includes('экран погас')) return 'DEVICE_LOCK';
    if (lower.includes('alert guard') || lower.includes('системный алерт') || lower.includes('low power') || lower.includes('энергосбереж')) return 'SYSTEM_ALERT';
    if (lower.includes('action block') || lower.includes('checkpoint') || lower.includes('карантин') || lower.includes('suspended')) return 'CHECKPOINT_RESTRICTION';
    if (lower.includes('перезапуск instagram') || lower.includes('не на переднем плане') || lower.includes('springboard')) return 'INSTAGRAM_RESTART';
    if (lower.includes('feedfreeze') || lower.includes('зацикливан') || lower.includes('застреван')) return 'FEED_FREEZE';
    if (lower.includes('self-healing') || lower.includes('миссклик') || lower.includes('нецелевой экран') || lower.includes('чужом экране')) return 'SELF_HEALING';
    if (lower.includes('switcher') || lower.includes('переключател') || lower.includes('accountswitch') || lower.includes('сменить аккаунт')) return 'ACCOUNT_SWITCH';
    if (lower.includes('failed to land') || lower.includes('surfacenavigator') || lower.includes('tabbar скрыт') || lower.includes('could not open')) return 'SURFACE_NAV';
    if (lower.includes('dialog') || lower.includes('modal') || lower.includes('sheet') || lower.includes('overlay') || lower.includes('discover people')) return 'MODAL_OVERLAY';
    if (lower.includes('aborting episode') || lower.includes('episode failed') || lower.includes('0 items') || lower.includes('warmupdirector')) return 'EPISODE_FAILURE';
    if (lower.includes('gallery') || lower.includes('галере')) return 'GALLERY_RESOLUTION';
    if (lower.includes('editor') || lower.includes('редактор')) return 'EDITOR_TRANSITION';
    if (lower.includes('share') || lower.includes('поделиться')) return 'SHARE_EXECUTION';
    if (/\bvpn\b|\bcyberghost\b|\bip[-\s]+(?:rotation|смена|ротация)|(?:смена|ротация)\s+ip\b/iu.test(lower)) return 'VPN_ROTATION';
    return 'UNKNOWN_ANOMALY';
  }
}

// Global Singleton Instance
export const overnightFlightRecorder = new OvernightFlightRecorder();
