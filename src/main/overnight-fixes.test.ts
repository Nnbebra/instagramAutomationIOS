import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SessionState } from '../shared/types.js';
import { VisitScheduler } from './scheduling/visit-scheduler.js';
import { recordAccountSessionInMemory } from './account-memory.js';
import { emptyDailyCounters } from './session-state.js';
import { evaluateScreenFromXml } from './screen-assert.js';
import { findVerifiedSearchVideoCards, isSearchResultsScreenXml } from './scenarios/endurance-interactions.js';
import { waitForWarmupDwell, type ScenarioContext } from './scenarios/context.js';
import { calculateResponsiveCoords, getDeviceProfile } from './device-profile.js';
import { OvernightFlightRecorder } from './overnight-flight-recorder.js';
import { detectReelsAd } from './reels-ad-detector.js';
import { inspectLocalReelPriority } from './local-reel-priority.js';

function makeSession(patch: Partial<SessionState> = {}): SessionState {
  return {
    profileId: 'wexblood1',
    date: '2026-12-14',
    warmupSecondsAccumulated: 1204,
    warmupTargetSeconds: 1204,
    publishDoneToday: false,
    plannedPublishMinute: null,
    lastActionTimestamp: '2026-12-14T00:40:00.000Z',
    sessionInterrupted: false,
    dailyCounters: emptyDailyCounters(),
    actionHistoryLog: [],
    ...patch,
  };
}

describe('Overnight bug fixes verification', () => {
  it.each([736, 896])('selects only visible search videos at height %i after verifying the results screen', height => {
    const account = '<XCUIElementTypeCell name="search-collection-view-cell-12345" label="Player account" visible="true" x="0" y="330" width="207" height="140"/>';
    const card = '<XCUIElementTypeCell name="search-reel-video-54321" label="Reel CS2" visible="true" x="207" y="330" width="207" height="140"/>';
    const results = `<XCUIElementTypeApplication><XCUIElementTypeButton name="search-for-you-serp" label="For you" visible="true"/>${account}${card}</XCUIElementTypeApplication>`;
    const profile = `<XCUIElementTypeApplication><XCUIElementTypeButton name="Reels" visible="true"/>${card}</XCUIElementTypeApplication>`;
    expect(findVerifiedSearchVideoCards(results, 414, height).map(node => node.name)).toEqual(['search-reel-video-54321']);
    expect(findVerifiedSearchVideoCards(profile, 414, height)).toEqual([]);
  });

  it('credits only observed dwell up to a deadline and neither navigation nor an aborted wait', async () => {
    vi.stubEnv('VITEST', 'false');
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const onWarmupDwell = vi.fn(async () => {});
      const context = { signal: controller.signal, onWarmupDwell } as unknown as ScenarioContext;
      await vi.advanceTimersByTimeAsync(37_000);
      expect(onWarmupDwell).not.toHaveBeenCalled();
      const dwell = waitForWarmupDwell(context, 15_000, Date.now() + 2_500);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(await dwell).toBe(true);
      expect(onWarmupDwell).toHaveBeenCalledExactlyOnceWith(2_500);
      const aborted = expect(waitForWarmupDwell(context, 15_000)).rejects.toThrow();
      controller.abort();
      await aborted;
      expect(onWarmupDwell).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('VisitScheduler recognizes completed accounts even after midnight date rollover', () => {
    const scheduler = new VisitScheduler({
      operationMode: 'pure-warmup',
      dateKey: '2026-12-13',
    });
    const completedAfterMidnight = makeSession({
      date: '2026-12-14',
      warmupSecondsAccumulated: 1204,
      warmupTargetSeconds: 1204,
    });
    expect(scheduler.isAccountCompleteForDay(completedAfterMidnight)).toBe(true);

    const plan = scheduler.selectNextVisit(
      ['wexblood1'],
      () => completedAfterMidnight,
      Date.parse('2026-12-14T00:45:00.000Z'),
    );
    expect(plan).toBeNull();
  });

  it('AccountMemory ignores empty 0-minute hops when updating lastSession loadScore', () => {
    const state = makeSession({ warmupSecondsAccumulated: 0 });
    const afterReal = recordAccountSessionInMemory(undefined, state, {
      endedAt: '2026-12-13T23:30:00.000Z',
      deviceModel: 'iphone-7-plus',
      mode: 'pure-warmup',
      targetWarmupSeconds: 1600,
      actualWarmupSeconds: 1600,
      wallClockSeconds: 1750,
      likes: 12,
      follows: 2,
      reposts: 1,
      commentsOpened: 2,
      searches: 1,
      videosPublished: 0,
    });
    const prevLoad = afterReal.lastSession?.loadScore ?? 0;
    expect(prevLoad).toBeGreaterThan(0.5);

    // An empty 0s-warmup switch hop should add wall-clock time but NOT clobber lastSession
    const afterEmptyHop = recordAccountSessionInMemory(afterReal, state, {
      endedAt: '2026-12-14T00:42:00.000Z',
      deviceModel: 'iphone-7-plus',
      mode: 'pure-warmup',
      targetWarmupSeconds: 1600,
      actualWarmupSeconds: 0,
      wallClockSeconds: 95,
      likes: 0,
      follows: 0,
      reposts: 0,
      commentsOpened: 0,
      searches: 0,
      videosPublished: 0,
    });
    expect(afterEmptyHop.totalWallClockSeconds).toBe(1750 + 95);
    expect(afterEmptyHop.totalSessionsCount).toBe(1);
    expect(afterEmptyHop.lastSession?.loadScore).toBe(prevLoad);
  });

  it('recognizes modern English and Russian Instagram search results screens (For you | Accounts | Audio | Tags)', () => {
    const enForYouXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeButton name="Back" label="Back" visible="true" x="8" y="44" width="36" height="36" />
        <XCUIElementTypeSearchField name="#counterstrike2" value="#counterstrike2" visible="true" x="50" y="44" width="310" height="36" />
        <XCUIElementTypeStaticText name="For you" label="For you" visible="true" x="12" y="92" width="70" height="28" />
        <XCUIElementTypeStaticText name="Accounts" label="Accounts" visible="true" x="92" y="92" width="80" height="28" />
        <XCUIElementTypeStaticText name="Not personalised" label="Not personalised" visible="true" x="180" y="92" width="120" height="28" />
        <XCUIElementTypeStaticText name="Audio" label="Audio" visible="true" x="310" y="92" width="60" height="28" />
      </XCUIElementTypeApplication>`;

    const ruForYouXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeStaticText name="Для вас" label="Для вас" visible="true" x="12" y="92" width="70" height="28" />
        <XCUIElementTypeStaticText name="Аккаунты" label="Аккаунты" visible="true" x="92" y="92" width="80" height="28" />
      </XCUIElementTypeApplication>`;

    const typingKeyboardXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeSearchField name="Search" visible="true" x="50" y="44" width="310" height="36" />
        <XCUIElementTypeKeyboard visible="true" x="0" y="500" width="414" height="236" />
      </XCUIElementTypeApplication>`;

    expect(isSearchResultsScreenXml(enForYouXml)).toBe(true);
    expect(isSearchResultsScreenXml(ruForYouXml)).toBe(true);
    expect(isSearchResultsScreenXml(typingKeyboardXml)).toBe(false);
    expect(evaluateScreenFromXml(enForYouXml, 'search-results')?.passed).toBe(true);
  });

  it('fast single-XML assertScreen distinguishes home-feed vs reels-player vs blocking sheet', () => {
    const homeXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeButton name="mainfeed-tab" value="1" visible="true" x="0" y="687" width="82" height="49" />
        <XCUIElementTypeButton name="reels-tab" value="0" visible="true" x="166" y="687" width="82" height="49" />
        <XCUIElementTypeButton name="feed-item-header-user-button" visible="true" x="12" y="140" width="200" height="32" />
      </XCUIElementTypeApplication>`;

    const reelsXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="736" />
        <XCUIElementTypeButton name="mainfeed-tab" value="0" visible="true" x="0" y="687" width="82" height="49" />
        <XCUIElementTypeButton name="reels-tab" value="1" visible="true" x="166" y="687" width="82" height="49" />
      </XCUIElementTypeApplication>`;

    expect(evaluateScreenFromXml(homeXml, 'home-feed')?.passed).toBe(true);
    expect(evaluateScreenFromXml(reelsXml, 'home-feed')?.passed).toBe(false);
    expect(evaluateScreenFromXml(reelsXml, 'reels-player')?.passed).toBe(true);
  });

  it('computes accurate modern 5-tab coordinates for both iPhone 7 Plus (414x736) and iPhone 11 Pro Max (414x896)', () => {
    const p7 = getDeviceProfile('iphone-7-plus', { width: 414, height: 736 });
    const c7 = calculateResponsiveCoords(p7, { width: 414, height: 736 });
    expect(c7.reelsTabFallback.x).toBe(Math.round(414 * 0.30));
    expect(c7.exploreTabFallback.x).toBe(Math.round(414 * 0.70));
    expect(c7.homeTabFallback.y).toBe(Math.round(736 * 0.96));

    const p11 = getDeviceProfile('iphone-7-plus', { width: 414, height: 896 });
    const c11 = calculateResponsiveCoords(p11, { width: 414, height: 896 });
    expect(c11.reelsTabFallback.x).toBe(Math.round(414 * 0.30));
    expect(c11.exploreTabFallback.x).toBe(Math.round(414 * 0.70));
    // Must stay above the 34pt Face ID Home Indicator on iPhone 11 Pro Max (896pt)
    expect(c11.homeTabFallback.y).toBeLessThanOrEqual(845);
    expect(c11.homeTabFallback.y).toBeGreaterThanOrEqual(820);
  });

  it('OvernightFlightRecorder captures a PNG+JSON screenshot on error logs and prunes logs older than 24h', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'igflow-log-test-'));
    try {
      const logsDir = path.join(tmpRoot, 'logs');
      const anomDir = path.join(logsDir, 'anomalies');
      await mkdir(anomDir, { recursive: true });

      const nowMs = Date.parse('2026-12-14T11:00:00.000Z');
      const oldLogLine = '[2026-12-12T08:00:00.000Z] [INFO ] [engine ] stale entry\n';
      const freshLogLine = '[2026-12-14T10:30:00.000Z] [INFO ] [engine ] recent entry\n';
      await writeFile(path.join(logsDir, 'overnight-flight-recorder.log'), oldLogLine + freshLogLine, 'utf8');

      const oldFile = path.join(anomDir, 'old_anomaly.png');
      await writeFile(oldFile, Buffer.from('old-png'));
      const oldDate = new Date(nowMs - 48 * 3600 * 1000);
      await utimes(oldFile, oldDate, oldDate);

      const recorder = new OvernightFlightRecorder(logsDir);
      const pruned = await recorder.pruneOldLogs(24, nowMs);
      expect(pruned.deletedFiles).toBe(1);
      expect(pruned.trimmedLogLines).toBe(1);

      const remainingLog = await readFile(path.join(logsDir, 'overnight-flight-recorder.log'), 'utf8');
      expect(remainingLog).toContain('recent entry');
      expect(remainingLog).not.toContain('stale entry');

      await recorder.initialize();
      const fakePngBase64 = Buffer.from('PNG_FAKE_BYTES_'.repeat(12)).toString('base64');
      recorder.setActiveDriver({ takeScreenshot: async () => fakePngBase64 });
      recorder.setActiveProfileId('wexblood3');
      const savedPath = await recorder.captureErrorScreenshot({
        id: 'err-1',
        timestamp: '2026-12-14T11:00:00.000Z',
        level: 'error',
        source: 'engine',
        message: 'Sample publish error for screenshot test',
      });
      expect(savedPath).toBeTruthy();
      const errFiles = await readdir(path.join(logsDir, 'error-screenshots'));
      expect(errFiles.some(f => f.endsWith('.png'))).toBe(true);
      expect(errFiles.some(f => f.endsWith('.json'))).toBe(true);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('detects EN/ES/RU/EU ads and CTA buttons and NEVER classifies non-English reels or ads as P1/P2', () => {
    const spanishAdXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeWindow x="0" y="0" width="414" height="896" visible="true">
          <XCUIElementTypeCell name="sundial-viewer-video-cell" x="0" y="0" width="414" height="896" visible="true">
            <XCUIElementTypeStaticText name="Publicidad" label="Publicidad" x="16" y="680" width="100" height="20" visible="true" />
            <XCUIElementTypeStaticText name="Descarga el mejor juego de disparos best game play now" label="Descarga el mejor juego de disparos best game play now" x="16" y="720" width="320" height="40" visible="true" />
            <XCUIElementTypeButton name="Más información" label="Más información" x="16" y="770" width="300" height="36" visible="true" />
          </XCUIElementTypeCell>
        </XCUIElementTypeWindow>
      </XCUIElementTypeApplication>`;

    const englishCtaAdXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeWindow x="0" y="0" width="414" height="896" visible="true">
          <XCUIElementTypeCell name="sundial-viewer-video-cell" x="0" y="0" width="414" height="896" visible="true">
            <XCUIElementTypeStaticText name="Play this insane CS2 mobile game for free" label="Play this insane CS2 mobile game for free" x="16" y="710" width="320" height="40" visible="true" />
            <XCUIElementTypeButton name="ad-cta-button" label="Install now" x="16" y="770" width="300" height="36" visible="true" />
          </XCUIElementTypeCell>
        </XCUIElementTypeWindow>
      </XCUIElementTypeApplication>`;

    const spanishOrganicReelXml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeWindow x="0" y="0" width="414" height="896" visible="true">
          <XCUIElementTypeCell name="sundial-viewer-video-cell" x="0" y="0" width="414" height="896" visible="true">
            <XCUIElementTypeStaticText name="Buenos días, David. Mira este clip best game" label="Buenos días, David. Mira este clip best game" x="16" y="720" width="320" height="40" visible="true" />
          </XCUIElementTypeCell>
        </XCUIElementTypeWindow>
      </XCUIElementTypeApplication>`;

    const realEnglishCs2Xml = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeWindow x="0" y="0" width="414" height="896" visible="true">
          <XCUIElementTypeCell name="sundial-viewer-video-cell" x="0" y="0" width="414" height="896" visible="true">
            <XCUIElementTypeStaticText name="Watch this insane 1v4 AWP clutch on Faceit in CS2" label="Watch this insane 1v4 AWP clutch on Faceit in CS2" x="16" y="720" width="320" height="40" visible="true" />
          </XCUIElementTypeCell>
        </XCUIElementTypeWindow>
      </XCUIElementTypeApplication>`;

    expect(detectReelsAd(spanishAdXml).isAd).toBe(true);
    expect(inspectLocalReelPriority(spanishAdXml).tier).toBe('non-target');
    expect(inspectLocalReelPriority(spanishAdXml).reason).toBe('ad-detected');

    expect(detectReelsAd(englishCtaAdXml).isAd).toBe(true);
    expect(inspectLocalReelPriority(englishCtaAdXml).tier).toBe('non-target');

    expect(detectReelsAd(spanishOrganicReelXml).isAd).toBe(false);
    expect(inspectLocalReelPriority(spanishOrganicReelXml).tier).toBe('non-target');
    expect(inspectLocalReelPriority(spanishOrganicReelXml).language).toBe('other');

    expect(detectReelsAd(realEnglishCs2Xml).isAd).toBe(false);
    expect(inspectLocalReelPriority(realEnglishCs2Xml).tier).toBe('english-cs2');
    expect(inspectLocalReelPriority(realEnglishCs2Xml).language).toBe('en');
  });
});
