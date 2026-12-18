import { computeAccountReachMetrics, type RawAccountStatsInput } from '../src/main/account-reach-analyzer.js';

console.log('================================================================');
console.log('   TESTING MULTI-ACCOUNT DIVERSE COHORT & QUEUE PRIORITIZATION');
console.log('================================================================');

// 6 representative accounts with diverse performance profiles
const testAccounts: RawAccountStatsInput[] = [
  {
    profileId: 'wexbloodsoftware1',
    totalPostsCount: 12,
    publishedViaStandCount: 10,
    totalViews: 14500,
    totalLikes: 1120,
    totalComments: 130,
    lastPublishedAt: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
  },
  {
    profileId: 'wexblood007',
    totalPostsCount: 8,
    publishedViaStandCount: 7,
    totalViews: 8200,
    totalLikes: 580,
    totalComments: 62,
    lastPublishedAt: new Date(Date.now() - 14 * 3600 * 1000).toISOString(),
  },
  {
    profileId: 'softdreamer68',
    totalPostsCount: 5,
    publishedViaStandCount: 4,
    totalViews: 4100,
    totalLikes: 290,
    totalComments: 35,
    lastPublishedAt: new Date(Date.now() - 28 * 3600 * 1000).toISOString(),
  },
  {
    profileId: 'rosyfairy8',
    totalPostsCount: 2, // Lagging video count
    publishedViaStandCount: 2,
    totalViews: 900,
    totalLikes: 60,
    totalComments: 8,
    lastPublishedAt: new Date(Date.now() - 52 * 3600 * 1000).toISOString(),
  },
  {
    profileId: 'celestelle40',
    totalPostsCount: 4,
    publishedViaStandCount: 4,
    totalViews: 650, // Severe reach deficit
    totalLikes: 35,
    totalComments: 4,
    lastPublishedAt: new Date(Date.now() - 20 * 3600 * 1000).toISOString(),
  },
  {
    profileId: 'wexblood676767',
    totalPostsCount: 0, // Brand new account, 0 videos
    publishedViaStandCount: 0,
    totalViews: 0,
    totalLikes: 0,
    totalComments: 0,
    lastPublishedAt: null,
  },
];

// Cohort calculations
const totalPostsSum = testAccounts.reduce((acc, r) => acc + r.totalPostsCount, 0);
const avgPosts = totalPostsSum / testAccounts.length;
const totalViewsSum = testAccounts.reduce((acc, r) => acc + r.totalViews, 0);
const avgViewsPerVideo = Math.round(totalViewsSum / Math.max(1, totalPostsSum));

const cohort = {
  avgPosts,
  avgViewsPerVideo,
  avgLikesPerVideo: 65,
  benchmarkTargetPosts: Math.round(avgPosts * 1.3),
};

console.log('Cohort Benchmarks:', {
  avgPosts: avgPosts.toFixed(1),
  avgViewsPerVideo,
  targetPostsBenchmark: cohort.benchmarkTargetPosts,
});

const analyzed = testAccounts.map(raw => computeAccountReachMetrics(raw.profileId, raw, cohort));

// Priority queue sort: underperforming (needsBoost=true) first, lowest score first
analyzed.sort((a, b) => {
  if (a.needsBoost && !b.needsBoost) return -1;
  if (!a.needsBoost && b.needsBoost) return 1;
  return a.performanceScorePercent - b.performanceScorePercent;
});

analyzed.forEach((m, idx) => {
  m.queuePriorityRank = idx + 1;
});

console.log('\n--- PRIORITIZED QUEUE ORDER & WARMUP MULTIPLIERS ---');
analyzed.forEach(m => {
  const boostBadge = m.needsBoost ? `[🚀 ДОГРЕВ ${m.recommendedWarmupMultiplier}x]` : '[🟢 НОРМА 1.0x]';
  console.log(
    `#${m.queuePriorityRank} @${m.profileId.padEnd(20)} | Балл: ${String(m.performanceScorePercent).padStart(3)}% | Роликов: ${String(m.totalPostsCount).padStart(2)} | ER: ${m.engagementRatePercent.toFixed(1).padStart(4)}% | ${boostBadge}\n    -> Причина: ${m.boostReason || 'Оптимальный аккаунт в рабочей нише'}`
  );
});

// Assertions to verify correctness
if (analyzed[0].profileId !== 'wexblood676767') {
  throw new Error(`Expected wexblood676767 (0 videos) to be #1 in queue, got ${analyzed[0].profileId}`);
}
if (analyzed[0].recommendedWarmupMultiplier !== 1.5) {
  throw new Error(`Expected 1.5x warmup for 0-video account, got ${analyzed[0].recommendedWarmupMultiplier}`);
}
if (analyzed[analyzed.length - 1].profileId !== 'wexbloodsoftware1') {
  throw new Error(`Expected wexbloodsoftware1 (top performer) to be last in catchup queue, got ${analyzed[analyzed.length - 1].profileId}`);
}
if (analyzed[analyzed.length - 1].needsBoost !== false) {
  throw new Error('Top performer must not have needsBoost=true');
}

console.log('\n================================================================');
console.log('✅ ALL ALGORITHM ASSERTIONS PASSED WITH 100% ACCURACY!');
console.log('================================================================\n');
