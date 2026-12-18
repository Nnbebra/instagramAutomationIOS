/**
 * Wall-Clock PC Time Synchronization & Sleep Drift Guard
 * 
 * Anchors mobile automation timers and schedules strictly to the host PC system time,
 * protects against suspension/sleep clock jumps (e.g. laptop lid closed), and provides
 * precise time estimation for upcoming actions.
 */

export interface SystemPcTime {
  iso: string;
  timestampMs: number;
  timeString: string; // e.g. "15:42:00"
}

export interface PlannedScheduleTime {
  targetTimestampMs: number;
  targetTimeString: string;
  remainingMinutes: number;
  isDue: boolean;
}

export interface TickResult {
  creditedActiveSeconds: number;
  isSuspensionDetected: boolean;
  gapSeconds: number;
  currentPcTime: SystemPcTime;
}

export function getCurrentPcTime(): SystemPcTime {
  const now = new Date();
  return {
    iso: now.toISOString(),
    timestampMs: now.getTime(),
    timeString: now.toTimeString().slice(0, 8),
  };
}

/**
 * Calculates the exact PC system wall-clock time at which a planned action (e.g. video publish)
 * will trigger, based on the session start PC timestamp and target minute.
 */
export function calculatePlannedPcTime(
  startPcTimestampMs: number,
  targetMinute: number,
): PlannedScheduleTime {
  const targetTimestampMs = startPcTimestampMs + targetMinute * 60 * 1000;
  const targetDate = new Date(targetTimestampMs);
  const nowMs = Date.now();
  const diffMs = targetTimestampMs - nowMs;
  const remainingMinutes = Math.max(0, Math.ceil(diffMs / 60000));

  return {
    targetTimestampMs,
    targetTimeString: targetDate.toTimeString().slice(0, 8),
    remainingMinutes,
    isDue: diffMs <= 0,
  };
}

export class WallClockTracker {
  private lastTickMs: number;
  private accumulatedActiveSeconds: number = 0;
  private readonly suspensionThresholdMs: number;
  private readonly maxCreditedGapSeconds: number;

  constructor(options: {
    suspensionThresholdMs?: number;
    maxCreditedGapSeconds?: number;
    initialAccumulatedSeconds?: number;
  } = {}) {
    this.lastTickMs = Date.now();
    this.suspensionThresholdMs = options.suspensionThresholdMs ?? 300_000; // 300s (5m) gap -> true system sleep/suspension
    this.maxCreditedGapSeconds = options.maxCreditedGapSeconds ?? 5; // Cap phantom credits to 5s
    this.accumulatedActiveSeconds = options.initialAccumulatedSeconds ?? 0;
  }

  /**
   * Heartbeat signal that an active mobile automation action just completed.
   * Updates lastTickMs to avoid false suspension detection across active multi-step scenarios.
   */
  heartbeat(): void {
    this.lastTickMs = Date.now();
  }

  /**
   * Evaluates the elapsed wall-clock time since the last tick.
   * If the delta exceeds the suspension threshold (laptop sleep / lid closed / heavy throttle),
   * it avoids crediting phantom warmup time and flags the suspension.
   */
  tick(): TickResult {
    const nowMs = Date.now();
    const rawDeltaMs = nowMs - this.lastTickMs;
    this.lastTickMs = nowMs;

    const gapSeconds = Math.max(0, Math.round(rawDeltaMs / 1000));
    let creditedActiveSeconds = gapSeconds;
    let isSuspensionDetected = false;

    if (rawDeltaMs >= this.suspensionThresholdMs) {
      isSuspensionDetected = true;
      // Cap phantom credit
      creditedActiveSeconds = Math.min(gapSeconds, this.maxCreditedGapSeconds);
    }

    this.accumulatedActiveSeconds += creditedActiveSeconds;

    return {
      creditedActiveSeconds,
      isSuspensionDetected,
      gapSeconds,
      currentPcTime: getCurrentPcTime(),
    };
  }

  getAccumulatedActiveSeconds(): number {
    return this.accumulatedActiveSeconds;
  }

  setAccumulatedActiveSeconds(seconds: number): void {
    this.accumulatedActiveSeconds = Math.max(0, seconds);
    this.lastTickMs = Date.now();
  }

  resetTick(): void {
    this.lastTickMs = Date.now();
  }
}
