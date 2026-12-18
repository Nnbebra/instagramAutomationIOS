import path from 'node:path';
import { readdir } from 'node:fs/promises';
import type {
  AccountRecapItem,
  DeviceStatus,
  ServiceStatus,
  SystemRecapData,
} from '../shared/types.js';
import type { SessionStateStore } from './session-state.js';
import type { MediaHistory } from './media-history.js';
import { getPublishCooldownRemainingMs, isPublishOnCooldown, localDateKey, WARMUP_STALE_AFTER_MS } from './daily-schedule.js';
import { calculateAccountKpd } from './adaptive-warmup.js';
import { analyze5RecentVideos } from './account-video-analyzer.js';

export interface BuildRecapOptions {
  sessionStateStore: SessionStateStore;
  mediaHistory: MediaHistory;
  queueDirectory: string;
  wdaStatus: DeviceStatus;
  appiumStatus: ServiceStatus;
  externalIp: string | null;
  profileIds: string[];
  profileVpnServers?: Record<string, string>;
  now?: number;
}

export function formatCooldown(ms: number): string {
  if (ms <= 0) return 'Готов к заливу';
  const hours = Math.floor(ms / (3600 * 1000));
  const minutes = Math.ceil((ms % (3600 * 1000)) / (60 * 1000));
  if (hours > 0) {
    return `${hours} ч ${minutes} мин`;
  }
  return `${minutes} мин`;
}

/**
 * Builds a comprehensive audit recap of device, queues, and accounts
 */
export async function buildSystemRecap(options: BuildRecapOptions): Promise<SystemRecapData> {
  const {
    sessionStateStore,
    mediaHistory,
    queueDirectory,
    wdaStatus,
    appiumStatus,
    externalIp,
    profileIds,
    profileVpnServers = {},
    now = Date.now(),
  } = options;

  // 1. Read video queue
  let availableQueuePaths: string[] = [];
  try {
    const files = await readdir(queueDirectory);
    availableQueuePaths = files
      .filter(f => /\.(mp4|mov|m4v)$/iu.test(f))
      .map(f => path.join(queueDirectory, f));
  } catch {
    availableQueuePaths = [];
  }

  // 2. Build account items
  const accounts: AccountRecapItem[] = [];

  for (const rawProfileId of profileIds) {
    const cleanId = rawProfileId.replace(/^@+/u, '').trim().toLowerCase();
    const state = sessionStateStore.get(cleanId);
    const kpd = calculateAccountKpd(state);

    const assignedVpn =
      profileVpnServers[cleanId] ||
      state?.assignedVpnServer ||
      'Соединенные Штаты Америки - Washington';

    const publishedPaths = mediaHistory.publishedPaths(cleanId);
    const totalPublishedLifetime = publishedPaths.length;

    let lastPublishedAt: string | null = null;
    let lastPublishedAsset: string | null = null;
    if (state?.lastPublishedAt) {
      lastPublishedAt = state.lastPublishedAt;
    }
    if (publishedPaths.length > 0) {
      const lastPath = publishedPaths[publishedPaths.length - 1]!;
      lastPublishedAsset = path.basename(lastPath);
    }

    const cooldownRemainingMs = state ? getPublishCooldownRemainingMs(state, now) : 0;
    const isCooldownActive = state ? isPublishOnCooldown(state, now) : false;
    const cooldownRemainingText = formatCooldown(cooldownRemainingMs);

    const nextEligible = mediaHistory.pickNextEligibleVideo(cleanId, availableQueuePaths);
    const nextEligibleVideo = nextEligible ? path.basename(nextEligible) : null;

    const todayDate = localDateKey(new Date(now));
    const isToday = state?.date === todayDate;
    const lastActionMs = state?.lastWarmupFinishedAt || state?.lastActionTimestamp
      ? Date.parse(state.lastWarmupFinishedAt || state.lastActionTimestamp!)
      : NaN;
    const isRecentOvernight = !Number.isNaN(lastActionMs) && (now - lastActionMs) < WARMUP_STALE_AFTER_MS;
    const isStateValidForToday = Boolean(state && (isToday || isRecentOvernight));

    const warmupSec = isStateValidForToday ? (state?.warmupSecondsAccumulated ?? 0) : 0;
    const targetSec = state?.warmupTargetSeconds ?? 1800;
    const warmupPercent = targetSec > 0 ? Math.min(100, Math.round((warmupSec / targetSec) * 100)) : 0;
    const isPublishedToday = Boolean(state?.publishDoneToday && isStateValidForToday);

    // Deep 5-video analysis for the account
    const v5Analysis = analyze5RecentVideos(cleanId, state ?? undefined, state?.reachMetrics, mediaHistory);

    let statusLabel = '⚪ В очереди';
    if (isPublishedToday) {
      statusLabel = '🟢 Опубликовано сегодня (1/1)';
    } else if (kpd.recoveryModeActive || v5Analysis.trajectoryState === 'shadowban_risk') {
      statusLabel = '🔴 Режим восстановления КПД';
    } else if (isCooldownActive) {
      statusLabel = `🟡 Кулдаун (${cooldownRemainingText})`;
    } else if (!nextEligible && availableQueuePaths.length > 0) {
      statusLabel = '⚠️ Все видео очереди опубликованы (нет свежих)';
    } else if (warmupPercent >= 100) {
      statusLabel = '✅ Прогрет, готов к заливу';
    } else if (warmupPercent > 0) {
      statusLabel = `🔄 Прогрев (${warmupPercent}%)`;
    }

    accounts.push({
      profileId: cleanId,
      assignedVpnServer: assignedVpn,
      kpd,
      reachMetrics: state?.reachMetrics,
      recentVideos: v5Analysis.videos,
      trajectory: {
        profileId: cleanId,
        currentAvgViews: v5Analysis.avgViews,
        previousAvgViews: null,
        viewsDeltaPercent: v5Analysis.trendSlope,
        currentErPercent: v5Analysis.avgErPercent,
        previousErPercent: null,
        erDeltaPercent: 0,
        trajectoryState: v5Analysis.trajectoryState,
        trajectoryBadge: v5Analysis.trajectoryBadge,
        recommendations: v5Analysis.recommendations,
        warmupMultiplier: v5Analysis.warmupMultiplier,
        recentVideos: v5Analysis.videos,
      },
      warmupMinutesAccumulated: Math.round(warmupSec / 60),
      warmupTargetMinutes: Math.round(targetSec / 60),
      warmupPercent,
      publishDoneToday: isPublishedToday,
      totalPublishedLifetime,
      lastPublishedAt,
      lastPublishedAsset,
      cooldownRemainingMs,
      cooldownRemainingText,
      isCooldownActive,
      nextEligibleVideo,
      statusLabel,
    });
  }

  // 3. Summary
  const totalAccounts = accounts.length;
  const healthyAccountsCount = accounts.filter(a => a.kpd.tier === 'healthy').length;
  const degradedAccountsCount = accounts.filter(a => a.kpd.tier === 'degraded').length;
  const publishedTodayCount = accounts.filter(a => a.publishDoneToday).length;
  const readyToPublishCount = accounts.filter(a => !a.publishDoneToday && !a.isCooldownActive).length;

  return {
    timestamp: new Date(now).toISOString(),
    device: {
      udid: wdaStatus.deviceName ?? '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      model: 'iPhone 7 Plus',
      iosVersion: wdaStatus.iosVersion ?? '15.8.5',
      wdaReady: wdaStatus.ready,
      wdaMessage: wdaStatus.message,
      appiumReady: appiumStatus.ready,
      externalIp,
    },
    queue: {
      totalVideosCount: availableQueuePaths.length,
      availablePaths: availableQueuePaths,
    },
    accounts,
    summary: {
      totalAccounts,
      healthyAccountsCount,
      degradedAccountsCount,
      publishedTodayCount,
      readyToPublishCount,
    },
  };
}

/**
 * Formats SystemRecapData into rich Telegram HTML
 */
export function formatRecapForTelegram(recap: SystemRecapData): string {
  const timeStr = new Date(recap.timestamp).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const wdaBadge = recap.device.wdaReady ? '🟢 WDA онлайн' : '🔴 WDA офлайн';
  const appiumBadge = recap.device.appiumReady ? '🟢 Appium 3.6' : '🔴 Appium стоп';
  const ipBadge = recap.device.externalIp ? `<code>${recap.device.externalIp}</code>` : 'не определён';

  let text =
    `📈 <b>РЕКАП ФЕРМЫ И СТАТИСТИКА ЗАЛИВА</b> (на ${timeStr})\n\n` +
    `📱 <b>Устройство:</b> iPhone 7 Plus (iOS ${recap.device.iosVersion})\n` +
    `🔌 <b>Транспорт:</b> ${wdaBadge} • ${appiumBadge}\n` +
    `🌐 <b>Внешний IP:</b> ${ipBadge}\n` +
    `🎬 <b>Видеоочередь:</b> <b>${recap.queue.totalVideosCount}</b> файлов доступно для залива\n\n` +
    `👥 <b>АККАУНТЫ, КПД И АНАЛИЗ 5 ПОСЛЕДНИХ ВИДЕО (${recap.accounts.length}):</b>\n`;

  for (const acc of recap.accounts) {
    const kpdEmoji =
      acc.kpd.tier === 'healthy' ? '🟢' : acc.kpd.tier === 'moderate' ? '🟡' : '🔴';
    const publishEmoji = acc.publishDoneToday ? '✅ 1/1 (Опубликовано)' : '⏳ 0/1';
    const cooldownInfo = acc.isCooldownActive ? `⏳ КД: <b>${acc.cooldownRemainingText}</b>` : '🟢 Кулдаун чист';
    const nextVideo = acc.nextEligibleVideo ? `<code>${acc.nextEligibleVideo}</code>` : '⚠️ <i>Нет свежих видео (очередь исчерпана)</i>';
    const trajBadge = acc.trajectory?.trajectoryBadge || '📈 В движении';

    let videoLines = '';
    if (acc.recentVideos && acc.recentVideos.length > 0) {
      videoLines = `🎬 <b>5 последних Reels (просмотры • лайки • ER):</b>\n` +
        acc.recentVideos
          .map(v => {
            const isLatest = v.videoIndex === acc.recentVideos!.length;
            const trendIcon = v.velocityTrend === 'rocket' ? '🚀' : (v.velocityTrend === 'up' ? '↗️' : (v.velocityTrend === 'down' ? '↘️' : '➡️'));
            return `   • V${v.videoIndex}: <b>${v.views}</b> 👁 | ${v.likes} ❤️ (${v.engagementRatePercent}% ER) ${trendIcon} ${isLatest ? '<i>[свежее]</i>' : ''}`;
          })
          .join('\n') + '\n';
    }

    const aiRecommendation = acc.trajectory?.recommendations && acc.trajectory.recommendations.length > 0
      ? `🎯 <b>AI План:</b> <i>${acc.trajectory.recommendations[0]}</i>\n`
      : '';

    text +=
      `\n━━━━━━━━━━━━━━━━━━━━\n` +
      `👤 <b>@${acc.profileId}</b> | КПД: <b>${acc.kpd.score}%</b> ${kpdEmoji}\n` +
      `📊 <b>Траектория:</b> <b>${trajBadge}</b>\n` +
      `🏙 <b>VPN:</b> <i>${acc.assignedVpnServer.replace('Соединенные Штаты Америки - ', 'США: ')}</i>\n` +
      videoLines +
      `🔄 <b>Прогрев:</b> ${acc.warmupMinutesAccumulated}/${acc.warmupTargetMinutes} мин (${acc.warmupPercent}%)\n` +
      `📤 <b>Залив сегодня:</b> ${publishEmoji} | ${cooldownInfo}\n` +
      `📦 <b>Всего залито:</b> <b>${acc.totalPublishedLifetime}</b> роликов (посл: <i>${acc.lastPublishedAsset ?? 'нет'}</i>)\n` +
      `🎯 <b>След. ролик:</b> ${nextVideo}\n` +
      aiRecommendation +
      `💡 <i>${acc.statusLabel}</i>\n`;
  }

  text +=
    `\n━━━━━━━━━━━━━━━━━━━━\n` +
    `📊 <b>ИТОГ:</b> Готовы к заливу: <b>${recap.summary.readyToPublishCount}</b> | ` +
    `Опубликовано: <b>${recap.summary.publishedTodayCount}</b> | ` +
    `В режиме восстановления: <b>${recap.summary.degradedAccountsCount}</b>\n`;

  if (recap.diagnostics) {
    text +=
      `\n🧠 <b>AI ДИАГНОСТИКА СОФТА И СЕРВЕРА:</b>\n` +
      `• Здоровье системы: <b>${recap.diagnostics.healthScorePercent}%</b> 🟢\n` +
      `• Ошибок в логах: <b>${recap.diagnostics.errorsDetectedCount}</b> | Зависаний: <b>${recap.diagnostics.stallsDetectedCount}</b>\n` +
      `• <b>Фикс софта:</b> <i>${recap.diagnostics.softwareFixes[0] || 'Система стабильна'}</i>\n` +
      `• <b>Хранилище:</b> SQLite (<code>data/recap_analytics.sqlite</code>)`;
  }

  return text;
}
