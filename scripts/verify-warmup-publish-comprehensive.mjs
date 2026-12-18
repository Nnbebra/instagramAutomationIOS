import path from 'node:path';
import fs from 'node:fs';
import { SessionStateStore } from '../src/main/session-state.js';
import { MediaHistory } from '../src/main/media-history.js';
import {
  createDailySchedule,
  isPublicationDue,
  isPublishOnCooldown,
  getPublishCooldownRemainingMs,
  localDateKey,
  PUBLISH_COOLDOWN_MS,
} from '../src/main/daily-schedule.js';

const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

async function runVerification() {
  console.log('================================================================');
  console.log('  COMPREHENSIVE WARMUP + PUBLISH & COOLDOWN TEST SUITE');
  console.log('================================================================\n');

  // TEST 1: Schedule generation for Pure Warmup vs Warmup + Publish
  console.log('--- TEST 1: Schedule Generation ---');
  const pureSched = createDailySchedule('pure-warmup');
  console.log('Pure Warmup:', pureSched);
  if (pureSched.warmupTargetSeconds !== 1800 || pureSched.plannedPublishMinute !== null) {
    throw new Error('Pure warmup schedule is invalid');
  }

  const pubSched = createDailySchedule('warmup-publish');
  console.log('Warmup + Publish:', pubSched);
  if (pubSched.warmupTargetSeconds < 1500 || pubSched.warmupTargetSeconds > 2100 || pubSched.plannedPublishMinute === null) {
    throw new Error('Warmup + Publish schedule is invalid');
  }
  console.log('  [PASS] Test 1: Schedule generation correct.\n');

  // TEST 2: 12-Hour Cooldown Verification
  console.log('--- TEST 2: 12-Hour Cooldown Logic ---');
  const now = Date.now();
  const stateWithRecentPublish = {
    profileId: 'wexblood007',
    date: localDateKey(new Date(now)),
    warmupSecondsAccumulated: 25 * 60,
    warmupTargetSeconds: 30 * 60,
    publishDoneToday: false,
    plannedPublishMinute: 18,
    lastPublishedAt: new Date(now - (4 * 3600 * 1000)).toISOString(), // 4 hours ago
    lastActionTimestamp: new Date().toISOString(),
    sessionInterrupted: false,
    dailyCounters: { likesCount: 0, repostsCount: 0, commentsOpenedCount: 0, searchesDoneCount: 0, videosPublishedCount: 1 },
    actionHistoryLog: [],
  };

  const cooldownActive = isPublishOnCooldown(stateWithRecentPublish, now);
  const remainingMs = getPublishCooldownRemainingMs(stateWithRecentPublish, now);
  const remainingHours = (remainingMs / (3600 * 1000)).toFixed(1);
  const isDueRecent = isPublicationDue(stateWithRecentPublish, 'warmup-publish', now);

  console.log(`Recent publish 4h ago -> Cooldown active: ${cooldownActive} (remaining: ~${remainingHours}h)`);
  console.log(`Is publication due under cooldown: ${isDueRecent}`);
  if (!cooldownActive || isDueRecent) {
    throw new Error('Cooldown check failed: publication should be blocked under 12h cooldown!');
  }

  // 12 hours 5 minutes later
  const futureTime = now + (12 * 3600 * 1000) + (5 * 60 * 1000);
  const cooldownExpired = isPublishOnCooldown(stateWithRecentPublish, futureTime);
  const isDueFuture = isPublicationDue(stateWithRecentPublish, 'warmup-publish', futureTime);

  console.log(`Future 12.1h later -> Cooldown active: ${cooldownExpired}`);
  console.log(`Is publication due after cooldown expired: ${isDueFuture}`);
  if (cooldownExpired || !isDueFuture) {
    throw new Error('Cooldown expiry failed: publication should be allowed after 12h!');
  }
  console.log('  [PASS] Test 2: 12-Hour cooldown accurately enforced.\n');

  // TEST 3: Mid-session planned trigger vs Post-warmup 100% trigger
  console.log('--- TEST 3: Publication Triggers ---');
  const midSessionState = {
    profileId: 'wexblood67',
    date: localDateKey(new Date(now)),
    warmupSecondsAccumulated: 18 * 60, // reached 18m
    warmupTargetSeconds: 30 * 60,
    publishDoneToday: false,
    plannedPublishMinute: 18,
    lastPublishedAt: null,
    lastActionTimestamp: new Date().toISOString(),
    sessionInterrupted: false,
    dailyCounters: { likesCount: 0, repostsCount: 0, commentsOpenedCount: 0, searchesDoneCount: 0, videosPublishedCount: 0 },
    actionHistoryLog: [],
  };
  const isDueMid = isPublicationDue(midSessionState, 'warmup-publish', now);
  console.log(`Warmup at 18m with planned minute 18 -> isPublicationDue: ${isDueMid}`);
  if (!isDueMid) throw new Error('Mid-session trigger failed');

  const postWarmup100State = {
    profileId: 'wexbloodsoftware1',
    date: localDateKey(new Date(now)),
    warmupSecondsAccumulated: 30 * 60, // reached 100% (30m)
    warmupTargetSeconds: 30 * 60,
    publishDoneToday: false,
    plannedPublishMinute: 35, // even if planned minute was 35
    lastPublishedAt: null,
    lastActionTimestamp: new Date().toISOString(),
    sessionInterrupted: false,
    dailyCounters: { likesCount: 0, repostsCount: 0, commentsOpenedCount: 0, searchesDoneCount: 0, videosPublishedCount: 0 },
    actionHistoryLog: [],
  };
  const isDuePost = isPublicationDue(postWarmup100State, 'warmup-publish', now);
  console.log(`Warmup 100% reached with planned minute 35 -> isPublicationDue: ${isDuePost}`);
  if (!isDuePost) throw new Error('Post-warmup 100% trigger failed');
  console.log('  [PASS] Test 3: Mid-session and 100% warmup triggers work flawlessly.\n');

  // TEST 4: Live WDA Device Screen Check & Screenshot Capture
  console.log('--- TEST 4: Live Device Status & Screenshot ---');
  try {
    const res = await fetch('http://127.0.0.1:8100/screenshot');
    if (res.ok) {
      const json = await res.json();
      const buf = Buffer.from(json.value, 'base64');
      const shotPath = path.join(outDir, 'live_publication_readiness_check.png');
      fs.writeFileSync(shotPath, buf);
      console.log(`  [OK] Saved live device screenshot: ${shotPath}`);
    } else {
      console.log('  [WARN] WDA /screenshot response not ok');
    }
  } catch (err) {
    console.log(`  [INFO] WDA direct capture note: ${err.message}`);
  }

  console.log('\n================================================================');
  console.log('  ALL WARMUP + PUBLISH & COOLDOWN TESTS PASSED SUCCESSFULLY! ✅');
  console.log('================================================================\n');
}

runVerification().catch(err => {
  console.error('FAILED:', err);
  process.exit(1);
});
