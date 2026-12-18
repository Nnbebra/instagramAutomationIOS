import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OvernightFlightRecorder } from './overnight-flight-recorder.js';

describe('OvernightFlightRecorder', () => {
  let tempDir: string;
  let recorder: OvernightFlightRecorder;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'flight-recorder-test-'));
    recorder = new OvernightFlightRecorder(tempDir);
    await recorder.initialize();
  });

  afterEach(async () => {
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('records logs to plaintext file and updates summary', async () => {
    recorder.recordLog({
      id: 'test-1',
      timestamp: new Date().toISOString(),
      level: 'info',
      source: 'engine',
      message: 'Hello overnight world!',
    });

    recorder.recordLog({
      id: 'test-2',
      timestamp: new Date().toISOString(),
      level: 'warn',
      source: 'wda',
      message: 'Minor warning',
    });

    recorder.recordLog({
      id: 'test-3',
      timestamp: new Date().toISOString(),
      level: 'error',
      source: 'appium',
      message: 'Critical error',
    });

    await new Promise((r) => setTimeout(r, 100));
    await recorder.flush();

    const logPath = path.join(tempDir, 'overnight-flight-recorder.log');
    const content = await readFile(logPath, 'utf8');

    expect(content).toContain('Hello overnight world!');
    expect(content).toContain('Minor warning');
    expect(content).toContain('Critical error');

    const summary = recorder.getSummary();
    expect(summary.totalLogs).toBe(3);
    expect(summary.totalWarnings).toBe(1);
    expect(summary.totalErrors).toBe(1);
  });

  it('records structured JSONL events', async () => {
    recorder.recordRunStart(
      {
        scenario: 'master-pipeline',
        operationMode: 'warmup-publish',
        profileMode: 'rotate-all',
        profileSelectors: ['@user1', '@user2'],
        activeProfileId: 'user1',
      } as any,
      'run-123',
    );

    recorder.recordAccountStart({
      profileId: 'user1',
      order: 1,
      totalAccounts: 2,
      targetSeconds: 1800,
      publishDue: true,
    });

    recorder.recordFeedInteraction({
      profileId: 'user1',
      action: 'LIKE',
      targetId: 'reel-999',
    });

    recorder.recordVisionVerdict({
      step: 'video_selected',
      verified: true,
      provider: 'deepseek-vision',
      confidence: 95,
      explanation: 'Video found in picker',
    });

    await new Promise((r) => setTimeout(r, 100));
    await recorder.flush();

    const jsonlPath = path.join(tempDir, 'overnight-flight-recorder.jsonl');
    const content = await readFile(jsonlPath, 'utf8');
    const lines = content.trim().split('\n').map((l) => JSON.parse(l));

    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines[0].type).toBe('RUN_START');
    expect(lines[1].type).toBe('ACCOUNT_START');
    expect(lines[2].type).toBe('FEED_INTERACTION');
    expect(lines[3].type).toBe('VISION_VERDICT');
    expect(lines[3].data.confidence).toBe(95);

    const summary = recorder.getSummary();
    expect(summary.accountsProcessed['user1']?.interactions.likes).toBe(1);
    expect(summary.visionStats.passed).toBe(1);
  });

  it('persists manual stop, partial progress, and recorded views and saves', async () => {
    recorder.recordRunStart({
      scenario: 'master-pipeline', operationMode: 'pure-warmup', profileMode: 'rotate-all', profileSelectors: ['@user1'],
      activeProfileId: 'user1',
    } as any, 'manual-stop');
    recorder.recordAccountStart({
      profileId: 'user1', order: 5, visit: true, totalAccounts: 4, targetSeconds: 1430, publishDue: false,
    });
    recorder.recordFeedInteraction({ profileId: 'user1', action: 'REEL_VIEW', runId: 'manual-stop' });
    recorder.recordFeedInteraction({ profileId: 'user1', action: 'SWIPE', runId: 'manual-stop' });
    recorder.recordFeedInteraction({ profileId: 'user1', action: 'SAVE', runId: 'manual-stop' });
    recorder.recordFeedInteraction({ profileId: 'user1', action: 'SAVE', runId: 'another-run' });
    recorder.recordFeedCycleSummary({ profileId: 'user1', cycleIndex: 5, accumulatedWarmupSeconds: 979, targetSeconds: 1430 });
    recorder.recordAccountFinish({ profileId: 'user1', warmupAchievedSeconds: 979, publishDone: false, interrupted: false });
    recorder.recordLog({
      id: 'gesture-warning', timestamp: new Date().toISOString(), level: 'warn', source: 'engine',
      message: 'Reels transition was not detected after retry; applying unstick protocol & force flick swipe',
    });
    recorder.recordRunFinish('manual-stop', 'stopped', 100_000);
    await recorder.flush();
    const saved = JSON.parse(await readFile(path.join(tempDir, 'overnight-summary.json'), 'utf8'));
    expect(saved).toMatchObject({
      status: 'stopped',
      accountsProcessed: { user1: { completed: false, warmupAchievedSeconds: 979, reelsWatched: 1, interactions: { saves: 1 } } },
    });
    expect(saved.warningCategories.VPN_ROTATION).toBeUndefined();
  });

  it('captures anomaly screenshot, XML, and json with mocked driver', async () => {
    const mockDriver = {
      takeScreenshot: vi.fn(async () => Buffer.from('fake-png').toString('base64')),
      getPageSource: vi.fn(async () => '<XCUIElementTypeApplication name="Instagram"/>'),
    };

    recorder.setActiveDriver(mockDriver);
    recorder.setActiveProfileId('user1');
    recorder.setActiveStage('publishing');

    const anomaly = await recorder.recordAnomaly('Gallery resolution failed: video not found', mockDriver);

    expect(anomaly).not.toBeNull();
    expect(anomaly?.reason).toContain('Gallery resolution failed');
    expect(anomaly?.screenshotPath).toBeDefined();
    expect(anomaly?.xmlPath).toBeDefined();

    if (anomaly?.screenshotPath) {
      const pngContent = await readFile(anomaly.screenshotPath);
      expect(pngContent.toString()).toBe('fake-png');
    }

    if (anomaly?.xmlPath) {
      const xmlContent = await readFile(anomaly.xmlPath, 'utf8');
      expect(xmlContent).toContain('XCUIElementTypeApplication');
    }

    const summary = recorder.getSummary();
    expect(summary.totalAnomalies).toBe(1);
  });

  it('rate-limits repeated anomalies of the same category', async () => {
    const mockDriver = {
      takeScreenshot: vi.fn(async () => 'base64'),
      getPageSource: vi.fn(async () => '<xml/>'),
    };

    const first = await recorder.recordAnomaly('Transport failure in warmup', mockDriver);
    const second = await recorder.recordAnomaly('Transport failure in warmup', mockDriver);

    expect(first).not.toBeNull();
    expect(second).toBeNull(); // Throttled!
  });

  it('produces a full overnight lifecycle and generates valid summary JSON', async () => {
    recorder.recordRunStart(
      {
        scenario: 'master-pipeline',
        operationMode: 'warmup-publish',
        profileMode: 'rotate-all',
        profileSelectors: ['@acc1', '@acc2'],
        activeProfileId: 'acc1',
      } as any,
      'run-overnight-999',
    );

    recorder.recordAccountStart({
      profileId: 'acc1',
      order: 1,
      totalAccounts: 2,
      targetSeconds: 1800,
      publishDue: true,
    });

    recorder.recordVpnRotation({
      profileId: 'acc1',
      server: 'US Atlanta',
      previousIp: '1.2.3.4',
      currentIp: '5.6.7.8',
      success: true,
      durationMs: 12000,
    });

    recorder.recordFeedCycleSummary({
      profileId: 'acc1',
      cycleIndex: 1,
      accumulatedWarmupSeconds: 600,
      targetSeconds: 1800,
      videosWatchedTotal: 15,
    });

    recorder.recordPublishStep({
      profileId: 'acc1',
      step: 'published_and_verified',
      success: true,
      details: { media: 'video1.mp4' },
    });

    recorder.recordAccountFinish({
      profileId: 'acc1',
      warmupAchievedSeconds: 1800,
      publishDone: true,
      counters: {
        likesCount: 5,
        repostsCount: 2,
        commentsOpenedCount: 3,
        searchesDoneCount: 1,
        videosPublishedCount: 1,
      },
      interrupted: false,
    });

    recorder.recordWdaHealth({
      event: 'auto-heal-network',
      success: true,
      durationMs: 7000,
    });

    recorder.recordRunFinish('run-overnight-999', 'passed', 3600000);

    await new Promise((r) => setTimeout(r, 100));
    await recorder.flush();

    const summaryFile = path.join(tempDir, 'overnight-summary.json');
    const content = JSON.parse(await readFile(summaryFile, 'utf8'));

    expect(content.runId).toBe('run-overnight-999');
    expect(content.status).toBe('completed');
    expect(content.wdaAutoHeals).toBe(1);
    expect(content.vpnRotations).toBe(1);
    expect(content.accountsProcessed['acc1'].published).toBe(true);
    expect(content.accountsProcessed['acc1'].interactions.likes).toBe(5);
    expect(content.accountsProcessed['acc1'].interactions.reposts).toBe(2);
  });

  it('auto-captures suspicious warmup warnings with activeAppInfo and lock state while ignoring benign noise', async () => {
    const mockDriver = {
      execute: vi.fn(async () => ({ bundleId: 'com.apple.springboard' })),
      isLocked: vi.fn(async () => true),
      takeScreenshot: vi.fn(async () => Buffer.from('warn-png').toString('base64')),
      getPageSource: vi.fn(async () => '<XCUIElementTypeApplication name="SpringBoard"/>'),
    };

    recorder.recordRunStart(
      {
        scenario: 'master-pipeline',
        operationMode: 'pure-warmup',
        profileMode: 'rotate-all',
        profileSelectors: ['@wexblood67'],
        activeProfileId: 'wexblood67',
        localDeviceTarget: 'iphone-7-plus',
        deviceUdid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
        deviceIosVersion: '15.8.5',
      } as any,
      'run-diag-1',
    );
    recorder.setActiveDriver(mockDriver);
    recorder.setActiveProfileId('wexblood67');
    recorder.setActiveStage('warmup');

    // Benign noise should NOT trigger anomalies or recentIssues
    recorder.recordLog({
      id: 'noise-1',
      timestamp: new Date().toISOString(),
      level: 'error',
      source: 'appium',
      message: 'Failed to create crash reports client',
    });
    recorder.recordLog({
      id: 'noise-2',
      timestamp: new Date().toISOString(),
      level: 'warn',
      source: 'engine',
      message: 'Run stopped by user',
    });

    // Suspicious warmup warning SHOULD auto-capture anomaly with bundleId + deviceLocked
    recorder.recordLog({
      id: 'warn-1',
      timestamp: new Date().toISOString(),
      level: 'warn',
      source: 'engine',
      message: '[SurfaceNavigator][Diag] Failed to land on home from profile-self in 4200ms',
    });
    recorder.recordLog({
      id: 'warn-2',
      timestamp: new Date().toISOString(),
      level: 'warn',
      source: 'engine',
      message: '[Account Switcher] Экран устройства заблокирован — пробуждаем и разблокируем...',
    });

    await new Promise((r) => setTimeout(r, 150));
    await recorder.flush();

    const summary = recorder.getSummary();
    expect(summary.deviceKey).toBe('iphone-7-plus');
    expect(summary.deviceUdid).toBe('28524b0cfd99874281c1f9cc998870c9f4137c2c');
    expect(summary.deviceIosVersion).toBe('15.8.5');
    expect(summary.totalAnomalies).toBe(2);
    expect(summary.anomalyCountsByCategory['SURFACE_NAV']).toBe(1);
    expect(summary.anomalyCountsByCategory['DEVICE_LOCK']).toBe(1);
    expect(summary.warningCategories['SURFACE_NAV']).toBe(1);
    expect(summary.warningCategories['DEVICE_LOCK']).toBe(1);
    expect(summary.recentIssues.length).toBe(2);

    const logContent = await readFile(path.join(tempDir, 'overnight-flight-recorder.log'), 'utf8');
    expect(logContent).toContain('Device: iphone-7-plus');
    expect(logContent).toContain('App: com.apple.springboard | Locked: true');
  });
});
