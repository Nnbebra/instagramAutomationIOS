import { describe, expect, it } from 'vitest';
import { buildSystemRecap, formatRecapForTelegram, formatCooldown } from './account-recap.js';
import type { SessionStateStore } from './session-state.js';
import type { MediaHistory } from './media-history.js';
import type { DeviceStatus, ServiceStatus, SessionState } from '../shared/types.js';

describe('Account Recap & Upload Statistics', () => {
  it('formats cooldown durations correctly', () => {
    expect(formatCooldown(0)).toBe('Готов к заливу');
    expect(formatCooldown(30 * 60 * 1000)).toBe('30 мин');
    expect(formatCooldown(4 * 3600 * 1000 + 15 * 60 * 1000)).toBe('4 ч 15 мин');
  });

  it('builds system recap with full account metrics and summary stats', async () => {
    const mockStore = {
      get: (id: string): SessionState | null => {
        if (id === 'acc_one') {
          return {
            profileId: 'acc_one',
            date: '2026-09-21',
            warmupSecondsAccumulated: 1800,
            warmupTargetSeconds: 1800,
            publishDoneToday: true,
            plannedPublishMinute: 15,
            lastActionTimestamp: new Date().toISOString(),
            lastPublishedAt: new Date(Date.now() - 3600 * 1000).toISOString(),
            sessionInterrupted: false,
            assignedVpnServer: 'Соединенные Штаты Америки - Miami',
            dailyCounters: { likesCount: 5, repostsCount: 1, commentsOpenedCount: 2, searchesDoneCount: 1, videosPublishedCount: 1 },
            actionHistoryLog: [],
            inspectedTiersHistory: ['english-cs2', 'english-cs2', 'english-general'],
          };
        }
        return null;
      },
    } as unknown as SessionStateStore;

    const mockMediaHistory = {
      publishedPaths: (id: string) => (id === 'acc_one' ? ['video-queue/IMG_2440.MOV'] : []),
      pickNextEligibleVideo: () => 'video-queue/IMG_2441.MOV',
    } as unknown as MediaHistory;

    const wdaStatus: DeviceStatus = { reachable: true, ready: true, message: 'ready', iosVersion: '15.8.5' };
    const appiumStatus: ServiceStatus = { reachable: true, ready: true, message: 'ready' };

    const recap = await buildSystemRecap({
      sessionStateStore: mockStore,
      mediaHistory: mockMediaHistory,
      queueDirectory: 'video-queue',
      wdaStatus,
      appiumStatus,
      externalIp: '198.51.100.22',
      profileIds: ['acc_one', 'acc_two'],
    });

    expect(recap.summary.totalAccounts).toBe(2);
    expect(recap.accounts).toHaveLength(2);

    const accOne = recap.accounts.find(a => a.profileId === 'acc_one')!;
    expect(accOne.publishDoneToday).toBe(true);
    expect(accOne.totalPublishedLifetime).toBe(1);
    expect(accOne.lastPublishedAsset).toBe('IMG_2440.MOV');
    expect(accOne.kpd.tier).toBe('healthy');
    expect(accOne.assignedVpnServer).toBe('Соединенные Штаты Америки - Miami');

    const tgHtml = formatRecapForTelegram(recap);
    expect(tgHtml).toContain('РЕКАП ФЕРМЫ И СТАТИСТИКА ЗАЛИВА');
    expect(tgHtml).toContain('@acc_one');
    expect(tgHtml).toContain('Miami');
    expect(tgHtml).toContain('198.51.100.22');
  });

  it('suppresses stale warmup and stale publication from yesterday', async () => {
    const mockStore = {
      get: (id: string): SessionState | null => {
        if (id === 'stale_acc') {
          return {
            profileId: 'stale_acc',
            date: '2026-09-15', // 5 days ago
            warmupSecondsAccumulated: 1800,
            warmupTargetSeconds: 1800,
            publishDoneToday: true,
            plannedPublishMinute: 15,
            lastActionTimestamp: '2026-09-15T12:00:00.000Z',
            lastPublishedAt: '2026-09-15T12:30:00.000Z',
            sessionInterrupted: false,
            assignedVpnServer: 'Соединенные Штаты Америки - Chicago',
            dailyCounters: { likesCount: 10, repostsCount: 2, commentsOpenedCount: 5, searchesDoneCount: 2, videosPublishedCount: 1 },
            actionHistoryLog: [],
          };
        }
        return null;
      },
    } as unknown as SessionStateStore;

    const mockMediaHistory = {
      publishedPaths: () => ['video-queue/IMG_2440.MOV'],
      pickNextEligibleVideo: () => 'video-queue/IMG_2441.MOV',
    } as unknown as MediaHistory;

    const recap = await buildSystemRecap({
      sessionStateStore: mockStore,
      mediaHistory: mockMediaHistory,
      queueDirectory: 'video-queue',
      wdaStatus: { reachable: true, ready: true, message: 'ready' },
      appiumStatus: { reachable: true, ready: true, message: 'ready' },
      externalIp: '198.51.100.22',
      profileIds: ['stale_acc'],
      now: Date.parse('2026-09-20T12:00:00.000Z'),
    });

    const acc = recap.accounts.find(a => a.profileId === 'stale_acc')!;
    expect(acc.publishDoneToday).toBe(false);
    expect(acc.warmupPercent).toBe(0);
    expect(acc.warmupMinutesAccumulated).toBe(0);
    expect(acc.statusLabel).toBe('⚪ В очереди');
    expect(recap.summary.publishedTodayCount).toBe(0);
  });
});
