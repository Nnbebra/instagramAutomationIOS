import { describe, expect, it } from 'vitest';
import { sampleVisitLength, sampleInterVisitGapMinutes } from './visit-length.js';
import { evaluateCircadianWindow } from './circadian.js';
import { VisitScheduler } from './visit-scheduler.js';
import { createInitialDirectorState } from '../warmup/warmup-director.js';
import { decideReelEngagement, registerAction } from '../warmup/engagement-model.js';
import { deriveAccountPersona, deriveDailyMood } from '../warmup/persona.js';
import { extractIpv4FromText, verifyExitIpIntegrity } from '../gateway/verification.js';
import { DEFAULT_FARM_VPN_MAP, emptyDailyCounters } from '../session-state.js';
import type { SessionState } from '../../shared/types.js';

function createDeterministicRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    const u = (state >>> 0) / 0x100000000;
    return Math.max(1e-9, Math.min(1 - 1e-9, u));
  };
}

describe('Multi-Visit Scheduler & Shifted Truncated Lognormal Sampler (Part A)', () => {
  it('satisfies A7 statistical invariants across 100,000 samples (11-30m, median ~17m, rare 25-30m tail, zero 30m pile-up)', () => {
    const rng = createDeterministicRng(1337);
    const N = 100_000;
    const samples: number[] = [];
    let above25Count = 0;
    let exactBoundary30Count = 0;

    for (let i = 0; i < N; i++) {
      const res = sampleVisitLength({
        config: {
          visitMinMinutes: 11,
          visitMaxMinutes: 30,
          medianExtraMinutes: 6.0,
          sigma: 0.55,
        },
        rng,
      });
      const val = res.plannedMinutes;
      samples.push(val);
      if (val < 11.0 || val > 30.0) {
        throw new Error(`Sample out of [11, 30] bounds: ${val}`);
      }
      if (val > 25.0) above25Count++;
      if (val === 30.0) exactBoundary30Count++;
    }

    samples.sort((a, b) => a - b);
    const min = samples[0]!;
    const max = samples[samples.length - 1]!;
    const median = samples[Math.floor(N / 2)]!;
    const tailFraction = above25Count / N;

    expect(min).toBeGreaterThanOrEqual(11.0);
    expect(max).toBeLessThanOrEqual(30.0);
    // Median sits around ~17 minutes
    expect(median).toBeGreaterThanOrEqual(16.0);
    expect(median).toBeLessThanOrEqual(18.5);
    // Rare long visits > 25m (~4% to 9.5%)
    expect(tailFraction).toBeGreaterThanOrEqual(0.035);
    expect(tailFraction).toBeLessThanOrEqual(0.095);
    // Rejection sampling prevents artificial clamping pile-up at 30.0
    expect(exactBoundary30Count / N).toBeLessThan(0.002);
  });

  it('enforces anti-echo against global 3-minute band repetition', () => {
    const rng = createDeterministicRng(2026);
    for (let i = 0; i < 40; i++) {
      const res = sampleVisitLength({
        config: { visitMinMinutes: 11, visitMaxMinutes: 30 },
        lastAccountVisitMin: 16.5,
        recentGlobalBands: [5, 5], // two consecutive in band 5 (15-17.9m)
        rng,
      });
      expect(res.band3Min).not.toBe(5);
    }
  });

  it('evaluates US Eastern Time circadian windows with per-account jitter', () => {
    // 14:00 ET (18:00 UTC in EDT) -> strictly awake
    const afternoonMs = Date.parse('2026-07-15T18:00:00Z');
    const statusAfternoon = evaluateCircadianWindow('celestelle40', DEFAULT_FARM_VPN_MAP.celestelle40, afternoonMs);
    expect(statusAfternoon.isAwake).toBe(true);

    // 03:30 ET (07:30 UTC in EDT) -> strictly asleep
    const deepNightMs = Date.parse('2026-07-15T07:30:00Z');
    const statusNight = evaluateCircadianWindow('celestelle40', DEFAULT_FARM_VPN_MAP.celestelle40, deepNightMs);
    expect(statusNight.isAwake).toBe(false);
  });

  it('simulates a full day for 9 accounts with multi-visit scheduling, no back-to-back repeats, and A4 publish guard', () => {
    const rng = createDeterministicRng(777);
    const dateKey = '2026-10-17';
    const scheduler = new VisitScheduler({
      config: {
        enabled: true,
        visitMinMinutes: 11,
        visitMaxMinutes: 30,
        minGapMinutes: 20,
        medianGapMinutes: 70,
      },
      operationMode: 'warmup-publish',
      dateKey,
      rng,
    });

    const accounts = [
      'celestelle40',
      'leah742621',
      'rosyfairy8',
      'softdreamer68',
      'wexbloodsoftware1',
      'herangel626',
      'wexblood007',
      'ezekiel56335',
      'dollface6381',
    ];

    const states: Record<string, SessionState> = {};
    for (const acc of accounts) {
      states[acc] = {
        profileId: acc,
        date: dateKey,
        warmupSecondsAccumulated: 0,
        warmupTargetSeconds: 2100, // 35m daily total -> requires 2-3 visits
        publishDoneToday: false,
        plannedPublishMinute: 18,
        lastPublishedAt: null,
        lastActionTimestamp: '2026-10-17T12:00:00Z',
        sessionInterrupted: false,
        dailyCounters: emptyDailyCounters(),
        actionHistoryLog: [],
        assignedVpnServer: DEFAULT_FARM_VPN_MAP[acc],
        visits: [],
        lastVisitFinishedAt: null,
        lastVisitLengthMin: null,
        nextEligibleAt: null,
      };
    }

    let simTimeMs = Date.parse('2026-10-17T14:00:00Z'); // 10:00 ET
    let lastVisited: string | null = null;
    const visitOrder: string[] = [];

    for (let step = 0; step < 36; step++) {
      const plan = scheduler.selectNextVisit(
        accounts,
        id => states[id],
        simTimeMs,
      );

      if (!plan) {
        break;
      }

      if (plan.waitBeforeStartMs > 0) {
        simTimeMs += plan.waitBeforeStartMs;
      }

      // Whenever > 1 incomplete account remains, anti-back-to-back must hold
      const incompleteCount = accounts.filter(a => !scheduler.isAccountCompleteForDay(states[a], simTimeMs)).length;
      if (lastVisited !== null && incompleteCount > 1) {
        expect(plan.profileId).not.toBe(lastVisited);
      }

      const st = states[plan.profileId]!;
      const startedAt = new Date(simTimeMs).toISOString();
      simTimeMs += plan.plannedSeconds * 1000;
      const endedAt = new Date(simTimeMs).toISOString();

      st.warmupSecondsAccumulated = Math.min(
        st.warmupTargetSeconds,
        st.warmupSecondsAccumulated + plan.plannedSeconds,
      );
      if (plan.allowPublishInThisVisit && st.warmupSecondsAccumulated >= (st.plannedPublishMinute ?? 18) * 60) {
        st.publishDoneToday = true;
      }

      const { nextEligibleAt } = scheduler.commitVisitCompleted(plan.profileId, plan.plannedMinutes, simTimeMs);
      st.visits = [
        ...(st.visits ?? []),
        {
          visitIndex: plan.visitNumberForAccount,
          startedAt,
          endedAt,
          plannedMinutes: plan.plannedMinutes,
          actualMinutes: plan.plannedMinutes,
          warmupDeltaSeconds: plan.plannedSeconds,
          exitIp: '154.16.99.1',
          vpnServer: st.assignedVpnServer,
          endReason: st.publishDoneToday ? 'publish-completed' : 'visit-budget-reached',
        },
      ];
      st.lastVisitFinishedAt = endedAt;
      st.lastVisitLengthMin = plan.plannedMinutes;
      st.nextEligibleAt = nextEligibleAt;

      visitOrder.push(plan.profileId);
      lastVisited = plan.profileId;
    }

    expect(visitOrder.length).toBeGreaterThanOrEqual(18);
    for (const acc of accounts) {
      const visits = states[acc]!.visits?.length ?? 0;
      expect(visits).toBeGreaterThanOrEqual(2);
      expect(states[acc]!.warmupSecondsAccumulated).toBe(2100);
      expect(states[acc]!.publishDoneToday).toBe(true);
    }

    const gap = sampleInterVisitGapMinutes({ minGapMinutes: 20, medianGapMinutes: 70 }, rng);
    expect(gap).toBeGreaterThanOrEqual(20);
  });
});

describe('Warmup Hardening (W1, W4, B0.3) & Gateway Verification (B0.6, B0.1)', () => {
  it('assigns 9 distinct US cities across all 9 real farm accounts without collisions (B0.1)', () => {
    const realFarmAccounts = [
      'celestelle40',
      'leah742621',
      'rosyfairy8',
      'softdreamer68',
      'wexbloodsoftware1',
      'herangel626',
      'wexblood007',
      'ezekiel56335',
      'dollface6381',
    ];
    const cities = realFarmAccounts.map(acc => DEFAULT_FARM_VPN_MAP[acc]);
    const uniqueCities = new Set(cities);
    expect(uniqueCities.size).toBe(realFarmAccounts.length);
  });

  it('suppresses likes during B0.3 post-swap quiet period and updates fatigue via registerAction (W1)', () => {
    const state = createInitialDirectorState('celestelle40', 1200, {
      postSwapQuietSec: 90,
    });
    expect(state.postSwapQuietUntilMs).toBeGreaterThan(Date.now());

    // During postSwapQuietUntilMs, decideReelEngagement must suppress likes/follows/reposts even for Priority 1
    const decisionsDuringQuiet = decideReelEngagement({
      tier: 'english-cs2',
      persona: deriveAccountPersona('celestelle40'),
      mood: deriveDailyMood('celestelle40', '2026-10-17'),
      directorState: state,
      random: () => 0.01,
    });
    expect(decisionsDuringQuiet.shouldLike).toBe(false);
    expect(decisionsDuringQuiet.shouldFollow).toBe(false);
    expect(decisionsDuringQuiet.shouldRepost).toBe(false);

    // Registering actions increments actionFatigueCounter and emits [Action] log
    const logs: string[] = [];
    const prevFatigue = state.actionFatigueCounter;
    registerAction(state, 'like', {
      episode: 'reels-feed',
      target: 'test-reel',
      log: (_lvl, msg) => logs.push(msg),
    });
    registerAction(state, 'comment', {
      episode: 'reels-feed',
      target: 'test-reel',
      log: (_lvl, msg) => logs.push(msg),
    });
    expect(state.actionFatigueCounter).toBeGreaterThan(prevFatigue);
    expect(state.actionFatigueCounter).toBe(3); // 1 (like) + 2 (comment)
    expect(logs.some(l => l.includes('[Action] ep=reels-feed act=like'))).toBe(true);
  });

  it('extracts IPv4 accurately and blocks home ISP baseline IP leaks (B0.6)', async () => {
    expect(extractIpv4FromText('IP VPN: 154.47.22.19')).toBe('154.47.22.19');
    expect(extractIpv4FromText('Нет подключения')).toBeNull();

    // Test home ISP IP leak detection (in test mode homeIp is 80.58.61.250)
    const leakResult = await verifyExitIpIntegrity({
      rawExitIpOrLabel: 'IP VPN: 80.58.61.250',
      expectedCountryCode: 'US',
      skipRemoteGeoInTest: true,
    });
    expect(leakResult.passed).toBe(false);
    expect(leakResult.differsFromHomeIp).toBe(false);
    expect(leakResult.failureReasons.some(r => r.includes('direct leak detected'))).toBe(true);

    // Clean US VPN IP passes
    const cleanResult = await verifyExitIpIntegrity({
      rawExitIpOrLabel: 'IP VPN: 154.47.22.19',
      expectedCountryCode: 'US',
      previousExitIp: '89.238.186.114',
      requireDifferentFromPrevious: true,
      skipRemoteGeoInTest: true,
    });
    expect(cleanResult.passed).toBe(true);
    expect(cleanResult.differsFromHomeIp).toBe(true);
    expect(cleanResult.differsFromPreviousIp).toBe(true);
  });

  it('handles visit failures gracefully: enforces anti-back-to-back and excludes checkpoint accounts', () => {
    const scheduler = new VisitScheduler({
      operationMode: 'pure-warmup',
      dateKey: '2026-10-29',
      rng: () => 0.001,
    });

    const accounts = ['pitifullizard86700', 'gloomycod13166'];
    const states: Record<string, SessionState> = {
      pitifullizard86700: {
        profileId: 'pitifullizard86700',
        date: '2026-10-29',
        warmupSecondsAccumulated: 0,
        warmupTargetSeconds: 1800,
        publishDoneToday: false,
        plannedPublishMinute: 15,
        lastActionTimestamp: '2026-10-29T12:00:00Z',
        dailyCounters: emptyDailyCounters(),
        actionHistoryLog: [],
        sessionInterrupted: false,
        visits: [],
      },
      gloomycod13166: {
        profileId: 'gloomycod13166',
        date: '2026-10-29',
        warmupSecondsAccumulated: 0,
        warmupTargetSeconds: 1800,
        publishDoneToday: false,
        plannedPublishMinute: 15,
        lastActionTimestamp: '2026-10-29T12:00:00Z',
        dailyCounters: emptyDailyCounters(),
        actionHistoryLog: [],
        sessionInterrupted: false,
        visits: [],
      },
    };

    // First pick with gloomycod13166 preferred even when rng() rolls 0.999 -> deterministic physical continuity
    const highRollScheduler = new VisitScheduler({
      operationMode: 'pure-warmup',
      dateKey: '2026-10-29',
      rng: () => 0.999,
    });
    const highRollPlan = highRollScheduler.selectNextVisit(accounts, id => states[id], Date.now(), 'pitifullizard86700');
    expect(highRollPlan?.profileId).toBe('pitifullizard86700');
    expect(highRollPlan?.selectionProbability).toBe(1);

    // First pick with pitifullizard86700 preferred
    const plan1 = scheduler.selectNextVisit(accounts, id => states[id], Date.now(), 'pitifullizard86700');
    expect(plan1?.profileId).toBe('pitifullizard86700');

    // Account encounters Checkpoint barrier
    scheduler.recordVisitFailed('pitifullizard86700', 'AccountCheckpointError: Checkpoint challenge on @pitifullizard86700');
    expect(scheduler.isProfileExcluded('pitifullizard86700')).toBe(true);
    expect(scheduler.getGlobalVisitCount()).toBe(1);
    expect(scheduler.getLastVisitedProfileId()).toBe('pitifullizard86700');

    // Next visit must choose gloomycod13166, NOT loop back to pitifullizard86700
    const plan2 = scheduler.selectNextVisit(accounts, id => states[id], Date.now(), 'pitifullizard86700');
    expect(plan2).not.toBeNull();
    expect(plan2?.profileId).toBe('gloomycod13166');
  });

  it('allows one remaining retry at 100% warmup when localPublishFailuresToday is 1, and stops at 2', () => {
    const scheduler = new VisitScheduler({ operationMode: 'warmup-publish', dateKey: '2026-12-02' });
    const base: SessionState = {
      profileId: 'wexblood3',
      date: '2026-12-02',
      warmupSecondsAccumulated: 1500,
      warmupTargetSeconds: 1500,
      publishDoneToday: false,
      plannedPublishMinute: 15,
      lastActionTimestamp: '2026-12-02T12:00:00Z',
      dailyCounters: emptyDailyCounters(),
      actionHistoryLog: [],
      sessionInterrupted: false,
      visits: [{ visitIndex: 1, startedAt: '2026-12-02T11:30:00Z', endedAt: '2026-12-02T11:55:00Z', plannedMinutes: 25, actualMinutes: 25, warmupDeltaSeconds: 1500, exitIp: null, vpnServer: null, endReason: 'daily-target-completed' }],
      localPublishFailuresToday: 1,
    };
    expect(scheduler.isAccountCompleteForDay(base, Date.parse('2026-12-02T12:25:00Z'))).toBe(false);
    expect(scheduler.isAccountCompleteForDay({ ...base, localPublishFailuresToday: 2 }, Date.parse('2026-12-02T12:25:00Z'))).toBe(true);
    expect(scheduler.isAccountCompleteForDay({ ...base, publishDoneToday: true }, Date.parse('2026-12-02T12:25:00Z'))).toBe(true);
  });
});
