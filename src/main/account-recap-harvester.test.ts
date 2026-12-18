import { describe, it, expect, vi } from 'vitest';
import {
  parseViewsFromLabel,
  parseHeaderCount,
  formatHarvestRecapForTelegram,
  extractElementsFromXml,
  reconcileAccounts,
  isDrawerOpenInXml,
} from './account-recap-harvester.js';
import type { SystemRecapData } from '../shared/types.js';

describe('account-recap-harvester', () => {
  describe('parseViewsFromLabel', () => {
    it('correctly parses 0 views from Russian accessibility label', () => {
      expect(parseViewsFromLabel('Видео Reels от wexblood007 — 0 воспроизведений')).toBe(0);
    });

    it('correctly parses 1 view from Russian accessibility label', () => {
      expect(parseViewsFromLabel('Видео Reels от wexblood007 — 1 воспроизведение')).toBe(1);
    });

    it('correctly parses 138 views from Russian accessibility label', () => {
      expect(parseViewsFromLabel('Видео Reels от wexblood007 — 138 воспроизведений')).toBe(138);
    });

    it('correctly parses 1.4K views from Russian accessibility label', () => {
      expect(parseViewsFromLabel('Видео Reels от wexblood007 — 1.4K воспроизведений')).toBe(1400);
      expect(parseViewsFromLabel('Видео Reels от wexblood007 — 1,4K воспроизведений')).toBe(1400);
    });

    it('correctly parses 2.5M views from English accessibility label', () => {
      expect(parseViewsFromLabel('Reels video by wexblood007 — 2.5M plays')).toBe(2500000);
    });

    it('returns 0 for non-matching or empty labels', () => {
      expect(parseViewsFromLabel('')).toBe(0);
      expect(parseViewsFromLabel('Просто картинка')).toBe(0);
    });
  });

  describe('parseHeaderCount', () => {
    it('extracts numbers from posts, followers and following labels', () => {
      expect(parseHeaderCount('19 публикации')).toBe(19);
      expect(parseHeaderCount('13 подписчики')).toBe(13);
      expect(parseHeaderCount('35 подписки')).toBe(35);
      expect(parseHeaderCount('1.2K подписчики')).toBe(1200);
      expect(parseHeaderCount('0')).toBe(0);
    });
  });

  describe('extractElementsFromXml', () => {
    it('parses XML tags and extracts attributes', () => {
      const xml = `
        <XCUIElementTypeButton name="user-switch-title-button" label="wexblood007" value="" x="122" y="44" width="159" height="47"/>
        <XCUIElementTypeCell name="reels-video-thumbnail" label="Видео Reels от wexblood007 — 138 воспроизведений" value="" x="16" y="196" width="127" height="226"/>
      `;
      const elems = extractElementsFromXml(xml);
      expect(elems.length).toBe(2);
      expect(elems[0]?.name).toBe('user-switch-title-button');
      expect(elems[0]?.label).toBe('wexblood007');
      expect(elems[1]?.name).toBe('reels-video-thumbnail');
      expect(elems[1]?.x).toBe(16);
      expect(elems[1]?.y).toBe(196);
    });
  });

  describe('reconcileAccounts', () => {
    it('automatically skips the VPN swap profile from analysis queue', async () => {
      const result = await reconcileAccounts({
        discoveredOnDevice: ['wexblood007', 'swap_acc_vpn', 'flosser.99'],
        configuredDbAccounts: ['wexblood007', 'swap_acc_vpn', 'flosser.99'],
        vpnSwapProfileId: 'swap_acc_vpn',
      });

      expect(result.skippedSwapAccounts).toContain('swap_acc_vpn');
      expect(result.targetAccounts).toEqual(['wexblood007', 'flosser.99']);
      expect(result.targetAccounts).not.toContain('swap_acc_vpn');
    });

    it('prompts user when an unmapped account is found on device and adds it if approved', async () => {
      const onDiscrepancy = vi.fn().mockResolvedValue('add');
      const onAccountAdded = vi.fn();

      const result = await reconcileAccounts({
        discoveredOnDevice: ['wexblood007', 'unmapped_secret_account'],
        configuredDbAccounts: ['wexblood007'],
        vpnSwapProfileId: 'vpn_swap_acc',
        onDiscrepancy,
        onAccountAdded,
      });

      expect(onDiscrepancy).toHaveBeenCalledWith('unmapped_secret_account');
      expect(onAccountAdded).toHaveBeenCalledWith('unmapped_secret_account');
      expect(result.addedAccounts).toContain('unmapped_secret_account');
      expect(result.targetAccounts).toContain('unmapped_secret_account');
      expect(result.targetAccounts).toContain('wexblood007');
    });

    it('skips unmapped account when user decides to skip', async () => {
      const onDiscrepancy = vi.fn().mockResolvedValue('skip');

      const result = await reconcileAccounts({
        discoveredOnDevice: ['wexblood007', 'skip_this_account'],
        configuredDbAccounts: ['wexblood007'],
        onDiscrepancy,
      });

      expect(onDiscrepancy).toHaveBeenCalledWith('skip_this_account');
      expect(result.targetAccounts).toEqual(['wexblood007']);
      expect(result.addedAccounts).toEqual([]);
    });

    it('identifies and skips accounts in DB that are missing on the device', async () => {
      const result = await reconcileAccounts({
        discoveredOnDevice: ['wexblood227', 'wexblood2242', 'celestelle40', 'dollface6381'],
        configuredDbAccounts: ['celestelle40', 'dollface6381', 'dead_acc1', 'dead_acc2'],
      });

      expect(result.missingOnDevice).toEqual(['dead_acc1', 'dead_acc2']);
      expect(result.targetAccounts).toEqual(['wexblood227', 'wexblood2242', 'celestelle40', 'dollface6381']);
      expect(result.addedAccounts).toEqual(['wexblood227', 'wexblood2242']);
    });
  });

  describe('isDrawerOpenInXml', () => {
    it('detects drawer with Meta Accounts Center buttons', () => {
      expect(isDrawerOpenInXml([
        { name: 'bottom_sheet_background', label: '', value: '' },
      ])).toBe(true);

      expect(isDrawerOpenInXml([
        { name: 'Add Instagram Account', label: 'Add Instagram Account', value: '' },
      ])).toBe(true);

      expect(isDrawerOpenInXml([
        { name: 'INSTAGRAM profile, wexblood227, 24 notifications', label: 'INSTAGRAM profile, wexblood227, 24 notifications', value: '' },
      ])).toBe(true);

      expect(isDrawerOpenInXml([
        { name: 'user-switch-title-button', label: 'wexblood227', value: '' },
        { name: 'grid-tab', label: 'grid', value: '' },
      ])).toBe(false);
    });
  });

  describe('formatHarvestRecapForTelegram', () => {
    it('generates rich telegram HTML with account stats, 3 reels, and verdict', () => {
      const mockRecap: SystemRecapData = {
        timestamp: '2026-10-12T21:00:00.000Z',
        device: {
          udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
          model: 'iPhone 7 Plus',
          iosVersion: '15.8.5',
          wdaReady: true,
          wdaMessage: 'Live',
          appiumReady: true,
          externalIp: null,
        },
        queue: { totalVideosCount: 0, availablePaths: [] },
        summary: {
          totalAccounts: 2,
          healthyAccountsCount: 1,
          degradedAccountsCount: 1,
          publishedTodayCount: 0,
          readyToPublishCount: 1,
        },
        accounts: [
          {
            profileId: 'wexblood007',
            assignedVpnServer: 'США: Washington',
            kpd: { score: 90, tier: 'healthy' } as any,
            reachMetrics: {
              profileId: 'wexblood007',
              totalPostsCount: 19,
              totalViews: 510,
              avgViews: 170,
              totalLikes: 45,
              avgLikes: 15,
              totalComments: 5,
              engagementRatePercent: 9.8,
              reachGrowthPercent: 35,
              performanceScorePercent: 92,
              needsBoost: false,
              queuePriorityRank: 1,
              recommendedWarmupMultiplier: 1.0,
              lastAnalyzedAt: '2026-10-12T21:00:00.000Z',
              publishedViaStandCount: 2,
            },
            trajectory: {
              profileId: 'wexblood007',
              currentAvgViews: 170,
              previousAvgViews: null,
              viewsDeltaPercent: 35,
              currentErPercent: 9.8,
              previousErPercent: null,
              erDeltaPercent: 0,
              trajectoryState: 'viral_breakout',
              trajectoryBadge: '🚀 Взрывной рост (+35% на 3 видео)',
              recommendations: ['🔥 Аккаунт на волне рекомендаций!'],
              warmupMultiplier: 1.0,
              recentVideos: [
                { videoIndex: 1, views: 120, likes: 8, comments: 1, engagementRatePercent: 7.5, velocityTrend: 'up' },
                { videoIndex: 2, views: 250, likes: 14, comments: 2, engagementRatePercent: 6.4, velocityTrend: 'rocket' },
                { videoIndex: 3, views: 350, likes: 15, comments: 1, engagementRatePercent: 4.5, velocityTrend: 'up' },
              ],
            },
            recentVideos: [
              { videoIndex: 1, views: 120, likes: 8, comments: 1, engagementRatePercent: 7.5, velocityTrend: 'up' },
              { videoIndex: 2, views: 250, likes: 14, comments: 2, engagementRatePercent: 6.4, velocityTrend: 'rocket' },
              { videoIndex: 3, views: 350, likes: 15, comments: 1, engagementRatePercent: 4.5, velocityTrend: 'up' },
            ],
            warmupMinutesAccumulated: 30,
            warmupTargetMinutes: 30,
            warmupPercent: 100,
            publishDoneToday: false,
            totalPublishedLifetime: 19,
            lastPublishedAt: null,
            lastPublishedAsset: null,
            cooldownRemainingMs: 0,
            cooldownRemainingText: 'Готов к заливу',
            isCooldownActive: false,
            nextEligibleVideo: null,
            statusLabel: '🟢 Готов: Прогрев + Публикация',
          },
        ],
      };

      const html = formatHarvestRecapForTelegram(mockRecap);
      expect(html).toContain('РЕКАП И СТАТИСТИКА ИНСТАГРАМ АККАУНТОВ');
      expect(html).toContain('@wexblood007');
      expect(html).toContain('Публикаций:</b> 19');
      expect(html).toContain('170');
      expect(html).toContain('9.8%');
      expect(html).toContain('3 последних Reels:');
      expect(html).toContain('Режим: Прогрев + Публикация (По КД)');
      expect(html).toContain('recap_analytics.sqlite');
    });
  });
});
