import { describe, expect, it, vi } from 'vitest';
import {
  screenKindToSurface,
  exitStoriesViewer,
  getCurrentSurface,
  goTo,
  ensureSurface,
  recoverToKnown,
} from './surface-navigator.js';
import { remainingReelViewMs } from './episodes/reels-episode.js';
import { findForeignStoryTapPointFromXml } from './episodes/stories-episode.js';
import { getCachedPageSource, waitForWarmupDwell } from '../scenarios/context.js';
import { parseXmlNodes } from '../dom/fast-xml-index.js';
import { performVerifiedReelsSwipe } from '../scenarios/reels-swipe.js';
import type { ScenarioContext } from '../scenarios/context.js';
import { normalizeRunConfig } from '../config.js';
import { instagramSelectors } from '../scenarios/instagram-selectors.js';

function makeMockDriver(visibleSelectors: string[] = [], pageSource = '') {
  const visibleSet = new Set(visibleSelectors);
  return {
    $: vi.fn((sel: string) => {
      const isVisible =
        visibleSet.has(sel) ||
        visibleSelectors.some(v => sel.includes(v) || v.includes(sel));
      return {
        isDisplayed: vi.fn().mockResolvedValue(isVisible),
        isExisting: vi.fn().mockResolvedValue(isVisible),
        isEnabled: vi.fn().mockResolvedValue(isVisible),
        getAttribute: vi.fn((attr: string) => {
          if (sel === instagramSelectors.tabs.profile && attr === 'value') {
            return Promise.resolve(visibleSet.has('profile-tab-selected') ? '1' : '0');
          }
          return Promise.resolve(null);
        }),
        click: vi.fn().mockResolvedValue(undefined),
      };
    }),
    getPageSource: vi.fn().mockResolvedValue(pageSource),
    performActions: vi.fn().mockResolvedValue(undefined),
    releaseActions: vi.fn().mockResolvedValue(undefined),
    getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    executeScript: vi.fn().mockResolvedValue(undefined),
  };
}

function makeContext(driver: any): ScenarioContext {
  return {
    driver,
    config: normalizeRunConfig({ activeProfileId: 'test-account' }),
    runId: 'nav-test-run',
    screenshotsDirectory: '',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: vi.fn(),
  } as unknown as ScenarioContext;
}

describe.each([736, 896])('Stories and Reels at 414×%i', height => {
  const size = { width: 414, height };
  const story = `<XCUIElementTypeApplication><XCUIElementTypeOther name="story-viewer" visible="true"/>
    <XCUIElementTypeButton name="story-close-button" visible="true" x="380" y="23" width="30" height="30"/>
    <XCUIElementTypeKeyboard visible="true" x="0" y="${Math.round(height * 0.69)}" width="414" height="220"/>
    </XCUIElementTypeApplication>`;
  const home = '<XCUIElementTypeApplication><XCUIElementTypeButton name="mainfeed-tab" value="1" visible="true"/></XCUIElementTypeApplication>';
  const player = '<XCUIElementTypeApplication><XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true"/></XCUIElementTypeApplication>';
  const saved = player.replace('</XCUIElementTypeApplication>',
    '<XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true"/></XCUIElementTypeApplication>');

  it('uses one snapshot on each side of the tab gesture, even with a slow driver', async () => {
    vi.stubEnv('VITEST', 'false');
    vi.useFakeTimers();
    try {
      const y = height === 736 ? 688 : 811;
      const before = player.replace('</XCUIElementTypeApplication>',
        `<XCUIElementTypeButton name="mainfeed-tab" visible="true" x="0" y="${y}" width="82" height="48"/></XCUIElementTypeApplication>`);
      const driver = makeMockDriver([instagramSelectors.tabs.home]);
      driver.getWindowSize.mockResolvedValue(size);
      driver.getPageSource.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 900));
        return driver.performActions.mock.calls.length ? home : before;
      });
      const ctx = makeContext(driver);
      const pending = goTo(ctx, 'home');
      await vi.advanceTimersByTimeAsync(2100);
      expect(await pending).toMatchObject({ success: true, methodUsed: 'verified_xml_tab', durationMs: 2100 });
      expect(await getCachedPageSource(ctx.driver)).toBe(home);
      expect(driver.getPageSource).toHaveBeenCalledTimes(2);
      expect(driver.$).not.toHaveBeenCalled();
      expect(driver.performActions).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ actions: expect.arrayContaining([expect.objectContaining({ x: 41, y: y + 24 })]) }),
      ]);
    } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
  });

  it('varies visible tray choices without selecting self or a post', () => {
    const xml = ['Your story', 'story-ring-a', 'story-ring-b', 'feed-post'].map((name, idx) =>
      `<XCUIElementTypeButton name="${name}" x="${idx * 90}" y="90" width="70" height="70" visible="true"/>`).join('');
    expect(findForeignStoryTapPointFromXml(xml, 414, height, () => 0)?.x).toBe(125);
    expect(findForeignStoryTapPointFromXml(xml, 414, height, () => 0.99)?.x).toBe(215);
    parseXmlNodes(xml)[0]!.name = 'mutated';
    expect(parseXmlNodes(xml)[0]?.name).toBe('Your story');
  });

  it('overlaps analysis with planned dwell and never credits the WDA wait', async () => {
    vi.stubEnv('VITEST', 'false');
    vi.useFakeTimers();
    try {
      const ctx = makeContext(makeMockDriver());
      ctx.onWarmupDwell = vi.fn().mockResolvedValue(undefined);
      const frame = Date.now();
      await vi.advanceTimersByTimeAsync(180);
      const view = remainingReelViewMs(2000, 1200);
      const pending = waitForWarmupDwell(ctx, view, Infinity, false, frame);
      await vi.advanceTimersByTimeAsync(620);
      expect(await pending).toBe(true);
      expect(ctx.onWarmupDwell).toHaveBeenCalledExactlyOnceWith(800);
      expect(remainingReelViewMs(1000, 4000)).toBe(500);
      expect(remainingReelViewMs(2000, 6000)).toBe(2000);
    } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
  });

  it('closes the Story via its header with reply keyboard visible and verifies the exit', async () => {
    vi.useFakeTimers();
    try {
      const driver = makeMockDriver([], home);
      driver.getPageSource.mockResolvedValueOnce(story);
      const pending = exitStoriesViewer(makeContext(driver), size);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe(true);
      expect(driver.performActions).toHaveBeenCalledTimes(1);
      expect(driver.performActions).toHaveBeenCalledWith(expect.arrayContaining([
        expect.objectContaining({ actions: expect.arrayContaining([expect.objectContaining({ x: 395, y: 38 })]) }),
      ]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not tap a navigation tab when the Story and its keyboard remain open', async () => {
    vi.useFakeTimers();
    try {
      const driver = makeMockDriver([instagramSelectors.tabs.home], story);
      driver.getWindowSize.mockResolvedValue(size);
      const pending = goTo(makeContext(driver), 'home', 'stories-viewer');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await pending).toMatchObject({ success: false, methodUsed: 'stories_exit_unverified' });
      expect(driver.$).not.toHaveBeenCalledWith(instagramSelectors.tabs.home);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not swipe when Saved is over the player', async () => {
    const driver = makeMockDriver([], saved);
    driver.getWindowSize.mockResolvedValue(size);
    const result = await performVerifiedReelsSwipe(makeContext(driver), 'saved', 2, saved);
    expect(result).toMatchObject({ playerAvailable: false, attempts: 0 });
    expect(driver.performActions).not.toHaveBeenCalled();
  });

  it('rejects a changed XML fingerprint when the swipe landed under a sheet', async () => {
    const baseDriver = makeMockDriver([], saved);
    baseDriver.getWindowSize.mockResolvedValue(size);
    const driver = { ...baseDriver, waitUntil: vi.fn(async (probe: () => Promise<boolean>) => {
      if (!await probe()) throw new Error('waitUntil condition timed out');
    }) };
    const context = makeContext(driver);
    const result = await performVerifiedReelsSwipe(context, 'saved-after-swipe', 2, player);
    expect(result).toMatchObject({ playerAvailable: false, attempts: 1 });
    expect(driver.performActions).toHaveBeenCalledTimes(1);
    expect(driver.getPageSource).toHaveBeenCalledTimes(1);
    expect(context.log).not.toHaveBeenCalledWith('info', expect.stringContaining('Reels transition confirmed'));
  });
});

describe('surface-navigator', () => {
  describe('screenKindToSurface', () => {
    it('maps screen kinds correctly', () => {
      expect(screenKindToSurface('reels-player')).toBe('reels');
      expect(screenKindToSurface('home-feed')).toBe('home');
      expect(screenKindToSurface('stories-viewer')).toBe('stories-viewer');
      expect(screenKindToSurface('explore-grid')).toBe('explore');
      expect(screenKindToSurface('creator-profile', false)).toBe('profile-other');
      expect(screenKindToSurface('creator-profile', true)).toBe('profile-self');
      expect(screenKindToSurface('notifications')).toBe('notifications');
      expect(screenKindToSurface('post-detail')).toBe('post-detail');
      expect(screenKindToSurface('system-dialog')).toBe('unknown');
    });
  });

  describe('getCurrentSurface', () => {
    it('detects reels surface from DOM snapshot', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeCell name="sundial-viewer-video-cell"/>');
      const ctx = makeContext(driver);
      const surface = await getCurrentSurface(ctx);
      expect(surface).toBe('reels');
    });

    it('detects home surface from DOM snapshot', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeButton name="mainfeed-tab" value="1"/>');
      const ctx = makeContext(driver);
      const surface = await getCurrentSurface(ctx);
      expect(surface).toBe('home');
    });

    it('detects explore surface from DOM snapshot', async () => {
      const driver = makeMockDriver([], '<?xml version="1.0"?><XCUIElementTypeSearchField name="Search" visible="true"/>');
      const ctx = makeContext(driver);
      const surface = await getCurrentSurface(ctx);
      expect(surface).toBe('explore');
    });
  });

  describe('goTo', () => {
    it('refuses coordinate navigation when screen geometry is invalid', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeCell name="sundial-viewer-video-cell"/>');
      driver.getWindowSize.mockResolvedValue({ width: 0, height: 0 });
      const ctx = makeContext(driver);
      const result = await goTo(ctx, 'home');
      expect(result.success).toBe(false);
      expect(result.methodUsed).toBe('invalid_geometry');
      expect(driver.performActions).not.toHaveBeenCalled();
    });

    it('returns immediately if already on target surface', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeCell name="sundial-viewer-video-cell"/>');
      const ctx = makeContext(driver);
      const result = await goTo(ctx, 'reels');
      expect(result.success).toBe(true);
      expect(result.methodUsed).toBe('already_on_surface');
    });

    it('navigates to home when on reels', async () => {
      const driver = makeMockDriver(
        [
          instagramSelectors.tabs.home,
          '~mainfeed-tab',
        ],
        '<XCUIElementTypeButton name="mainfeed-tab" value="1"/>',
      );
      const ctx = makeContext(driver);
      const result = await goTo(ctx, 'home');
      expect(result.success).toBe(true);
      expect(result.targetSurface).toBe('home');
    });

    it('navigates to explore via search tab', async () => {
      const driver = makeMockDriver(
        [
          instagramSelectors.tabs.search,
          '~explore-tab',
          '-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1',
        ],
        '<XCUIElementTypeSearchField name="explore-screen"/>',
      );
      const ctx = makeContext(driver);
      const result = await goTo(ctx, 'explore');
      expect(result.success).toBe(true);
    });

    it('unwinds a pushed creator-profile view via back button before tapping home tab', async () => {
      let unwound = false;
      const driver = {
        $: vi.fn((sel: string) => {
          const isBack = sel === '~back-button' && !unwound;
          const isHomeTab = sel === instagramSelectors.tabs.home && unwound;
          const isTab = isHomeTab;
          return {
            isDisplayed: vi.fn().mockResolvedValue(isBack || isHomeTab),
            isExisting: vi.fn().mockResolvedValue(isBack || isHomeTab),
            isEnabled: vi.fn().mockResolvedValue(isBack || isHomeTab),
            getAttribute: vi.fn().mockResolvedValue('0'),
            click: vi.fn().mockImplementation(async () => {
              if (isBack) unwound = true;
            }),
          };
        }),
        getPageSource: vi.fn().mockImplementation(async () =>
          unwound
            ? '<XCUIElementTypeButton name="mainfeed-tab" value="1"/>'
            : '<XCUIElementTypeButton name="user-profile-header"/><XCUIElementTypeStaticText label="100 followers"/>',
        ),
        performActions: vi.fn().mockResolvedValue(undefined),
        releaseActions: vi.fn().mockResolvedValue(undefined),
        getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 896 }),
        executeScript: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = makeContext(driver);
      const result = await goTo(ctx, 'home');
      expect(unwound).toBe(true);
      expect(result.success).toBe(true);
    });

    it('refuses blind bottom-corner coordinate tap when TabBar buttons are absent', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeNavigationBar name="Discover people"/>');
      const ctx = makeContext(driver);
      const result = await goTo(ctx, 'home');
      expect(result.success).toBe(false);
      expect(driver.performActions).not.toHaveBeenCalled();
    });
  });

  describe('ensureSurface', () => {
    it('returns true if surface is already active', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeCell name="sundial-viewer-video-cell"/>');
      const ctx = makeContext(driver);
      const ok = await ensureSurface(ctx, 'reels');
      expect(ok).toBe(true);
    });
  });

  describe('recoverToKnown', () => {
    it('returns existing surface if already stable', async () => {
      const driver = makeMockDriver([], '<XCUIElementTypeCell name="sundial-viewer-video-cell"/>');
      const ctx = makeContext(driver);
      const surface = await recoverToKnown(ctx);
      expect(surface).toBe('reels');
    });
  });
});
