import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AccountReachAnalyzer,
  computeAccountReachMetrics,
  filterLowReachAccounts,
  type RawAccountStatsInput,
} from './account-reach-analyzer.js';
import type { AccountReachMetrics } from '../shared/types.js';
import { SessionStateStore } from './session-state.js';
import { MediaHistory } from './media-history.js';
import { getAdaptiveWarmupPlan } from './adaptive-warmup.js';
import type { AccountKpdMetrics, RunConfig } from '../shared/types.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    if (!directory.startsWith(os.tmpdir())) throw new Error('Refusing to remove a non-temporary path');
    await rm(directory, { recursive: true, force: true });
  }
});

describe('AccountReachAnalyzer & Adaptive Prioritization', () => {
  describe('computeAccountReachMetrics', () => {
    it('flags underperforming account with low video count as needing boost', () => {
      const raw: RawAccountStatsInput = {
        profileId: 'wexblood676767',
        totalPostsCount: 1,
        publishedViaStandCount: 1,
        totalViews: 450,
        totalLikes: 25,
        totalComments: 3,
        lastPublishedAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
      };

      const cohortAverages = {
        avgPosts: 5.5,
        avgViewsPerVideo: 1200,
        avgLikesPerVideo: 75,
        benchmarkTargetPosts: 7,
      };

      const metrics = computeAccountReachMetrics('wexblood676767', raw, cohortAverages);

      expect(metrics.needsBoost).toBe(true);
      expect(metrics.recommendedWarmupMultiplier).toBeGreaterThanOrEqual(1.35);
      expect(metrics.boostReason).toContain('мало видео');
      expect(metrics.performanceScorePercent).toBeLessThan(70);
    });

    it('marks high-performing account with good video count and views as healthy', () => {
      const raw: RawAccountStatsInput = {
        profileId: 'wexblood007',
        totalPostsCount: 8,
        publishedViaStandCount: 6,
        totalViews: 12000,
        totalLikes: 850,
        totalComments: 90,
        lastPublishedAt: new Date(Date.now() - 5 * 3600 * 1000).toISOString(),
      };

      const cohortAverages = {
        avgPosts: 5,
        avgViewsPerVideo: 1000,
        avgLikesPerVideo: 65,
        benchmarkTargetPosts: 6,
      };

      const metrics = computeAccountReachMetrics('wexblood007', raw, cohortAverages);

      expect(metrics.needsBoost).toBe(false);
      expect(metrics.recommendedWarmupMultiplier).toBe(1.0);
      expect(metrics.performanceScorePercent).toBeGreaterThanOrEqual(70);
      expect(metrics.engagementRatePercent).toBeCloseTo(7.83, 1);
    });
  });

  describe('AccountReachAnalyzer.analyze', () => {
    it('analyzes all accounts, orders underperforming accounts first, and updates session state', async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'reach-analysis-test-'));
      temporaryDirectories.push(directory);

      const sessionStore = new SessionStateStore(path.join(directory, 'session-state.json'));
      await sessionStore.initialize();

      const mediaHistory = new MediaHistory(path.join(directory, 'media-history.json'));
      await mediaHistory.initialize();

      const mockConfig: RunConfig = {
        scenario: 'master-pipeline',
        operationMode: 'warmup-publish',
        activeProfileId: 'wexbloodsoftware1',
        profileMode: 'rotate-all',
        profileSelectors: [
          'profile-wexbloodsoftware1',
          'profile-wexblood007',
          'profile-wexblood676767',
        ],
        cycles: 10,
        delayMinMs: 1000,
        delayMaxMs: 3000,
        clickProbability: 0,
        maxAllowlistClicks: 0,
        sequentialAccountMode: true,
        sessionTimeoutMinutes: 30,
        sessionJitterSeconds: 60,
        testKeywords: ['cs2', 'csgo'],
        seed: 12345,
        allowedClickSelectors: [],
        profileSwitcherSelector: '~user-switch-title-button',
        manageAppium: false,
        mediaPath: '',
        mediaSeederBundleId: 'com.himaksim.MediaSeeder',
        mediaOpenPickerSelector: '~create',
        mediaPreviewSelector: '~share-sheet-share-button',
        useExistingPhotoLibraryMedia: false,
        enableLiveInteractions: false,
        enableShareConfirm: false,
        publishConfirmed: false,
        bundleId: 'com.burbn.instagram',
        validationSessionSeconds: 0,
      };

      // Set up account states:
      // wexbloodsoftware1 has 5 videos and high engagement
      // wexblood676767 has 0 videos (new/lagging account)
      // wexblood007 has 3 videos
      const today = new Date().toISOString().slice(0, 10);
      await sessionStore.ensure('wexbloodsoftware1', today, { warmupTargetSeconds: 1800, plannedPublishMinute: 20 });
      await sessionStore.update('wexbloodsoftware1', {
        dailyCounters: { videosPublishedCount: 5, likesCount: 40, commentsOpenedCount: 8, repostsCount: 0, searchesDoneCount: 4 },
      });

      await sessionStore.ensure('wexblood676767', today, { warmupTargetSeconds: 1800, plannedPublishMinute: 20 });
      await sessionStore.update('wexblood676767', {
        dailyCounters: { videosPublishedCount: 0, likesCount: 0, commentsOpenedCount: 0, repostsCount: 0, searchesDoneCount: 0 },
      });

      await sessionStore.ensure('wexblood007', today, { warmupTargetSeconds: 1800, plannedPublishMinute: 20 });
      await sessionStore.update('wexblood007', {
        dailyCounters: { videosPublishedCount: 3, likesCount: 20, commentsOpenedCount: 3, repostsCount: 0, searchesDoneCount: 2 },
      });

      const analyzer = new AccountReachAnalyzer(
        sessionStore,
        mediaHistory,
        () => mockConfig,
      );

      const result = await analyzer.analyze();

      expect(result.totalAccounts).toBe(3);
      expect(result.accounts).toHaveLength(3);
      expect(result.prioritizedQueueOrder).toHaveLength(3);

      // wexblood676767 has 0 videos and lowest performance score, so it MUST be #1 in prioritizedQueueOrder!
      expect(result.prioritizedQueueOrder[0]).toBe('wexblood676767');
      expect(result.accounts[0]!.profileId).toBe('wexblood676767');
      expect(result.accounts[0]!.queuePriorityRank).toBe(1);
      expect(result.accounts[0]!.needsBoost).toBe(true);
      expect(result.accounts[0]!.recommendedWarmupMultiplier).toBe(1.5);

      // Verify that SessionStateStore was updated with reachMetrics
      const savedState = sessionStore.get('wexblood676767');
      expect(savedState?.reachMetrics).toBeDefined();
      expect(savedState?.reachMetrics?.needsBoost).toBe(true);
      expect(savedState?.reachMetrics?.queuePriorityRank).toBe(1);

      // Verify that sessionStore.getPrioritizedProfileIds prioritizes wexblood676767 first
      const prioritized = sessionStore.getPrioritizedProfileIds(
        ['wexbloodsoftware1', 'wexblood007', 'wexblood676767'],
        today,
        'warmup-publish',
      );
      expect(prioritized[0]).toBe('wexblood676767');
    });
  });

  describe('Adaptive Warmup Integration', () => {
    it('applies 1.5x multiplier and deep exploration when needsBoost is true', () => {
      const mockKpd: AccountKpdMetrics = {
        score: 75,
        tier: 'healthy',
        nicheAffinityScore: 80,
        publishDisciplineScore: 80,
        warmupDepthScore: 70,
        freshnessScore: 85,
        p1Ratio: 0.3,
        p1Count: 6,
        totalScannedCount: 20,
        recoveryModeActive: false,
        recommendation: 'Optimal',
      };

      const reachMetrics = {
        profileId: 'wexblood676767',
        totalPostsCount: 1,
        publishedViaStandCount: 1,
        totalViews: 300,
        avgViews: 300,
        totalLikes: 15,
        avgLikes: 15,
        totalComments: 2,
        engagementRatePercent: 5.67,
        reachGrowthPercent: 35.0,
        performanceScorePercent: 38,
        needsBoost: true,
        recommendedWarmupMultiplier: 1.5,
        queuePriorityRank: 1,
        lastAnalyzedAt: new Date().toISOString(),
      };

      const plan = getAdaptiveWarmupPlan(mockKpd, 1800, reachMetrics);

      // Base target is 1800, with 1.5x multiplier it should be 2700s (45 minutes!)
      expect(plan.targetWarmupSeconds).toBe(2700);
      expect(plan.dwellMultiplierP1).toBe(1.25);
      expect(plan.searchTriggerAfterNonPriority1).toBe(6); // Tighter search trigger (6 instead of 10)
      expect(plan.requireStoriesWarmup).toBe(true);
      expect(plan.requireCreatorProfileInspect).toBe(true);
      expect(plan.boostSaveBookmarks).toBe(true);
      expect(plan.guidanceMessage).toContain('УСКОРЕННЫЙ НАГОН ОХВАТОВ');
    });
  });

  describe('filterLowReachAccounts', () => {
    it('correctly filters shadowbanned accounts from healthy and fresh batch accounts', () => {
      const metricsList: AccountReachMetrics[] = [
        {
          profileId: 'shadowbanned_user',
          totalPostsCount: 4,
          publishedViaStandCount: 4,
          totalViews: 120,
          avgViews: 30,
          totalLikes: 2,
          avgLikes: 0,
          totalComments: 0,
          engagementRatePercent: 1.6,
          reachGrowthPercent: 5,
          performanceScorePercent: 18,
          needsBoost: true,
          queuePriorityRank: 1,
          recommendedWarmupMultiplier: 1.5,
          lastAnalyzedAt: new Date().toISOString(),
        },
        {
          profileId: 'healthy_user',
          totalPostsCount: 5,
          publishedViaStandCount: 5,
          totalViews: 6500,
          avgViews: 1300,
          totalLikes: 420,
          avgLikes: 84,
          totalComments: 35,
          engagementRatePercent: 7.0,
          reachGrowthPercent: 130,
          performanceScorePercent: 88,
          needsBoost: false,
          queuePriorityRank: 2,
          recommendedWarmupMultiplier: 1.0,
          lastAnalyzedAt: new Date().toISOString(),
        },
        {
          profileId: 'fresh_batch_account',
          totalPostsCount: 0,
          publishedViaStandCount: 0,
          totalViews: 0,
          avgViews: 0,
          totalLikes: 0,
          avgLikes: 0,
          totalComments: 0,
          engagementRatePercent: 0,
          reachGrowthPercent: 0,
          performanceScorePercent: 20,
          needsBoost: true,
          queuePriorityRank: 3,
          recommendedWarmupMultiplier: 1.5,
          lastAnalyzedAt: new Date().toISOString(),
        },
      ];

      const res = filterLowReachAccounts(metricsList);
      expect(res.shadowbannedHandles).toEqual(['shadowbanned_user']);
      expect(res.eligibleHandles).toContain('healthy_user');
      expect(res.eligibleHandles).toContain('fresh_batch_account');
      expect(res.newBatchHandles).toEqual(['fresh_batch_account']);
      expect(res.details['shadowbanned_user']?.tier).toBe('shadowbanned');
      expect(res.details['shadowbanned_user']?.reason).toContain('порог теневого бана');
      expect(res.details['fresh_batch_account']?.tier).toBe('new-batch');
    });
  });
});

