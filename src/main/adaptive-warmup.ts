import type { AccountKpdMetrics, AccountKpdTier, AccountReachMetrics, SessionState } from '../shared/types.js';

export interface AdaptiveWarmupPlan {
  tier: AccountKpdTier;
  kpdScore: number;
  recoveryMode: boolean;
  targetWarmupSeconds: number;
  dwellMultiplierP1: number;
  dwellMultiplierP2: number;
  searchTriggerAfterNonPriority1: number;
  requireStoriesWarmup: boolean;
  requireCreatorProfileInspect: boolean;
  boostSaveBookmarks: boolean;
  allowPublication: boolean;
  minimumRecoveryWarmupSeconds: number;
  guidanceMessage: string;
}

export interface AccountKpdOptions {
  operationMode?: string;
  isMidSession?: boolean;
}

const MAX_HISTORY_TIERS = 40;

/**
 * Calculates deterministic multi-factor КПД (Trust / Health Score: 0-100)
 */
export function calculateAccountKpd(
  state: SessionState | null | undefined,
  extraInspectedTiersOrOptions?: string[] | AccountKpdOptions,
  optionsArg?: AccountKpdOptions,
): AccountKpdMetrics {
  let extraInspectedTiers: string[] | undefined;
  let options: AccountKpdOptions | undefined;

  if (Array.isArray(extraInspectedTiersOrOptions)) {
    extraInspectedTiers = extraInspectedTiersOrOptions;
    options = optionsArg;
  } else if (extraInspectedTiersOrOptions && typeof extraInspectedTiersOrOptions === 'object') {
    options = extraInspectedTiersOrOptions;
  } else {
    options = optionsArg;
  }
  if (!state) {
    return {
      score: 50,
      tier: 'moderate',
      nicheAffinityScore: 50,
      publishDisciplineScore: 50,
      warmupDepthScore: 50,
      freshnessScore: 50,
      p1Ratio: 0,
      p1Count: 0,
      totalScannedCount: 0,
      recoveryModeActive: false,
      recommendation: 'Нет данных сессии. Начните первый прогрев для калибровки КПД.',
    };
  }

  // 1. Niche Affinity Score (35% weight)
  const combinedHistory = [
    ...(state.inspectedTiersHistory ?? []),
    ...(extraInspectedTiers ?? []),
  ].slice(-MAX_HISTORY_TIERS);

  const totalScannedCount = combinedHistory.length;
  const p1Count = combinedHistory.filter(t => t === 'english-cs2').length;
  const p2Count = combinedHistory.filter(t => t === 'english-general').length;
  const p3Count = combinedHistory.filter(t => t === 'non-target').length;

  let p1Ratio = 0;
  let nicheAffinityScore = 65; // neutral starting baseline

  if (totalScannedCount > 0) {
    p1Ratio = Number((p1Count / totalScannedCount).toFixed(3));
    if (p1Ratio >= 0.25) {
      nicheAffinityScore = Math.min(100, Math.round(85 + (p1Ratio - 0.25) * 40));
    } else if (p1Ratio >= 0.10) {
      nicheAffinityScore = Math.round(60 + (p1Ratio - 0.10) * 160);
    } else {
      // Degraded niche: mostly non-target
      const p3Ratio = p3Count / totalScannedCount;
      nicheAffinityScore = Math.max(15, Math.round(45 - p3Ratio * 30));
    }
  }

  // 2. Publish & Session Discipline (30% weight)
  const isPureWarmup = options?.operationMode === 'pure-warmup';
  const target = Math.max(1, state.warmupTargetSeconds || 1800);
  const warmupRatio = Math.min(1.0, state.warmupSecondsAccumulated / target);

  let publishDisciplineScore = 80;
  if (state.publishDoneToday) {
    publishDisciplineScore = 100;
  } else if (isPureWarmup) {
    // В режиме pure-warmup публикация не предусмотрена: оцениваем дисциплину прогрева
    if (warmupRatio >= 1) {
      publishDisciplineScore = 100;
    } else if (state.sessionInterrupted && !options?.isMidSession) {
      publishDisciplineScore = 65;
    } else {
      publishDisciplineScore = Math.round(80 + warmupRatio * 20);
    }
  } else if (state.sessionInterrupted && !options?.isMidSession) {
    publishDisciplineScore = 40;
  } else {
    publishDisciplineScore = 80;
  }

  // 3. Warmup Depth Score (20% weight)
  const ratio = Math.min(1.0, state.warmupSecondsAccumulated / target);
  let warmupDepthScore = Math.round(ratio * 80);

  // Bonus for interaction diversity
  const hasSearches = (state.dailyCounters?.searchesDoneCount ?? 0) > 0;
  const hasComments = (state.dailyCounters?.commentsOpenedCount ?? 0) > 0;
  const hasMultiFormat = (state.actionHistoryLog ?? []).some(
    a => a.action === 'SAVE' || a.action === 'CREATOR_INSPECT' || a.action === 'STORY_VIEW' || a.action === 'SHARE_LINK' || a.action === 'AUDIO_INSPECT',
  );

  if (hasSearches) warmupDepthScore += 6;
  if (hasComments) warmupDepthScore += 7;
  if (hasMultiFormat) warmupDepthScore += 7;
  warmupDepthScore = Math.min(100, warmupDepthScore);

  // 4. Freshness Score (15% weight)
  let freshnessScore = 60;
  if (state.lastActionTimestamp) {
    const elapsedMs = Math.max(0, Date.now() - Date.parse(state.lastActionTimestamp));
    const elapsedHours = elapsedMs / (3600 * 1000);
    if (elapsedHours > 10) {
      freshnessScore = 20; // Stale warmup (>10h)
    } else if (elapsedHours < 3) {
      freshnessScore = 100; // Fresh
    } else {
      freshnessScore = Math.round(95 - (elapsedHours - 3) * 10);
    }
  }

  // Aggregate weighted score
  const score = Math.max(
    5,
    Math.min(
      100,
      Math.round(
        nicheAffinityScore * 0.35 +
        publishDisciplineScore * 0.30 +
        warmupDepthScore * 0.20 +
        freshnessScore * 0.15,
      ),
    ),
  );

  let tier: AccountKpdTier = 'healthy';
  if (score < 55) {
    tier = 'degraded';
  } else if (score < 80) {
    tier = 'moderate';
  }

  const recoveryModeActive = tier === 'degraded' || (totalScannedCount >= 8 && p1Ratio < 0.08);

  let recommendation = '';
  if (tier === 'healthy') {
    recommendation = 'КПД оптимальный (🟢). Лента прогрета в целевой нише CS2, готов к стандартному прогреву и заливу.';
  } else if (tier === 'moderate') {
    recommendation = 'КПД средний (🟡). Рекомендован лёгкий догрев ниши: повышенное удержание 1.25x и поиск CS2 при просадке.';
  } else {
    recommendation = 'КПД просел (🔴). Активен режим восстановления: частый поиск ниши (каждые 3 ролика), удержание 1.5x, Stories и визиты к авторам.';
  }

  return {
    score,
    tier,
    nicheAffinityScore,
    publishDisciplineScore,
    warmupDepthScore,
    freshnessScore,
    p1Ratio,
    p1Count,
    totalScannedCount,
    recoveryModeActive,
    recommendation,
  };
}

/**
 * Builds individual adaptive warmup parameters tailored to the account's КПД
 */
export function getAdaptiveWarmupPlan(
  kpd: AccountKpdMetrics,
  baseTargetSeconds = 1800,
  reachMetrics?: AccountReachMetrics,
): AdaptiveWarmupPlan {
  const warmupMultiplier = reachMetrics?.needsBoost ? (reachMetrics.recommendedWarmupMultiplier || 1.35) : 1.0;

  if (kpd.recoveryModeActive || kpd.tier === 'degraded') {
    return {
      tier: 'degraded',
      kpdScore: kpd.score,
      recoveryMode: true,
      targetWarmupSeconds: Math.round(Math.max(baseTargetSeconds, 1500) * warmupMultiplier),
      dwellMultiplierP1: 1.5,
      dwellMultiplierP2: 1.2,
      searchTriggerAfterNonPriority1: 3, // Very tight search trigger: search Explore after only 3 non-P1 reels
      requireStoriesWarmup: true,
      requireCreatorProfileInspect: true,
      boostSaveBookmarks: true,
      allowPublication: false, // Initially locked until recovery proof
      minimumRecoveryWarmupSeconds: Math.min(Math.round(baseTargetSeconds * 0.4), 600), // Max 10 minutes or 40% of target
      guidanceMessage: reachMetrics?.needsBoost
        ? `⚠️ ВОССТАНОВЛЕНИЕ + УСИЛЕННЫЙ РАЗГОН (${Math.round(warmupMultiplier * 100)}%): дефицит охватов/видео, поиск CS2 через 3 ролика`
        : '⚠️ РЕЖИМ ВОССТАНОВЛЕНИЯ КПД: удержание 1.5x, поиск CS2 через 3 ролика, Stories и визиты к авторам',
    };
  }

  if (kpd.tier === 'moderate') {
    return {
      tier: 'moderate',
      kpdScore: kpd.score,
      recoveryMode: false,
      targetWarmupSeconds: Math.round(baseTargetSeconds * warmupMultiplier),
      dwellMultiplierP1: reachMetrics?.needsBoost ? 1.35 : 1.25,
      dwellMultiplierP2: 1.1,
      searchTriggerAfterNonPriority1: reachMetrics?.needsBoost ? 4 : 6,
      requireStoriesWarmup: true,
      requireCreatorProfileInspect: reachMetrics?.needsBoost ? true : false,
      boostSaveBookmarks: true,
      allowPublication: true,
      minimumRecoveryWarmupSeconds: 0,
      guidanceMessage: reachMetrics?.needsBoost
        ? `🚀 УСИЛЕННЫЙ ПРОГРЕВ ОТСТАЮЩЕГО (${Math.round(warmupMultiplier * 100)}% от нормы): разгон охватов и ниши перед заливом`
        : '🟡 Адаптивный догрев: удержание 1.25x, учащенный поиск CS2 (порог 6) и закладки',
    };
  }

  return {
    tier: 'healthy',
    kpdScore: kpd.score,
    recoveryMode: false,
    targetWarmupSeconds: Math.round(baseTargetSeconds * warmupMultiplier),
    dwellMultiplierP1: reachMetrics?.needsBoost ? 1.25 : 1.0,
    dwellMultiplierP2: 1.0,
    searchTriggerAfterNonPriority1: reachMetrics?.needsBoost ? 6 : 10,
    requireStoriesWarmup: reachMetrics?.needsBoost ? true : false,
    requireCreatorProfileInspect: reachMetrics?.needsBoost ? true : false,
    boostSaveBookmarks: reachMetrics?.needsBoost ? true : false,
    allowPublication: true,
    minimumRecoveryWarmupSeconds: 0,
    guidanceMessage: reachMetrics?.needsBoost
      ? `📈 УСКОРЕННЫЙ НАГОН ОХВАТОВ (${Math.round(warmupMultiplier * 100)}% времени): приоритетный догрев для нагона пачки`
      : '🟢 Стандартный режим: аккаунт в оптимальной нише, публикация по расписанию',
  };
}

/**
 * Checks whether an account in recovery mode is ready to publish
 */
export function checkPublicationReadiness(
  plan: AdaptiveWarmupPlan,
  warmupSecondsAccumulated: number,
  consecutiveP1Streak = 0,
): { allowed: boolean; reason: string } {
  if (!plan.recoveryMode) {
    return { allowed: true, reason: 'Аккаунт в штатном режиме (КПД стабилен).' };
  }

  if (consecutiveP1Streak >= 2) {
    return {
      allowed: true,
      reason: `Нишевые сигналы восстановлены (${consecutiveP1Streak} целевых CS2 роликов подряд). Публикация разрешена.`,
    };
  }

  if (plan.targetWarmupSeconds > 0 && warmupSecondsAccumulated >= plan.targetWarmupSeconds) {
    return {
      allowed: true,
      reason: `Прогрев аккаунта полностью завершён (${Math.round(warmupSecondsAccumulated / 60)} мин, 100%). Публикация разрешена.`,
    };
  }

  if (warmupSecondsAccumulated >= plan.minimumRecoveryWarmupSeconds) {
    return {
      allowed: true,
      reason: `Набран минимальный восстановительный прогрев (${Math.round(warmupSecondsAccumulated / 60)} мин). Публикация разрешена.`,
    };
  }

  const remainingSec = plan.minimumRecoveryWarmupSeconds - warmupSecondsAccumulated;
  return {
    allowed: false,
    reason: `Защита КПД: лента ещё не восстановилась (нужно ещё ${Math.ceil(remainingSec / 60)} мин прогрева или 2 CS2 ролика подряд). Публикация отложена во избежание теневого спада.`,
  };
}
