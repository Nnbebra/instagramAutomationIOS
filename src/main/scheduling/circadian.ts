import { createHash } from 'node:crypto';
import type { SwapScheduleConfig } from '../../shared/types.js';

export interface CircadianEvaluation {
  timeZone: string;
  localTimeStr: string;
  localMinutesOfDay: number;
  isAwake: boolean;
  isLateHour: boolean;
  /** Multiplier/score in [0.1, 1.15] representing how natural it is for this account to be active right now */
  circadianFit: number;
  wakeStartMin: number;
  wakeEndMin: number;
}

const CITY_TIMEZONE_MAP: Array<{ keywords: string[]; tz: string }> = [
  { keywords: ['new york', 'нью-йорк', 'washington', 'вашингтон', 'miami', 'майами', 'atlanta', 'атланта', 'boston', 'charlotte', 'philadelphia', 'detroit'], tz: 'America/New_York' },
  { keywords: ['chicago', 'чикаго', 'dallas', 'даллас', 'houston', 'austin'], tz: 'America/Chicago' },
  { keywords: ['denver', 'salt lake'], tz: 'America/Denver' },
  { keywords: ['phoenix', 'финикс'], tz: 'America/Phoenix' },
  { keywords: ['los angeles', 'лос-анджелес', 'san francisco', 'сан-франциско', 'seattle', 'сиэтл', 'las vegas', 'лас-вегас'], tz: 'America/Los_Angeles' },
];

/**
 * Resolves the IANA timezone for a given assigned VPN server string.
 * Defaults to America/New_York (US Eastern Time, matching the physical device timezone B0.2).
 */
export function resolveAccountTimeZone(
  assignedVpnServer?: string | null,
  forceEasternTime = true,
): string {
  if (forceEasternTime) {
    return 'America/New_York';
  }
  if (!assignedVpnServer) {
    return 'America/New_York';
  }
  const lower = assignedVpnServer.toLowerCase();
  for (const entry of CITY_TIMEZONE_MAP) {
    if (entry.keywords.some(kw => lower.includes(kw))) {
      return entry.tz;
    }
  }
  return 'America/New_York';
}

function parseHhMmToMinutes(hhmm: string, fallbackMinutes: number): number {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(hhmm.trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}

function formatMinutesAsHhMm(totalMinutes: number): string {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Deterministic per-account wake/sleep offset in [-jitterMin, +jitterMin]
 * so all accounts don't wake up or go to sleep at the exact same minute.
 */
export function deriveAccountWakeJitter(
  profileId: string,
  jitterMaxMin = 40,
): { startOffsetMin: number; endOffsetMin: number } {
  if (jitterMaxMin <= 0) {
    return { startOffsetMin: 0, endOffsetMin: 0 };
  }
  const clean = profileId.replace(/^@+/u, '').trim().toLowerCase() || 'default';
  const digest = createHash('sha256').update(`circadian:${clean}`).digest();
  const uStart = digest.readUInt16BE(0) / 65535; // [0, 1]
  const uEnd = digest.readUInt16BE(2) / 65535;   // [0, 1]
  const startOffsetMin = Math.round((uStart * 2 - 1) * jitterMaxMin);
  const endOffsetMin = Math.round((uEnd * 2 - 1) * jitterMaxMin);
  return { startOffsetMin, endOffsetMin };
}

/**
 * Extracts local hour and minute in the target IANA timezone for a given epoch timestamp.
 */
export function getLocalTimeInZone(nowMs: number, timeZone: string): {
  hour: number;
  minute: number;
  minutesOfDay: number;
  formatted: string;
} {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });
    const parts = formatter.formatToParts(new Date(nowMs));
    const hourPart = parts.find(p => p.type === 'hour')?.value ?? '12';
    const minutePart = parts.find(p => p.type === 'minute')?.value ?? '00';
    const hour = Number(hourPart) % 24;
    const minute = Number(minutePart) % 60;
    const minutesOfDay = hour * 60 + minute;
    return {
      hour,
      minute,
      minutesOfDay,
      formatted: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    };
  } catch {
    const d = new Date(nowMs);
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    return {
      hour,
      minute,
      minutesOfDay: hour * 60 + minute,
      formatted: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    };
  }
}

/**
 * Checks if `minuteOfDay` lies inside `[startMin, endMin]` on a 24h circle (1440 min).
 * Supports overnight windows such as 07:00 (420) -> 01:00 (60).
 */
function isWithinCircularWindow(minuteOfDay: number, startMin: number, endMin: number): boolean {
  const m = ((minuteOfDay % 1440) + 1440) % 1440;
  const s = ((startMin % 1440) + 1440) % 1440;
  const e = ((endMin % 1440) + 1440) % 1440;
  if (s === e) return true; // 24h window
  if (s < e) {
    return m >= s && m <= e;
  }
  // Wraps across midnight (e.g. 07:00 to 01:00 next day)
  return m >= s || m <= e;
}

/**
 * Evaluates circadian wakefulness and activity suitability for an account at `nowMs`.
 */
export function evaluateCircadianWindow(
  profileId: string,
  assignedVpnServer: string | null | undefined,
  nowMs: number = Date.now(),
  wakeConfig?: SwapScheduleConfig['wakeWindowLocal'],
): CircadianEvaluation {
  const timeZone = resolveAccountTimeZone(assignedVpnServer, true);
  const local = getLocalTimeInZone(nowMs, timeZone);

  const baseStart = parseHhMmToMinutes(wakeConfig?.start ?? '07:00', 7 * 60);
  const baseEnd = parseHhMmToMinutes(wakeConfig?.end ?? '01:00', 1 * 60);
  const jitterMax = wakeConfig?.jitterMin ?? 40;
  const { startOffsetMin, endOffsetMin } = deriveAccountWakeJitter(profileId, jitterMax);

  const wakeStartMin = ((baseStart + startOffsetMin) % 1440 + 1440) % 1440;
  const wakeEndMin = ((baseEnd + endOffsetMin) % 1440 + 1440) % 1440;

  const isAwake = isWithinCircularWindow(local.minutesOfDay, wakeStartMin, wakeEndMin);

  // Late hour is 23:00 (1380) to 02:30 (150) local time
  const isLateHour = isWithinCircularWindow(local.minutesOfDay, 23 * 60, 2 * 60 + 30);

  let circadianFit = 1.0;
  if (!isAwake) {
    circadianFit = 0.15;
  } else if (isLateHour) {
    circadianFit = 0.78;
  } else if (local.hour >= 11 && local.hour <= 22) {
    // Prime daytime/evening engagement window in US ET
    circadianFit = 1.12;
  } else {
    circadianFit = 0.92;
  }

  return {
    timeZone,
    localTimeStr: `${local.formatted} (${formatMinutesAsHhMm(wakeStartMin)}-${formatMinutesAsHhMm(wakeEndMin)})`,
    localMinutesOfDay: local.minutesOfDay,
    isAwake,
    isLateHour,
    circadianFit,
    wakeStartMin,
    wakeEndMin,
  };
}
