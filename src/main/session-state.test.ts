import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStateStore } from './session-state.js';
import { localWarmupSchedule } from './local-warmup-schedule.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    if (!directory.startsWith(os.tmpdir())) throw new Error('Refusing to remove a non-temporary path');
    await rm(directory, { recursive: true, force: true });
  }
});

describe('SessionStateStore', () => {
  it('restores a local plan and the same break deadline without adding active time', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-local-break-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'session-state.json');
    const store = new SessionStateStore(filePath);
    await store.initialize();
    const day = '2026-12-02';
    const plan = localWarmupSchedule('warmup-publish', day, null);
    const startedAt = '2026-12-02T10:00:00.000Z';
    const endsAt = '2026-12-02T10:12:00.000Z';
    await store.ensure('wexblood3', day, plan);
    await store.update('wexblood3', { warmupSecondsAccumulated: 633 });
    await store.recordVisit('wexblood3', {
      visitIndex: 1, startedAt, endedAt: startedAt, plannedMinutes: 12, actualMinutes: 10.55,
      warmupDeltaSeconds: 633, exitIp: null, vpnServer: null, endReason: 'visit-budget-reached',
    }, endsAt, { startedAt, endsAt });
    const restored = new SessionStateStore(filePath);
    await restored.initialize();
    expect(await restored.ensure('wexblood3', day, plan)).toMatchObject({
      warmupSecondsAccumulated: 633, localWarmupPlan: plan.localWarmupPlan, localWarmupBreak: { startedAt, endsAt },
    });
  });

  it('persists progress independently for each profile and restores it', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'session-state.json');
    const store = new SessionStateStore(filePath);
    await store.initialize();

    await store.ensure('qa-one', '2026-08-12', {
      warmupTargetSeconds: 6_600,
      plannedPublishMinute: null,
    });
    await store.update('qa-one', { warmupSecondsAccumulated: 2_450, sessionInterrupted: true });
    await store.ensure('qa-two', '2026-08-12', {
      warmupTargetSeconds: 3_600,
      plannedPublishMinute: 42,
    });

    const restored = new SessionStateStore(filePath);
    await restored.initialize();
    expect(restored.get('qa-one')).toMatchObject({
      profileId: 'qa-one', warmupSecondsAccumulated: 2_450, sessionInterrupted: true,
      dailyCounters: { likesCount: 0, searchesDoneCount: 0 },
      actionHistoryLog: [],
    });
    expect(restored.get('qa-two')).toMatchObject({
      profileId: 'qa-two', plannedPublishMinute: 42,
    });
    expect(restored.list().map(state => state.profileId)).toEqual(['qa-one', 'qa-two']);
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toHaveProperty('profiles.qa-one');
  });

  it('resets daily progress but preserves same-day progress', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('qa-one', '2026-08-11', { warmupTargetSeconds: 7_000, plannedPublishMinute: null });
    await store.update('qa-one', { warmupSecondsAccumulated: 900 });
    expect(await store.ensure('qa-one', '2026-08-11', { warmupTargetSeconds: 1_800, plannedPublishMinute: null })).toMatchObject({
      warmupSecondsAccumulated: 900,
      warmupTargetSeconds: 1_800,
    });
    expect(await store.ensure('qa-one', '2026-08-12', { warmupTargetSeconds: 3_500, plannedPublishMinute: 35 })).toMatchObject({
      warmupSecondsAccumulated: 0, warmupTargetSeconds: 3_500, plannedPublishMinute: 35,
    });
  });

  it('migrates an oversized same-day pure warmup plan to the new 30-minute target', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('qa-one', '2026-08-13', { warmupTargetSeconds: 8_040, plannedPublishMinute: null });
    await store.update('qa-one', { warmupSecondsAccumulated: 5_389 });

    expect(await store.ensure('qa-one', '2026-08-13', { warmupTargetSeconds: 1_800, plannedPublishMinute: null })).toMatchObject({
      warmupSecondsAccumulated: 1_800,
      warmupTargetSeconds: 1_800,
    });
  });

  it('starts a new daily plan when the operation mode changes', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('qa-one', '2026-08-12', { warmupTargetSeconds: 6_600, plannedPublishMinute: null });
    await store.update('qa-one', { warmupSecondsAccumulated: 600 });
    expect(await store.ensure('qa-one', '2026-08-12', { warmupTargetSeconds: 3_600, plannedPublishMinute: 42 })).toMatchObject({
      warmupSecondsAccumulated: 0, warmupTargetSeconds: 3_600, plannedPublishMinute: 42,
    });
  });

  it('migrates the legacy single-state JSON shape', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'session-state.json');
    await writeFile(filePath, JSON.stringify({
      profileId: 'legacy', date: '2026-08-12', warmupSecondsAccumulated: 10,
      warmupTargetSeconds: 100, publishDoneToday: false, plannedPublishMinute: null,
      lastActionTimestamp: '2026-08-12T00:00:00.000Z', sessionInterrupted: true,
    }));
    const store = new SessionStateStore(filePath);
    await store.initialize();
    expect(store.getActive()?.profileId).toBe('legacy');
    expect(store.getActive()?.dailyCounters).toEqual({
      likesCount: 0,
      repostsCount: 0,
      commentsOpenedCount: 0,
      searchesDoneCount: 0,
      videosPublishedCount: 0,
    });
  });

  it('atomically persists counters and bounded action history', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'session-state.json');
    const store = new SessionStateStore(filePath);
    await store.initialize();
    await store.ensure('qa-one', '2026-08-12', {
      warmupTargetSeconds: 7_200,
      plannedPublishMinute: 42,
    });

    await store.recordAction('qa-one', 'LIKE', 'reel-1');
    await store.recordAction('qa-one', 'COMMENTS_OPENED', 'reel-1');
    await store.recordAction('qa-one', 'SEARCH', 'CS2');
    const saved = JSON.parse(await readFile(filePath, 'utf8')) as {
      profiles: Record<string, { dailyCounters: Record<string, number>; actionHistoryLog: unknown[] }>;
    };

    expect(saved.profiles['qa-one']?.dailyCounters).toMatchObject({
      likesCount: 1,
      commentsOpenedCount: 1,
      searchesDoneCount: 1,
    });
    expect(saved.profiles['qa-one']?.actionHistoryLog).toHaveLength(3);
    await expect(readFile(`${filePath}.tmp`, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serializes concurrent counter writes without leaving a partial file', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'session-state.json');
    const store = new SessionStateStore(filePath);
    await store.initialize();
    await store.ensure('qa-one', '2026-08-12', {
      warmupTargetSeconds: 7_200,
      plannedPublishMinute: null,
    });
    await Promise.all([
      store.recordAction('qa-one', 'SEARCH', 'CS2'),
      store.recordAction('qa-one', 'SEARCH', 'counter strike'),
      store.recordAction('qa-one', 'COMMENTS_OPENED', 'reel-2'),
    ]);

    const restored = new SessionStateStore(filePath);
    await restored.initialize();
    expect(restored.get('qa-one')?.dailyCounters).toMatchObject({
      searchesDoneCount: 2,
      commentsOpenedCount: 1,
    });
    expect(restored.get('qa-one')?.actionHistoryLog).toHaveLength(3);
  });

  it('records a config-driven action against the configured dashboard counter', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('fixture', '2026-08-12', {
      warmupTargetSeconds: 1,
      plannedPublishMinute: null,
    });
    const state = await store.recordGenericAction('fixture', 'ACTION_TRIGGER_A', 'likesCount');
    expect(state.dailyCounters.likesCount).toBe(1);
    expect(state.actionHistoryLog.at(-1)).toMatchObject({
      action: 'GENERIC_ACTION',
      targetId: 'ACTION_TRIGGER_A',
    });
  });

  it('starts an explicit same-day run and archives the completed counters', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'session-state.json');
    const store = new SessionStateStore(filePath);
    await store.initialize();
    await store.ensure('qa-one', '2026-08-14', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('qa-one', { warmupSecondsAccumulated: 1_800 });
    await store.recordAction('qa-one', 'SEARCH', 'CS2');

    const next = await store.beginNewRun('qa-one', '2026-08-14', {
      warmupTargetSeconds: 1_800,
      plannedPublishMinute: null,
    });

    expect(next).toMatchObject({
      runSequence: 2,
      warmupSecondsAccumulated: 0,
      publishDoneToday: false,
      dailyCounters: { searchesDoneCount: 0 },
    });
    expect(next.previousRuns?.at(-1)).toMatchObject({
      runSequence: 1,
      warmupSecondsAccumulated: 1_800,
      dailyCounters: { searchesDoneCount: 1 },
    });
    const restored = new SessionStateStore(filePath);
    await restored.initialize();
    expect(restored.get('qa-one')?.previousRuns).toHaveLength(1);
  });

  it('recognizes only a fully completed profile set for the current mode and date', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('qa-one', '2026-08-14', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('qa-one', { warmupSecondsAccumulated: 1_800 });
    await store.ensure('qa-two', '2026-08-14', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('qa-two', { warmupSecondsAccumulated: 1_799 });

    expect(store.areProfilesComplete(['qa-one', 'qa-two'], '2026-08-14', 'pure-warmup')).toBe(false);
    await store.update('qa-two', { warmupSecondsAccumulated: 1_800 });
    expect(store.areProfilesComplete(['qa-one', 'qa-two'], '2026-08-14', 'pure-warmup')).toBe(true);
    expect(store.areProfilesComplete(['qa-one', 'qa-two'], '2026-08-14', 'warmup-publish')).toBe(false);
    expect(store.areProfilesComplete(['qa-one', 'qa-two'], '2026-08-13', 'pure-warmup')).toBe(false);
  });

  it('keeps warmup-publish incomplete at 100% warmup until publication is done, quarantined, on cooldown, or failure limit reached', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('qa-pub', '2026-08-14', { warmupTargetSeconds: 1_500, plannedPublishMinute: 15 });
    await store.update('qa-pub', { warmupSecondsAccumulated: 1_500, localPublishFailuresToday: 1 });
    expect(store.areProfilesComplete(['qa-pub'], '2026-08-14', 'warmup-publish')).toBe(false);

    await store.update('qa-pub', { localPublishFailuresToday: 2 });
    expect(store.areProfilesComplete(['qa-pub'], '2026-08-14', 'warmup-publish')).toBe(true);
  });

  it('getPrioritizedProfileIds orders accounts with least warmup and incomplete targets first', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();

    // Account A: 1800s done today (100%)
    await store.ensure('acc-a', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-a', { warmupSecondsAccumulated: 1_800 });

    // Account B: 600s done today (33%)
    await store.ensure('acc-b', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-b', { warmupSecondsAccumulated: 600 });

    // Account C: 0s done today (0%)
    await store.ensure('acc-c', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-c', { warmupSecondsAccumulated: 0 });

    // Account D: Never warmed up (missing from store)
    const list = ['acc-a', 'acc-b', 'acc-c', 'acc-d'];

    const sorted = store.getPrioritizedProfileIds(list, '2026-08-15', 'pure-warmup');
    // acc-d has 0 state (top priority), then acc-c (0s today), then acc-b (600s today), then acc-a (1800s done)
    expect(sorted[0]).toBe('acc-d');
    expect(sorted[1]).toBe('acc-c');
    expect(sorted[2]).toBe('acc-b');
    expect(sorted[3]).toBe('acc-a');
  });

  it('accurately tracks totalLifetimeWarmupSeconds across multiple runs', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();

    await store.ensure('acc-x', '2026-08-14', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-x', { warmupSecondsAccumulated: 1_200 });
    expect(store.get('acc-x')?.totalLifetimeWarmupSeconds).toBe(1_200);

    // Start run 2
    await store.beginNewRun('acc-x', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-x', { warmupSecondsAccumulated: 800 });
    // Total lifetime should be run 1 (1200) + run 2 (800) = 2000s
    expect(store.get('acc-x')?.totalLifetimeWarmupSeconds).toBe(2_000);
  });

  it('preserves lifetime and publication metadata immediately after a new QA run', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('acc-x', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-x', {
      warmupSecondsAccumulated: 1_800,
      publishDoneToday: true,
      lastPublishedAt: '2026-08-15T10:00:00.000Z',
    });

    const fresh = await store.beginNewRun('acc-x', '2026-08-15', {
      warmupTargetSeconds: 1_800,
      plannedPublishMinute: null,
    });

    expect(fresh.warmupSecondsAccumulated).toBe(0);
    expect(fresh.totalLifetimeWarmupSeconds).toBe(1_800);
    expect(fresh.lastPublishedAt).toBe('2026-08-15T10:00:00.000Z');
  });

  it('archives a prior day during automatic rollover without losing lifetime progress', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('acc-x', '2026-08-14', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('acc-x', { warmupSecondsAccumulated: 900 });

    const nextDay = await store.ensure('acc-x', '2026-08-15', {
      warmupTargetSeconds: 1_800,
      plannedPublishMinute: null,
    });

    expect(nextDay.warmupSecondsAccumulated).toBe(0);
    expect(nextDay.totalLifetimeWarmupSeconds).toBe(900);
    expect(nextDay.previousRuns?.at(-1)?.warmupSecondsAccumulated).toBe(900);
  });

  it('treats progress from another operation mode as fresh queue work', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('publish-mode', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: 12 });
    await store.update('publish-mode', { warmupSecondsAccumulated: 1_800 });
    await store.ensure('pure-mode', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });
    await store.update('pure-mode', { warmupSecondsAccumulated: 300 });

    expect(store.getPrioritizedProfileIds(
      ['pure-mode', 'publish-mode'],
      '2026-08-15',
      'pure-warmup',
    )[0]).toBe('publish-mode');
  });

  it('records and aggregates self-healing telemetry correctly', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'instagram-flow-state-'));
    temporaryDirectories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('acc-heal', '2026-08-15', { warmupTargetSeconds: 1_800, plannedPublishMinute: null });

    // Misclick 1: recovered in 800ms from overlay-sheet without restart
    await store.recordHealingTelemetry('acc-heal', {
      screen: 'overlay-sheet',
      durationMs: 800,
      restarted: false,
    });

    // Misclick 2: recovered in 1200ms from creator-profile without restart
    await store.recordHealingTelemetry('acc-heal', {
      screen: 'creator-profile',
      durationMs: 1200,
      restarted: false,
    });

    // Misclick 3: required restart from unknown in 4000ms
    await store.recordHealingTelemetry('acc-heal', {
      screen: 'unknown',
      durationMs: 4000,
      restarted: true,
    });

    const state = store.get('acc-heal');
    expect(state?.healingMetrics).toBeDefined();
    expect(state?.healingMetrics?.totalMisclicksDetected).toBe(3);
    expect(state?.healingMetrics?.healedWithoutRestart).toBe(2);
    expect(state?.healingMetrics?.forcedRestarts).toBe(1);
    expect(state?.healingMetrics?.avgHealingDurationMs).toBe(2000); // (800 + 1200 + 4000) / 3 = 2000
    expect(state?.healingMetrics?.screenEncounterCounts).toMatchObject({
      'overlay-sheet': 1,
      'creator-profile': 1,
      'unknown': 1,
    });
  });
});

