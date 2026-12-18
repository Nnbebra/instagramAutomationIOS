import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DailyCounters, SessionState, TrackedAction } from '../shared/types.js';
import { calculateAccountKpd } from './adaptive-warmup.js';
import { isPublishOnCooldownForMode } from './daily-schedule.js';
import { isAccountQuarantined } from './anti-shadowban-shield.js';
import {
  bootstrapAccountMemory,
  compactAppliedEventIds,
  compactSessionStateMemory,
  MAX_ACTION_HISTORY_ENTRIES,
  MAX_INSPECTED_TIERS_ENTRIES,
  MAX_PREVIOUS_RUNS_ENTRIES,
  MAX_VISITS_ENTRIES,
  recordAccountSessionInMemory,
  type AccountSessionCommitInput,
} from './account-memory.js';

interface SessionStateDocument {
  version: 1;
  activeProfileId: string | null;
  profiles: Record<string, SessionState>;
  appliedPublicationEventIds: string[];
}

const emptyDocument = (): SessionStateDocument => ({
  version: 1,
  activeProfileId: null,
  profiles: {},
  appliedPublicationEventIds: [],
});

export const DEFAULT_FARM_VPN_MAP: Record<string, string> = {
  wexbloodsoftware1: 'Соединенные Штаты Америки - Washington',
  wexblood007: 'Соединенные Штаты Америки - New York',
  herangel626: 'Соединенные Штаты Америки - Miami',
  celestelle40: 'Соединенные Штаты Америки - Atlanta',
  leah742621: 'Соединенные Штаты Америки - Chicago',
  rosyfairy8: 'Соединенные Штаты Америки - Dallas',
  softdreamer68: 'Соединенные Штаты Америки - Seattle',
  ezekiel56335: 'Соединенные Штаты Америки - Las Vegas',
  dollface6381: 'Соединенные Штаты Америки - Phoenix',
  // Legacy & iPad profiles
  wexblood67: 'Соединенные Штаты Америки - Miami',
  wexblood6767: 'Соединенные Штаты Америки - Chicago',
  wexblood676767: 'Соединенные Штаты Америки - Atlanta',
  solidmandrill35582: 'Соединенные Штаты Америки - New York',
  gloomycod13166: 'Соединенные Штаты Америки - San Francisco',
  pitifullizard86700: 'Соединенные Штаты Америки - Los Angeles',
};

function cleanKey(profileId: string): string {
  if (!profileId) return '';
  return profileId.replace(/^@+/u, '').trim().toLowerCase();
}

export class SessionStateStore {
  private document = emptyDocument();
  private readonly temporaryPath: string;
  private flushQueue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {
    this.temporaryPath = `${filePath}.tmp`;
  }

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as
        | Partial<SessionStateDocument>
        | Partial<SessionState>;
      if ('profiles' in parsed && parsed.profiles && typeof parsed.profiles === 'object') {
        this.document = {
          version: 1,
          activeProfileId: typeof parsed.activeProfileId === 'string' ? cleanKey(parsed.activeProfileId) : null,
          appliedPublicationEventIds: compactAppliedEventIds(
            Array.isArray(parsed.appliedPublicationEventIds)
              ? parsed.appliedPublicationEventIds.filter((id): id is string => typeof id === 'string')
              : [],
          ),
          profiles: Object.fromEntries(Object.entries(parsed.profiles).map(([id, state]) => [
            cleanKey(id),
            normalizeState(state as Partial<SessionState>),
          ])),
        };
      } else if ('profileId' in parsed && typeof parsed.profileId === 'string') {
        const state = normalizeState(parsed as Partial<SessionState>);
        const key = cleanKey(state.profileId);
        this.document = {
          version: 1,
          activeProfileId: key,
          appliedPublicationEventIds: [],
          profiles: { [key]: state },
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    // Merge any existing accounts from session-state-current.json or legacy backup files
    try {
      const dataDir = path.dirname(this.filePath);
      const candidates = ['session-state-current.json', 'session-state.backup.json'];
      for (const candidate of candidates) {
        const candidatePath = path.join(dataDir, candidate);
        if (candidatePath === this.filePath) continue;
        try {
          const raw = await readFile(candidatePath, 'utf8');
          const parsed = JSON.parse(raw) as Partial<SessionStateDocument>;
          if (parsed && typeof parsed === 'object' && parsed.profiles && typeof parsed.profiles === 'object') {
            for (const [id, state] of Object.entries(parsed.profiles)) {
              const key = cleanKey(id);
              if (key && !this.document.profiles[key]) {
                this.document.profiles[key] = normalizeState(state as Partial<SessionState>);
              }
            }
          }
        } catch {}
      }
    } catch {}

    // Automatically compact stale raw logs and bound rolling arrays on startup
    const today = new Date().toISOString().slice(0, 10);
    this.document.appliedPublicationEventIds = compactAppliedEventIds(this.document.appliedPublicationEventIds);
    for (const [id, profileState] of Object.entries(this.document.profiles)) {
      this.document.profiles[id] = compactSessionStateMemory(profileState, today);
    }
  }

  setActiveProfileId(profileId: string): void {
    const key = cleanKey(profileId);
    if (key && !key.startsWith('generic-fixture-') && !key.startsWith('isolated-dispatch-')) {
      this.document.activeProfileId = key;
      if (!this.document.profiles[key]) {
        this.document.profiles[key] = {
          profileId: key,
          date: new Date().toISOString().slice(0, 10),
          warmupSecondsAccumulated: 0,
          warmupTargetSeconds: 1800,
          publishDoneToday: false,
          plannedPublishMinute: null,
          lastActionTimestamp: new Date().toISOString(),
          sessionInterrupted: false,
          dailyCounters: emptyDailyCounters(),
          actionHistoryLog: [],
          runSequence: 1,
          runStartedAt: new Date().toISOString(),
          previousRuns: [],
          totalLifetimeWarmupSeconds: 0,
          lastWarmupFinishedAt: undefined,
          lastPublishedAt: null,
          assignedVpnServer: DEFAULT_FARM_VPN_MAP[key] || 'Соединенные Штаты Америки - Washington',
          visits: [],
          lastVisitFinishedAt: null,
          lastVisitLengthMin: null,
          nextEligibleAt: null,
        };
      }
    }
  }

  getActive(overrideProfileId?: string): SessionState | null {
    const targetId = overrideProfileId ? cleanKey(overrideProfileId) : this.document.activeProfileId;
    if (targetId) {
      if (this.document.profiles[targetId]) {
        return structuredClone(this.document.profiles[targetId]);
      }
      this.setActiveProfileId(targetId);
      return this.document.profiles[targetId] ? structuredClone(this.document.profiles[targetId]) : null;
    }
    const availableProfiles = Object.keys(this.document.profiles).filter(
      id => !id.startsWith('generic-fixture-') && !id.startsWith('isolated-dispatch-'),
    );
    const fallbackId = availableProfiles[availableProfiles.length - 1];
    return fallbackId && this.document.profiles[fallbackId]
      ? structuredClone(this.document.profiles[fallbackId])
      : null;
  }

  get(profileId: string): SessionState | null {
    const key = cleanKey(profileId);
    if (!key) return null;
    if (!this.document.profiles[key]) {
      this.setActiveProfileId(key);
    }
    const state = this.document.profiles[key];
    return state ? structuredClone(state) : null;
  }

  list(): SessionState[] {
    return Object.values(this.document.profiles)
      .filter(state => !state.profileId.startsWith('generic-fixture-') && !state.profileId.startsWith('isolated-dispatch-') && !state.profileId.startsWith('qa_profile'))
      .map(state => structuredClone(state));
  }

  areProfilesComplete(
    profileIds: string[],
    date: string,
    operationMode: import('../shared/types.js').OperationMode,
  ): boolean {
    if (profileIds.length === 0) return false;
    return profileIds.every(profileId => {
      const state = this.document.profiles[cleanKey(profileId)];
      const sameMode = state
        ? (state.plannedPublishMinute === null) === (operationMode === 'pure-warmup')
        : false;
      const warmupDone = Boolean(
        state
        && state.date === date
        && sameMode
        && state.warmupTargetSeconds > 0
        && state.warmupSecondsAccumulated >= state.warmupTargetSeconds,
      );
      if (!warmupDone || !state) return false;
      if (operationMode === 'pure-warmup') return true;
      return Boolean(
        state.publishDoneToday
        || isAccountQuarantined(state).inQuarantine
        || isPublishOnCooldownForMode(state, operationMode)
        || (state.localPublishFailuresToday ?? 0) >= 2,
      );
    });
  }

  getPrioritizedProfileIds(
    profileIds: string[],
    date: string = new Date().toISOString().slice(0, 10),
    operationMode: import('../shared/types.js').OperationMode = 'pure-warmup',
  ): string[] {
    const list = [...profileIds];
    return list.sort((a, b) => {
      const stateA = this.document.profiles[cleanKey(a)];
      const stateB = this.document.profiles[cleanKey(b)];

      // If one is missing state completely, it has 0 warmup -> prioritize it highest
      if (!stateA && !stateB) return 0;
      if (!stateA) return -1;
      if (!stateB) return 1;

      const isTodayA = stateA.date === date;
      const isTodayB = stateB.date === date;
      const isModeA = (stateA.plannedPublishMinute === null) === (operationMode === 'pure-warmup');
      const isModeB = (stateB.plannedPublishMinute === null) === (operationMode === 'pure-warmup');

      const targetA = stateA.warmupTargetSeconds || 1800;
      const targetB = stateB.warmupTargetSeconds || 1800;

      // 0. Reach deficit & underperforming catch-up prioritization (2026-09-25):
      // Accounts where video count or reach is lagging (needsBoost = true) are prioritized
      // to stand earlier in the queue so they can catch up with the other accounts!
      const boostA = stateA.reachMetrics?.needsBoost ?? false;
      const boostB = stateB.reachMetrics?.needsBoost ?? false;
      if (boostA && !boostB) return -1;
      if (!boostA && boostB) return 1;
      if (boostA && boostB) {
        const scoreA = stateA.reachMetrics?.performanceScorePercent ?? 50;
        const scoreB = stateB.reachMetrics?.performanceScorePercent ?? 50;
        if (scoreA !== scoreB) {
          return scoreA - scoreB; // Lower score goes first to catch up!
        }
      }

      // A NOT-today session counts as ZERO warmup for prioritization and the
      // "done" check (2026-09-09): yesterday's 100% bar must not let an
      // account skip today's queue, and publishDoneToday from an old date is
      // meaningless (isWarmupStale enforces the same at runner level).
      const doneTodayA = isTodayA && isModeA && stateA.warmupSecondsAccumulated >= targetA;
      const doneTodayB = isTodayB && isModeB && stateB.warmupSecondsAccumulated >= targetB;

      // 1. Prioritize accounts that haven't reached today's target
      if (!doneTodayA && doneTodayB) return -1;
      if (doneTodayA && !doneTodayB) return 1;

      // 2. Prioritize accounts with lowest today's warmup
      const todaySecA = isTodayA && isModeA ? stateA.warmupSecondsAccumulated : 0;
      const todaySecB = isTodayB && isModeB ? stateB.warmupSecondsAccumulated : 0;
      if (todaySecA !== todaySecB) {
        return todaySecA - todaySecB;
      }

      // 3. Prioritize accounts with lowest lifetime warmup minutes/seconds
      const lifetimeA = stateA.totalLifetimeWarmupSeconds ?? computeLifetimeSeconds(stateA);
      const lifetimeB = stateB.totalLifetimeWarmupSeconds ?? computeLifetimeSeconds(stateB);
      if (lifetimeA !== lifetimeB) {
        return lifetimeA - lifetimeB;
      }

      // 4. Prioritize accounts with oldest last action or last warmup
      const lastTimeA = new Date(stateA.lastWarmupFinishedAt ?? stateA.lastActionTimestamp).getTime();
      const lastTimeB = new Date(stateB.lastWarmupFinishedAt ?? stateB.lastActionTimestamp).getTime();
      return lastTimeA - lastTimeB;
    });
  }

  async ensure(
    profileId: string,
    date: string,
    schedule: { warmupTargetSeconds: number; plannedPublishMinute: number | null; localWarmupPlan?: SessionState['localWarmupPlan'] },
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    const sameMode = existing
      ? (existing.plannedPublishMinute === null) === (schedule.plannedPublishMinute === null)
      : false;
    const now = new Date().toISOString();
    // STALE-DATE GUARD (2026-09-09 operator report): a session whose date key
    // differs from TODAY is archived and RESET right here at the store level
    // — not later at the runner. Previously the old progress stayed visible
    // in the UI («полоски на середине со вчера») until the runner visited
    // the account, and yesterday's publishDoneToday blocked scheduling.
    const isStaleDate = Boolean(existing && existing.date !== date);
    const shouldArchive = Boolean(existing && (existing.date !== date || !sameMode));
    const previousRuns = shouldArchive && existing
      ? appendArchive(existing, now)
      : existing?.previousRuns ?? [];
    const lifetimeSeconds = existing?.totalLifetimeWarmupSeconds ?? computeLifetimeSeconds(existing ?? {});
    const state = existing?.date === date && sameMode && existing.warmupTargetSeconds > 0 && !isStaleDate
      ? {
          ...existing,
          warmupSecondsAccumulated: Math.min(
            existing.warmupSecondsAccumulated,
            schedule.warmupTargetSeconds,
          ),
          warmupTargetSeconds: schedule.warmupTargetSeconds,
          plannedPublishMinute: schedule.plannedPublishMinute ?? existing.plannedPublishMinute,
          localWarmupPlan: schedule.localWarmupPlan ?? existing.localWarmupPlan,
          lastActionTimestamp: schedule.localWarmupPlan ? existing.lastActionTimestamp : now,
        }
        : {
          profileId,
          date,
          warmupSecondsAccumulated: 0,
          warmupTargetSeconds: schedule.warmupTargetSeconds,
          publishDoneToday: false,
          plannedPublishMinute: schedule.plannedPublishMinute,
          localWarmupPlan: schedule.localWarmupPlan,
          lastActionTimestamp: now,
          sessionInterrupted: false,
          dailyCounters: emptyDailyCounters(),
          actionHistoryLog: [],
          runSequence: (existing?.runSequence ?? 0) + 1,
          runStartedAt: now,
          previousRuns,
          totalLifetimeWarmupSeconds: lifetimeSeconds,
          lastWarmupFinishedAt: existing?.date === date ? existing?.lastWarmupFinishedAt : undefined,
          lastPublishedAt: existing?.lastPublishedAt ?? null,
          assignedVpnServer: existing?.assignedVpnServer ?? (DEFAULT_FARM_VPN_MAP[key] || 'Соединенные Штаты Америки - Washington'),
          visits: [],
          lastVisitFinishedAt: existing?.lastVisitFinishedAt ?? null,
          lastVisitLengthMin: existing?.lastVisitLengthMin ?? null,
          nextEligibleAt: null,
          localWarmupBreak: existing?.localWarmupBreak,
          quarantined: existing?.quarantined,
          quarantineReason: existing?.quarantineReason,
          quarantineExpiresAt: existing?.quarantineExpiresAt,
          reachMetrics: existing?.reachMetrics,
          inspectedTiersHistory: existing?.inspectedTiersHistory,
          healingMetrics: existing?.healingMetrics,
          lastRestrictionDetected: existing?.lastRestrictionDetected,
          accountMemory: existing ? bootstrapAccountMemory(existing, now) : undefined,
        };
    this.document.profiles[key] = state;
    this.document.activeProfileId = key;
    await this.flush();
    return structuredClone(state);
  }

  async recordVisit(
    profileId: string,
    visit: import('../shared/types.js').VisitRecord,
    nextEligibleAt?: string | null,
    localWarmupBreak?: SessionState['localWarmupBreak'],
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) throw new Error(`Session state does not exist for ${profileId}`);
    const visits = [...(existing.visits ?? []), visit].slice(-MAX_VISITS_ENTRIES);
    return this.update(key, {
      visits,
      lastVisitFinishedAt: visit.endedAt,
      lastVisitLengthMin: visit.actualMinutes,
      nextEligibleAt: nextEligibleAt !== undefined ? nextEligibleAt : existing.nextEligibleAt,
      localWarmupBreak: localWarmupBreak ?? existing.localWarmupBreak,
    });
  }

  async setAssignedVpnServer(profileId: string, server: string): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (existing) {
      existing.assignedVpnServer = server;
      await this.flush();
      return structuredClone(existing);
    }
    const state = await this.ensure(key, new Date().toISOString().slice(0, 10), {
      warmupTargetSeconds: 1800,
      plannedPublishMinute: null,
    });
    state.assignedVpnServer = server;
    this.document.profiles[key] = state;
    await this.flush();
    return structuredClone(state);
  }

  async update(profileId: string, patch: Partial<SessionState>): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) throw new Error(`Session state does not exist for ${profileId}`);
    const warmupAccum = patch.warmupSecondsAccumulated ?? existing.warmupSecondsAccumulated;
    const target = patch.warmupTargetSeconds ?? existing.warmupTargetSeconds;
    const now = patch.lastActionTimestamp ?? new Date().toISOString();
    const warmupProgressed =
      (patch.warmupSecondsAccumulated !== undefined && patch.warmupSecondsAccumulated > (existing.warmupSecondsAccumulated ?? 0)) ||
      (warmupAccum >= target && target > 0);
    const lastWarmupFinishedAt = warmupProgressed
      ? now
      : existing.lastWarmupFinishedAt;

    const previousWarmup = existing.warmupSecondsAccumulated;
    const lifetimeBefore = existing.totalLifetimeWarmupSeconds ?? computeLifetimeSeconds(existing);
    const totalLifetimeWarmupSeconds = Math.max(
      lifetimeBefore,
      lifetimeBefore + Math.max(0, warmupAccum - previousWarmup),
    );

    const inspectedTiersHistory = patch.inspectedTiersHistory ?? existing.inspectedTiersHistory;
    const state: SessionState = {
      ...existing,
      ...patch,
      profileId: key,
      lastActionTimestamp: now,
      totalLifetimeWarmupSeconds,
      lastWarmupFinishedAt,
      assignedVpnServer: patch.assignedVpnServer ?? existing.assignedVpnServer ?? (DEFAULT_FARM_VPN_MAP[key] || 'Соединенные Штаты Америки - Washington'),
      inspectedTiersHistory,
    };
    state.kpdMetrics = calculateAccountKpd(state);
    this.document.profiles[key] = state;
    this.document.activeProfileId = key;
    await this.flush();
    return structuredClone(state);
  }

  async recordContentTier(profileId: string, tier: string): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) throw new Error(`Session state does not exist for ${profileId}`);
    const inspectedTiersHistory = [...(existing.inspectedTiersHistory ?? []), tier].slice(-MAX_INSPECTED_TIERS_ENTRIES);
    return this.update(key, { inspectedTiersHistory });
  }

  async beginNewRun(
    profileId: string,
    date: string,
    schedule: { warmupTargetSeconds: number; plannedPublishMinute: number | null; localWarmupPlan?: SessionState['localWarmupPlan'] },
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    const now = new Date().toISOString();
    const previousRuns = existing ? appendArchive(existing, now) : [];
    const totalLifetimeWarmupSeconds = existing?.totalLifetimeWarmupSeconds
      ?? computeLifetimeSeconds(existing ?? {});
    const state: SessionState = {
      profileId: key,
      date,
      warmupSecondsAccumulated: 0,
      warmupTargetSeconds: schedule.warmupTargetSeconds,
      publishDoneToday: false,
      plannedPublishMinute: schedule.plannedPublishMinute,
      localWarmupPlan: schedule.localWarmupPlan,
      lastActionTimestamp: now,
      sessionInterrupted: false,
      dailyCounters: emptyDailyCounters(),
      actionHistoryLog: [],
      runSequence: (existing?.runSequence ?? 0) + 1,
      runStartedAt: now,
      previousRuns,
      totalLifetimeWarmupSeconds,
      lastWarmupFinishedAt: existing?.lastWarmupFinishedAt,
      lastPublishedAt: existing?.lastPublishedAt ?? null,
      assignedVpnServer: existing?.assignedVpnServer ?? (DEFAULT_FARM_VPN_MAP[key] || 'Соединенные Штаты Америки - Washington'),
      lastVisitFinishedAt: existing?.lastVisitFinishedAt ?? null,
      lastVisitLengthMin: existing?.lastVisitLengthMin ?? null,
      localWarmupBreak: existing?.localWarmupBreak,
      quarantined: existing?.quarantined,
      quarantineReason: existing?.quarantineReason,
      quarantineExpiresAt: existing?.quarantineExpiresAt,
      reachMetrics: existing?.reachMetrics,
      inspectedTiersHistory: existing?.inspectedTiersHistory,
      healingMetrics: existing?.healingMetrics,
      lastRestrictionDetected: existing?.lastRestrictionDetected,
      accountMemory: existing ? bootstrapAccountMemory(existing, now) : undefined,
    };
    this.document.profiles[key] = state;
    this.document.activeProfileId = key;
    await this.flush();
    return structuredClone(state);
  }

  async recordAction(
    profileId: string,
    action: TrackedAction,
    targetId: string | null = null,
    options: { eventId?: string; timestamp?: string } = {},
  ): Promise<SessionState> {
    if (options.eventId && this.document.appliedPublicationEventIds.includes(options.eventId)) {
      const prior = this.document.profiles[cleanKey(profileId)];
      if (!prior) throw new Error(`Session state does not exist for ${profileId}`);
      return structuredClone(prior);
    }
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) throw new Error(`Session state does not exist for ${profileId}`);
    const counter = counterForAction(action);
    const dailyCounters = { ...existing.dailyCounters };
    if (counter) dailyCounters[counter] = (dailyCounters[counter] ?? 0) + 1;
    if (options.eventId) {
      this.document.appliedPublicationEventIds = compactAppliedEventIds([
        ...this.document.appliedPublicationEventIds,
        options.eventId,
      ]);
    }
    const publicationEvent = Boolean(options.eventId && action === 'PUBLISH');
    const eventDate = options.timestamp?.slice(0, 10);
    const existingPublishedAt = existing.lastPublishedAt ? Date.parse(existing.lastPublishedAt) : Number.NEGATIVE_INFINITY;
    const eventTimestamp = options.timestamp ?? new Date().toISOString();
    return this.update(key, {
      dailyCounters,
      ...(publicationEvent ? {
        lastPublishedAt: Number.isFinite(Date.parse(eventTimestamp)) && Date.parse(eventTimestamp) >= existingPublishedAt
          ? eventTimestamp
          : existing.lastPublishedAt,
        ...(eventDate === existing.date ? { publishDoneToday: true } : {}),
      } : {}),
      actionHistoryLog: [
        ...existing.actionHistoryLog,
        { timestamp: eventTimestamp, action, targetId, ...(options.eventId ? { eventId: options.eventId } : {}) },
      ].slice(-MAX_ACTION_HISTORY_ENTRIES),
    });
  }

  async recordGenericAction(
    profileId: string,
    actionId: string,
    counter?: keyof DailyCounters,
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) throw new Error(`Session state does not exist for ${profileId}`);
    const dailyCounters = { ...existing.dailyCounters };
    if (counter) dailyCounters[counter] = (dailyCounters[counter] ?? 0) + 1;
    return this.update(key, {
      dailyCounters,
      actionHistoryLog: [
        ...existing.actionHistoryLog,
        { timestamp: new Date().toISOString(), action: 'GENERIC_ACTION' as const, targetId: actionId },
      ].slice(-MAX_ACTION_HISTORY_ENTRIES),
    });
  }

  async recordHealingTelemetry(
    profileId: string,
    telemetry: {
      screen: string;
      durationMs: number;
      restarted: boolean;
    },
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) return (this.getActive(profileId) || existing) as SessionState;

    const prev = existing.healingMetrics ?? {
      totalMisclicksDetected: 0,
      healedWithoutRestart: 0,
      forcedRestarts: 0,
      avgHealingDurationMs: 0,
      screenEncounterCounts: {},
    };

    const totalMisclicks = prev.totalMisclicksDetected + 1;
    const healedWithoutRestart = prev.healedWithoutRestart + (telemetry.restarted ? 0 : 1);
    const forcedRestarts = prev.forcedRestarts + (telemetry.restarted ? 1 : 0);
    const avgDuration = Math.round(
      ((prev.avgHealingDurationMs * prev.totalMisclicksDetected) + telemetry.durationMs) / totalMisclicks,
    );
    const screenEncounterCounts = { ...(prev.screenEncounterCounts || {}) };
    screenEncounterCounts[telemetry.screen] = (screenEncounterCounts[telemetry.screen] || 0) + 1;

    return this.update(key, {
      healingMetrics: {
        totalMisclicksDetected: totalMisclicks,
        healedWithoutRestart,
        forcedRestarts,
        avgHealingDurationMs: avgDuration,
        lastRecoveredScreen: telemetry.screen,
        screenEncounterCounts,
      },
    });
  }

  async setReachMetrics(
    profileId: string,
    reachMetrics: import('../shared/types.js').AccountReachMetrics,
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const existing = this.document.profiles[key];
    if (!existing) {
      const created = await this.ensure(profileId, new Date().toISOString().slice(0, 10), {
        warmupTargetSeconds: 1800,
        plannedPublishMinute: null,
      });
      return this.update(key, { reachMetrics });
    }
    return this.update(key, { reachMetrics });
  }

  async setQuarantine(
    profileId: string,
    quarantined: boolean,
    reason?: string,
    durationHours: number = 24,
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    const expiresAt = quarantined
      ? new Date(Date.now() + durationHours * 3600 * 1000).toISOString()
      : undefined;
    return this.update(key, {
      quarantined,
      quarantineReason: quarantined ? (reason || 'Action block or restriction detected') : undefined,
      quarantineExpiresAt: expiresAt,
    });
  }

  isQuarantined(profileId: string): { inQuarantine: boolean; remainingHours?: number; reason?: string } {
    const key = cleanKey(profileId);
    const state = this.document.profiles[key];
    if (!state || !state.quarantined) {
      return { inQuarantine: false };
    }
    if (state.quarantineExpiresAt) {
      const remainingMs = Date.parse(state.quarantineExpiresAt) - Date.now();
      if (remainingMs <= 0) {
        state.quarantined = false;
        state.quarantineReason = undefined;
        state.quarantineExpiresAt = undefined;
        void this.flush();
        return { inQuarantine: false };
      }
      return {
        inQuarantine: true,
        remainingHours: Number((remainingMs / (3600 * 1000)).toFixed(1)),
        reason: state.quarantineReason,
      };
    }
    return { inQuarantine: true, reason: state.quarantineReason };
  }

  async recordSafeLanding(profileId: string): Promise<SessionState> {
    const key = cleanKey(profileId);
    return this.update(key, {
      lastSafeLandingAt: new Date().toISOString(),
    });
  }

  async recordRestriction(profileId: string, reason: string): Promise<SessionState> {
    const key = cleanKey(profileId);
    return this.update(key, {
      lastRestrictionDetected: new Date().toISOString(),
    });
  }

  async recordAccountSessionMemory(
    profileId: string,
    input: AccountSessionCommitInput,
  ): Promise<SessionState> {
    const key = cleanKey(profileId);
    if (!this.document.profiles[key]) {
      this.setActiveProfileId(key);
    }
    const existing = this.document.profiles[key];
    if (!existing) throw new Error(`Session state does not exist for ${profileId}`);

    const updatedMemory = recordAccountSessionInMemory(existing.accountMemory, existing, input);
    const nextState = await this.update(key, {
      accountMemory: updatedMemory,
      totalLifetimeWarmupSeconds: Math.max(
        existing.totalLifetimeWarmupSeconds ?? 0,
        updatedMemory.totalWarmupSeconds,
      ),
    });
    return nextState;
  }

  async syncPublishedCounts(countsByProfile: Record<string, number>): Promise<void> {
    let changed = false;
    const nowIso = new Date().toISOString();
    for (const [rawId, count] of Object.entries(countsByProfile)) {
      const key = cleanKey(rawId);
      const state = this.document.profiles[key];
      if (!state || !Number.isFinite(count) || count <= 0) continue;
      const memory = bootstrapAccountMemory(state, nowIso);
      if (count > memory.totalVideosPublished) {
        memory.totalVideosPublished = Math.round(count);
        state.accountMemory = memory;
        changed = true;
      }
    }
    if (changed) {
      await this.flush();
    }
  }

  async compactMemory(
    currentDate: string = new Date().toISOString().slice(0, 10),
  ): Promise<{ compactedProfiles: number; prunedActionEntries: number; prunedEventIds: number }> {
    const beforeEvents = this.document.appliedPublicationEventIds.length;
    this.document.appliedPublicationEventIds = compactAppliedEventIds(this.document.appliedPublicationEventIds);
    const prunedEventIds = Math.max(0, beforeEvents - this.document.appliedPublicationEventIds.length);

    let compactedProfiles = 0;
    let prunedActionEntries = 0;
    const nowIso = new Date().toISOString();

    for (const [key, state] of Object.entries(this.document.profiles)) {
      const beforeActions = state.actionHistoryLog?.length ?? 0;
      const compacted = compactSessionStateMemory(state, currentDate, nowIso);
      prunedActionEntries += Math.max(0, beforeActions - compacted.actionHistoryLog.length);
      this.document.profiles[key] = compacted;
      compactedProfiles += 1;
    }

    await this.flush();
    return { compactedProfiles, prunedActionEntries, prunedEventIds };
  }

  private async flush(): Promise<void> {
    const contents = JSON.stringify(this.document, null, 2);
    this.flushQueue = this.flushQueue.catch(() => {}).then(async () => {
      try {
        await writeFile(this.temporaryPath, contents, 'utf8');
        try {
          await rename(this.temporaryPath, this.filePath);
        } catch {
          await writeFile(this.filePath, contents, 'utf8');
        }
      } catch {
        try {
          await writeFile(this.filePath, contents, 'utf8');
        } catch {
          // ignore transient filesystem write failure so flushQueue remains alive
        }
      }
    });
    return this.flushQueue;
  }
}

function appendArchive(state: SessionState, completedAt: string): NonNullable<SessionState['previousRuns']> {
  return [...(state.previousRuns ?? []), {
    runSequence: state.runSequence ?? 1,
    date: state.date,
    completedAt,
    warmupSecondsAccumulated: state.warmupSecondsAccumulated,
    warmupTargetSeconds: state.warmupTargetSeconds,
    publishDone: state.publishDoneToday,
    dailyCounters: structuredClone(state.dailyCounters),
  }].slice(-MAX_PREVIOUS_RUNS_ENTRIES);
}

export function emptyDailyCounters(): DailyCounters {
  return {
    likesCount: 0,
    repostsCount: 0,
    commentsOpenedCount: 0,
    searchesDoneCount: 0,
    videosPublishedCount: 0,
  };
}

export function computeLifetimeSeconds(state: Partial<SessionState>): number {
  const previousSum = Array.isArray(state.previousRuns)
    ? state.previousRuns.reduce((sum, run) => sum + (run.warmupSecondsAccumulated || 0), 0)
    : 0;
  return previousSum + (state.warmupSecondsAccumulated || 0);
}

function normalizeState(state: Partial<SessionState>): SessionState {
  const counters = state.dailyCounters ?? emptyDailyCounters();
  const previousRuns = Array.isArray(state.previousRuns) ? state.previousRuns.slice(-MAX_PREVIOUS_RUNS_ENTRIES) : [];
  const totalLifetimeWarmupSeconds = state.totalLifetimeWarmupSeconds ?? computeLifetimeSeconds({ ...state, previousRuns });
  const key = cleanKey(state.profileId ?? '');
  const mappedDefault = key ? DEFAULT_FARM_VPN_MAP[key] : undefined;
  const resolvedVpnServer = state.assignedVpnServer
    && !(state.assignedVpnServer === 'Соединенные Штаты Америки - Washington' && mappedDefault && mappedDefault !== 'Соединенные Штаты Америки - Washington')
    ? state.assignedVpnServer
    : (mappedDefault ?? state.assignedVpnServer ?? 'Соединенные Штаты Америки - Washington');
  return {
    profileId: state.profileId ?? 'unknown-profile',
    date: state.date ?? '',
    warmupSecondsAccumulated: state.warmupSecondsAccumulated ?? 0,
    warmupTargetSeconds: state.warmupTargetSeconds ?? 0,
    publishDoneToday: state.publishDoneToday ?? false,
    plannedPublishMinute: state.plannedPublishMinute ?? null,
    lastActionTimestamp: state.lastActionTimestamp ?? new Date(0).toISOString(),
    sessionInterrupted: state.sessionInterrupted ?? false,
    dailyCounters: {
      ...emptyDailyCounters(),
      ...counters,
    },
    actionHistoryLog: Array.isArray(state.actionHistoryLog)
      ? state.actionHistoryLog.slice(-MAX_ACTION_HISTORY_ENTRIES)
      : [],
    runSequence: state.runSequence ?? 1,
    runStartedAt: state.runStartedAt ?? state.lastActionTimestamp ?? new Date(0).toISOString(),
    previousRuns,
    totalLifetimeWarmupSeconds,
    lastWarmupFinishedAt: state.lastWarmupFinishedAt ?? (previousRuns.length > 0 ? previousRuns[previousRuns.length - 1]?.completedAt : undefined),
    lastPublishedAt: state.lastPublishedAt ?? null,
    assignedVpnServer: resolvedVpnServer,
    inspectedTiersHistory: Array.isArray(state.inspectedTiersHistory) ? state.inspectedTiersHistory.slice(-MAX_INSPECTED_TIERS_ENTRIES) : [],
    reachMetrics: state.reachMetrics,
    quarantined: state.quarantined ?? false,
    quarantineReason: state.quarantineReason,
    quarantineExpiresAt: state.quarantineExpiresAt,
    lastRestrictionDetected: state.lastRestrictionDetected,
    lastSafeLandingAt: state.lastSafeLandingAt,
    visits: Array.isArray(state.visits) ? state.visits.slice(-MAX_VISITS_ENTRIES) : [],
    lastVisitFinishedAt: state.lastVisitFinishedAt ?? null,
    lastVisitLengthMin: state.lastVisitLengthMin ?? null,
    nextEligibleAt: state.nextEligibleAt ?? null,
    localWarmupPlan: state.localWarmupPlan,
    localWarmupBreak: state.localWarmupBreak,
    localPublishFailuresToday: state.localPublishFailuresToday,
    accountMemory: bootstrapAccountMemory({ ...state, previousRuns, totalLifetimeWarmupSeconds }),
    healingMetrics: state.healingMetrics ? {
      totalMisclicksDetected: state.healingMetrics.totalMisclicksDetected ?? 0,
      healedWithoutRestart: state.healingMetrics.healedWithoutRestart ?? 0,
      forcedRestarts: state.healingMetrics.forcedRestarts ?? 0,
      avgHealingDurationMs: state.healingMetrics.avgHealingDurationMs ?? 0,
      lastRecoveredScreen: state.healingMetrics.lastRecoveredScreen,
      screenEncounterCounts: state.healingMetrics.screenEncounterCounts ?? {},
    } : undefined,
  };
}

function counterForAction(action: TrackedAction): keyof DailyCounters | null {
  const counters: Partial<Record<TrackedAction, keyof DailyCounters>> = {
    LIKE: 'likesCount',
    FOLLOW: 'followsCount',
    REPOST: 'repostsCount',
    COMMENTS_OPENED: 'commentsOpenedCount',
    SEARCH: 'searchesDoneCount',
    PUBLISH: 'videosPublishedCount',
  };
  return counters[action] ?? null;
}
