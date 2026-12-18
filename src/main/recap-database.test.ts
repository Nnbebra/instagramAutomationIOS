import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { RecapDatabase } from './recap-database.js';
import type { SystemRecapData } from '../shared/types.js';

describe('RecapDatabase', () => {
  let testDirectory: string;
  let db: RecapDatabase;

  beforeEach(async () => {
    testDirectory = await mkdtemp(path.join(tmpdir(), 'flow-recap-test-'));
    db = new RecapDatabase(path.join(testDirectory, 'test_recap.sqlite'));
    await db.initialize();
  });

  afterEach(async () => {
    if (testDirectory) await rm(testDirectory, { recursive: true, force: true });
  });

  it('saves recap run and retrieves account trajectory comparing against previous snapshot', async () => {
    const mockRecapRun1: SystemRecapData = {
      timestamp: new Date(Date.now() - 86400000).toISOString(),
      device: {
        udid: 'test-udid',
        model: 'iPhone 7 Plus',
        iosVersion: '15.8.5',
        wdaReady: true,
        wdaMessage: 'OK',
        appiumReady: true,
        externalIp: '1.2.3.4',
      },
      queue: { totalVideosCount: 5, availablePaths: [] },
      accounts: [
        {
          profileId: 'wexbloodsoftware1',
          assignedVpnServer: 'США',
          kpd: {
            score: 80,
            tier: 'healthy',
            nicheAffinityScore: 80,
            publishDisciplineScore: 80,
            warmupDepthScore: 80,
            freshnessScore: 80,
            p1Ratio: 0.8,
            p1Count: 8,
            totalScannedCount: 10,
            recoveryModeActive: false,
            recommendation: 'OK',
          },
          reachMetrics: {
            profileId: 'wexbloodsoftware1',
            totalPostsCount: 5,
            publishedViaStandCount: 3,
            totalViews: 2000,
            avgViews: 400,
            totalLikes: 140,
            avgLikes: 28,
            totalComments: 12,
            engagementRatePercent: 7.0,
            reachGrowthPercent: 100,
            performanceScorePercent: 85,
            needsBoost: false,
            queuePriorityRank: 1,
            recommendedWarmupMultiplier: 1.0,
            lastAnalyzedAt: new Date().toISOString(),
          },
          recentVideos: [
            { videoIndex: 1, views: 300, likes: 20, comments: 2, engagementRatePercent: 7.3, velocityTrend: 'flat' },
            { videoIndex: 2, views: 350, likes: 24, comments: 2, engagementRatePercent: 7.4, velocityTrend: 'up' },
            { videoIndex: 3, views: 400, likes: 28, comments: 3, engagementRatePercent: 7.7, velocityTrend: 'up' },
            { videoIndex: 4, views: 450, likes: 32, comments: 4, engagementRatePercent: 8.0, velocityTrend: 'up' },
            { videoIndex: 5, views: 500, likes: 36, comments: 5, engagementRatePercent: 8.2, velocityTrend: 'up' },
          ],
          warmupMinutesAccumulated: 30,
          warmupTargetMinutes: 30,
          warmupPercent: 100,
          publishDoneToday: true,
          totalPublishedLifetime: 3,
          lastPublishedAt: new Date().toISOString(),
          lastPublishedAsset: 'video1.mp4',
          cooldownRemainingMs: 0,
          cooldownRemainingText: 'Готов',
          isCooldownActive: false,
          nextEligibleVideo: 'video2.mp4',
          statusLabel: 'Опубликовано',
        },
      ],
      summary: {
        totalAccounts: 1,
        healthyAccountsCount: 1,
        degradedAccountsCount: 0,
        publishedTodayCount: 1,
        readyToPublishCount: 0,
      },
    };

    // Save run 1
    const runId1 = await db.saveRecapRun(mockRecapRun1);
    expect(runId1).toBeDefined();

    // Run 2: Views grow from 400 to 600 (+50% viral breakout)
    const mockRecapRun2 = structuredClone(mockRecapRun1);
    mockRecapRun2.timestamp = new Date().toISOString();
    mockRecapRun2.accounts[0]!.reachMetrics!.avgViews = 600;

    await db.saveRecapRun(mockRecapRun2);

    // Retrieve trajectory
    const trajectory = await db.getAccountTrajectory('wexbloodsoftware1');
    expect(trajectory).not.toBeNull();
    expect(trajectory!.profileId).toBe('wexbloodsoftware1');
    expect(trajectory!.currentAvgViews).toBe(600);
    expect(trajectory!.previousAvgViews).toBe(400);
    expect(trajectory!.viewsDeltaPercent).toBe(50);
    expect(trajectory!.trajectoryState).toBe('viral_breakout');
    expect(trajectory!.trajectoryBadge).toContain('Взрывной рост');
  });

  it('detects shadowban risk trajectory when account views are suppressed', async () => {
    const mockRecap: SystemRecapData = {
      timestamp: new Date().toISOString(),
      device: {
        udid: 'test-udid',
        model: 'iPhone 7 Plus',
        iosVersion: '15.8.5',
        wdaReady: true,
        wdaMessage: 'OK',
        appiumReady: true,
        externalIp: '1.2.3.4',
      },
      queue: { totalVideosCount: 1, availablePaths: [] },
      accounts: [
        {
          profileId: 'shadowbanned_acc',
          assignedVpnServer: 'США',
          kpd: {
            score: 35,
            tier: 'degraded',
            nicheAffinityScore: 30,
            publishDisciplineScore: 30,
            warmupDepthScore: 40,
            freshnessScore: 30,
            p1Ratio: 0.2,
            p1Count: 2,
            totalScannedCount: 10,
            recoveryModeActive: true,
            recommendation: 'Восстановление',
          },
          reachMetrics: {
            profileId: 'shadowbanned_acc',
            totalPostsCount: 4,
            publishedViaStandCount: 2,
            totalViews: 90,
            avgViews: 22,
            totalLikes: 4,
            avgLikes: 1,
            totalComments: 0,
            engagementRatePercent: 4.4,
            reachGrowthPercent: 15,
            performanceScorePercent: 30,
            needsBoost: true,
            shadowbanRisk: true,
            queuePriorityRank: 1,
            recommendedWarmupMultiplier: 1.5,
            lastAnalyzedAt: new Date().toISOString(),
          },
          warmupMinutesAccumulated: 10,
          warmupTargetMinutes: 30,
          warmupPercent: 33,
          publishDoneToday: false,
          totalPublishedLifetime: 2,
          lastPublishedAt: null,
          lastPublishedAsset: null,
          cooldownRemainingMs: 0,
          cooldownRemainingText: 'Готов',
          isCooldownActive: false,
          nextEligibleVideo: null,
          statusLabel: 'Режим восстановления',
        },
      ],
      summary: {
        totalAccounts: 1,
        healthyAccountsCount: 0,
        degradedAccountsCount: 1,
        publishedTodayCount: 0,
        readyToPublishCount: 1,
      },
    };

    await db.saveRecapRun(mockRecap);
    const trajectory = await db.getAccountTrajectory('shadowbanned_acc');
    expect(trajectory).not.toBeNull();
    expect(trajectory!.trajectoryState).toBe('shadowban_risk');
    expect(trajectory!.trajectoryBadge).toContain('Теневой бан');
    expect(trajectory!.recommendations[0]).toContain('Приостановить');
  });

  it('registers accounts and syncs legacy accounts into SQLite accounts table', async () => {
    await db.registerAccount('new_harvested_acc', { deviceModel: 'iphone-7-plus', source: 'test' });
    expect(await db.isAccountRegistered('new_harvested_acc')).toBe(true);
    expect(await db.isAccountRegistered('@new_harvested_acc')).toBe(true);

    const count = await db.syncLegacyAccounts([
      { profileId: 'legacy_acc_1' },
      { profileId: 'legacy_acc_2' },
    ]);
    expect(count).toBe(2);

    const registered = await db.getRegisteredAccounts();
    expect(registered).toContain('new_harvested_acc');
    expect(registered).toContain('legacy_acc_1');
    expect(registered).toContain('legacy_acc_2');
  });

  it('syncDeviceAccounts correctly computes diff (added, removed, retained) and soft-removes', async () => {
    // Initial sync with 3 accounts
    const diff1 = await db.syncDeviceAccounts('iphone-7-plus', ['celestelle40', 'dollface6381', 'dead_account']);
    expect(diff1.added).toEqual(['celestelle40', 'dollface6381', 'dead_account']);
    expect(diff1.removed).toEqual([]);
    expect(diff1.retained).toEqual([]);
    expect(diff1.totalActive).toBe(3);

    // Second sync: dead_account removed, wexblood227 and wexblood2242 added
    const diff2 = await db.syncDeviceAccounts('iphone-7-plus', [
      'celestelle40',
      'dollface6381',
      'wexblood227',
      'wexblood2242',
    ]);
    expect(diff2.retained).toEqual(['celestelle40', 'dollface6381']);
    expect(diff2.added).toEqual(['wexblood227', 'wexblood2242']);
    expect(diff2.removed).toEqual(['dead_account']);
    expect(diff2.totalActive).toBe(4);

    // Verify active accounts in DB
    const active = await db.getRegisteredAccounts('iphone-7-plus');
    expect(active).toHaveLength(4);
    expect(active).toContain('celestelle40');
    expect(active).toContain('dollface6381');
    expect(active).toContain('wexblood227');
    expect(active).toContain('wexblood2242');
    expect(active).not.toContain('dead_account');

    // Verify dead_account status in SQLite is 'removed'
    const rows = await db.querySql<{ status: string }>('SELECT status FROM accounts WHERE profile_id = "dead_account"');
    expect(rows[0]?.status).toBe('removed');
  });
});
