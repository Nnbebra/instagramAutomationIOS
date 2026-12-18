import { describe, expect, it, vi } from 'vitest';
import {
  classifyInstagramScreen,
  classifyInstagramScreenFromXml,
  dismissPartialModalSheet,
  BackstackTracker,
  healNavigationToReels,
} from './screen-classifier.js';
import { findForeignStoryTapPointFromXml } from './warmup/episodes/stories-episode.js';
import type { ScenarioContext } from './scenarios/context.js';
import { normalizeRunConfig } from './config.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';

function makeMockDriver(visibleSelectors: string[], ownProfileActive = false) {
  const visibleSet = new Set(visibleSelectors);
  return {
    $: vi.fn((sel: string) => {
      const isVisible = visibleSet.has(sel) || visibleSelectors.some(v => sel.includes(v) || v.includes(sel));
      return {
        isDisplayed: vi.fn().mockResolvedValue(isVisible),
        isExisting: vi.fn().mockResolvedValue(isVisible),
        isEnabled: vi.fn().mockResolvedValue(isVisible),
        getAttribute: vi.fn((attr: string) => {
          if (sel === instagramSelectors.tabs.profile && (attr === 'value' || attr === 'selected')) {
            return Promise.resolve(ownProfileActive ? '1' : '0');
          }
          if (sel === instagramSelectors.tabs.reels && (attr === 'value' || attr === 'selected')) {
            return Promise.resolve(visibleSet.has('reels-tab-selected') ? '1' : '0');
          }
          return Promise.resolve(null);
        }),
        click: vi.fn().mockResolvedValue(undefined),
      };
    }),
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
    runId: 'classifier-test-run',
    screenshotsDirectory: '',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: vi.fn(),
  } as unknown as ScenarioContext;
}

describe('classifyInstagramScreen', () => {
  it('correctly classifies reels-player when video cell is visible', async () => {
    const driver = makeMockDriver([instagramSelectors.reels.player]);
    const result = await classifyInstagramScreen(driver as any);
    expect(result.screen).toBe('reels-player');
    expect(result.confidence).toBeGreaterThan(0.9);
  });

  it('classifies camera-story screen when camera close button is exposed', async () => {
    const driver = makeMockDriver(['~camera-close-button']);
    const result = await classifyInstagramScreen(driver as any);
    expect(result.screen).toBe('camera-story');
  });

  it('classifies creator-profile when profile header is exposed', async () => {
    const driver = makeMockDriver([
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (label == "Сообщение" OR label == "Message" OR label CONTAINS[c] "публикац" OR label CONTAINS[c] "подписчик" OR label CONTAINS[c] "followers") AND visible == 1',
    ]);
    const result = await classifyInstagramScreen(driver as any);
    expect(result.screen).toBe('creator-profile');
  });

  it('classifies audio-page when audio track header is exposed', async () => {
    const driver = makeMockDriver([
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (label CONTAINS[c] "Аудиодорожка" OR label CONTAINS[c] "Оригинальная аудиодорожка" OR label CONTAINS[c] "Original audio" OR name CONTAINS[c] "audio_page" OR label CONTAINS[c] "Использовать аудио" OR label CONTAINS[c] "Use audio") AND visible == 1',
    ]);
    const result = await classifyInstagramScreen(driver as any);
    expect(result.screen).toBe('audio-page');
  });

  it('classifies system-dialog when an alert button is visible', async () => {
    const driver = makeMockDriver([
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Не сейчас" OR label == "Не сейчас" OR name == "Not Now" OR label == "Not Now" OR label CONTAINS[c] "Позже") AND visible == 1',
    ]);
    const result = await classifyInstagramScreen(driver as any);
    expect(result.screen).toBe('system-dialog');
  });

  it('classifies overlay-sheet when supershare or close is visible', async () => {
    const driver = makeMockDriver([instagramSelectors.reels.overlay.shareCell]);
    const result = await classifyInstagramScreen(driver as any);
    expect(result.screen).toBe('overlay-sheet');
  });
});

describe('healNavigationToReels', () => {
  it('returns immediately if already on reels-player', async () => {
    const driver = makeMockDriver([instagramSelectors.reels.player]);
    const context = makeContext(driver);
    const heal = await healNavigationToReels(context);
    expect(heal.recovered).toBe(true);
    expect(heal.methodUsed).toBe('already-on-reels');
    expect(heal.attempts).toBe(0);
  });

  it('heals from camera-story by clicking close-button', async () => {
    let callCount = 0;
    const driver = {
      $: vi.fn((sel: string) => {
        // First check: camera-story is active. After healing action, reels-player becomes active.
        const isCamera = callCount < 2 && (sel === '~camera-close-button' || (sel.includes('close-button') && sel.includes('camera')));
        const isReels = callCount >= 2 && sel === instagramSelectors.reels.player;
        return {
          isDisplayed: vi.fn().mockResolvedValue(isCamera || isReels),
          isExisting: vi.fn().mockResolvedValue(isCamera || isReels),
          isEnabled: vi.fn().mockResolvedValue(isCamera || isReels),
          getAttribute: vi.fn().mockResolvedValue(null),
          click: vi.fn().mockImplementation(() => {
            callCount += 2;
            return Promise.resolve();
          }),
        };
      }),
      performActions: vi.fn().mockResolvedValue(undefined),
      releaseActions: vi.fn().mockResolvedValue(undefined),
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
      executeScript: vi.fn().mockResolvedValue(undefined),
    };
    const context = makeContext(driver);
    const heal = await healNavigationToReels(context);
    expect(heal.recovered).toBe(true);
    expect(heal.fromScreen).toBe('camera-story');
  });
});

describe('classifyInstagramScreenFromXml', () => {
  it('identifies springboard desktop from XML', () => {
    const xml = `<XCUIElementTypeApplication type="XCUIElementTypeApplication" name="SpringBoard" label="SpringBoard" />`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('springboard');
    expect(res.confidence).toBeGreaterThan(0.9);
  });

  it('identifies system-dialog alert from XML', () => {
    const xml = `<XCUIElementTypeAlert title="Разрешить доступ к фото?"><XCUIElementTypeButton name="Не сейчас" /></XCUIElementTypeAlert>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('system-dialog');
  });

  it('identifies overlay-sheet comments from XML', () => {
    const xml = `<XCUIElementTypeSheet name="comment_sheet"><XCUIElementTypeButton name="dismiss_button" label="Закрыть" /></XCUIElementTypeSheet>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('overlay-sheet');
  });

  it('identifies camera-story from XML', () => {
    const xml = `<XCUIElementTypeApplication><XCUIElementTypeButton name="camera-close-button" /><XCUIElementTypeButton name="capture-button" /></XCUIElementTypeApplication>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('camera-story');
  });

  it('identifies in-app-browser from XML', () => {
    const xml = `<XCUIElementTypeApplication><XCUIElementTypeButton name="Done" label="Done" /><XCUIElementTypeButton name="Open in Safari" /></XCUIElementTypeApplication>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('in-app-browser');
  });

  it('identifies creator-profile from XML', () => {
    const xml = `<XCUIElementTypeApplication><XCUIElementTypeButton name="user-profile-header" /><XCUIElementTypeStaticText label="1,234 подписчиков" /></XCUIElementTypeApplication>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('creator-profile');
  });

  it('identifies direct-inbox from XML', () => {
    const xml = `<XCUIElementTypeApplication><XCUIElementTypeNavigationBar name="Сообщения" /><XCUIElementTypeButton name="new-message-button" /></XCUIElementTypeApplication>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('direct-inbox');
  });

  it('identifies explore-grid from XML', () => {
    const xml = `<XCUIElementTypeApplication><XCUIElementTypeSearchField name="Поиск" /><XCUIElementTypeNavigationBar name="explore" /></XCUIElementTypeApplication>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('explore-grid');
  });

  it('identifies reels-player from XML', () => {
    const xml = `<XCUIElementTypeApplication><XCUIElementTypeCell name="sundial-viewer-video-cell"><XCUIElementTypeButton name="like-button" /><XCUIElementTypeButton name="comment-button" /></XCUIElementTypeCell></XCUIElementTypeApplication>`;
    const res = classifyInstagramScreenFromXml(xml);
    expect(res.screen).toBe('reels-player');
    expect(res.confidence).toBeGreaterThan(0.95);
  });

  it('identifies reels-player when value="1" precedes name="reels-tab" and does not misclassify bare tabbar as home-feed', () => {
    const reelsTabXml = `<XCUIElementTypeApplication><XCUIElementTypeButton value="1" name="reels-tab" /><XCUIElementTypeButton value="0" name="mainfeed-tab" /></XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(reelsTabXml).screen).toBe('reels-player');

    const bareTabbarXml = `<XCUIElementTypeApplication><XCUIElementTypeButton value="0" name="mainfeed-tab" /><XCUIElementTypeButton value="0" name="profile-tab" /></XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(bareTabbarXml).screen).toBe('unknown');
  });

  it('identifies overlay-sheet for ig-partial-modal-sheet-view-controller-content and system-dialog for Remind me later', () => {
    const partialModalXml = `<XCUIElementTypeApplication><XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" /></XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(partialModalXml).screen).toBe('overlay-sheet');

    const remindLaterXml = `<XCUIElementTypeApplication><XCUIElementTypeButton name="Remind me later" label="Remind me later" visible="true" /></XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(remindLaterXml).screen).toBe('system-dialog');
  });

  it('classifies scrolled Explore grid as explore-grid instead of home-feed or unknown', () => {
    const scrolledExploreXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeCell name="media-discovery-cell" label="Video by minn.fps" visible="true"/>
      <XCUIElementTypeButton name="mainfeed-tab" label="Main feed" value="" visible="true"/>
      <XCUIElementTypeButton name="explore-tab" label="Explore" value="1" visible="true"/>
    </XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(scrolledExploreXml).screen).toBe('explore-grid');
  });

  it('classifies real iOS 15 activity-feed Notifications and feed-item-header Home Feed from XML', () => {
    const notifXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeButton name="user-switch-title-button" label="wexblood67" visible="true"/>
      <XCUIElementTypeCollectionView name="activity-feed" visible="true"/>
      <XCUIElementTypeCell name="activity-story-item" visible="true"/>
    </XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(notifXml).screen).toBe('notifications');

    const homeXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeCell name="media-cell" visible="true"/>
      <XCUIElementTypeButton name="feed-item-header-user-button" label="misremembered.exe" visible="true"/>
      <XCUIElementTypeButton name="mainfeed-tab" label="Main feed" value="1" visible="true"/>
    </XCUIElementTypeApplication>`;
    expect(classifyInstagramScreenFromXml(homeXml).screen).toBe('home-feed');
  });
});

describe('BackstackTracker', () => {
  it('tracks screen depth and loop detection', () => {
    const tracker = new BackstackTracker();
    tracker.record('reels-player');
    expect(tracker.getDepth()).toBe(0);

    tracker.record('creator-profile');
    expect(tracker.getDepth()).toBe(1);

    tracker.record('in-app-browser');
    expect(tracker.getDepth()).toBe(2);

    expect(tracker.isLooping('in-app-browser')).toBe(false);
    tracker.record('in-app-browser');
    expect(tracker.isLooping('in-app-browser', 2)).toBe(true);

    tracker.clear();
    expect(tracker.getDepth()).toBe(0);
  });
});

describe('dismissPartialModalSheet & findForeignStoryTapPointFromXml (iPhone 7 Plus & 11 Pro Max)', () => {
  it('dismisses half-height Likes and views sheet by tapping backdrop above sheet (y < 220) instead of list rows', async () => {
    const likesHalfSheetXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="220" width="414" height="916"/>
      <XCUIElementTypeButton name="Button" label="Dismiss" visible="true" x="190" y="235" width="34" height="3"/>
      <XCUIElementTypeStaticText name="Likes and views" label="Likes and views" visible="true" x="146" y="260" width="122" height="20"/>
    </XCUIElementTypeApplication>`;
    const cleanReelsXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="736"/>
    </XCUIElementTypeApplication>`;

    let calls = 0;
    const pointerMoves: Array<{ x: number; y: number }> = [];
    const driver = {
      getPageSource: vi.fn(async () => (calls++ === 0 ? likesHalfSheetXml : cleanReelsXml)),
      performActions: vi.fn(async (actions: Array<{ actions: Array<{ type: string; x?: number; y?: number }> }>) => {
        for (const seq of actions) {
          for (const a of seq.actions) {
            if (a.type === 'pointerMove' && typeof a.x === 'number' && typeof a.y === 'number') {
              pointerMoves.push({ x: a.x, y: a.y });
            }
          }
        }
      }),
      releaseActions: vi.fn().mockResolvedValue(undefined),
    } as any;

    const dismissed = await dismissPartialModalSheet(driver, 414, 736);
    expect(dismissed).toBe(true);
    expect(pointerMoves.length).toBeGreaterThan(0);
    // Backdrop tap sits cleanly above sheetTopY=220 (never inside the follow-list at y >= 291)
    expect(pointerMoves[0]!.y).toBeLessThan(200);
    expect(pointerMoves[0]!.y).toBeGreaterThanOrEqual(44);
  });

  it.each([736, 896])('dismisses full-height Saved via half-sheet and backdrop at height %i', async (height) => {
    const halfTop = Math.round(height * 0.46);
    const fullSavedXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="20" width="414" height="1116"/>
      <XCUIElementTypeButton name="Button" label="Dismiss" visible="true" x="190" y="35" width="34" height="2"/>
      <XCUIElementTypeStaticText name="Collect the posts you love" label="Collect the posts you love" visible="true" x="32" y="252" width="311" height="32"/>
    </XCUIElementTypeApplication>`;
    const halfSavedXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="${halfTop}" width="414" height="${height - halfTop}"/>
      <XCUIElementTypeButton name="Button" label="Dismiss" visible="true" x="190" y="${halfTop + 15}" width="34" height="2"/>
    </XCUIElementTypeApplication>`;
    const cleanXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="${height}"/>
    </XCUIElementTypeApplication>`;

    let step = 0;
    const moves: Array<{ x: number; y: number }> = [];
    const driver = {
      getPageSource: vi.fn(async () => {
        if (step === 0) { step++; return fullSavedXml; }
        if (step === 1) { step++; return halfSavedXml; }
        return cleanXml;
      }),
      performActions: vi.fn(async (actions: Array<{ actions: Array<{ type: string; x?: number; y?: number }> }>) => {
        for (const seq of actions) {
          for (const a of seq.actions) {
            if (a.type === 'pointerMove' && typeof a.x === 'number' && typeof a.y === 'number') {
              moves.push({ x: a.x, y: a.y });
            }
          }
        }
      }),
      releaseActions: vi.fn().mockResolvedValue(undefined),
    } as any;

    const dismissed = await dismissPartialModalSheet(driver, 414, height);
    expect(dismissed).toBe(true);
    // Step 1 dragged from top handle (~38px) down to ~677px; Step 2 tapped backdrop (~163px < 340px)
    expect(moves[0]!.y).toBeLessThan(60);
    expect(moves[1]!.y).toBeGreaterThan(height * 0.80);
    expect(moves[2]!.y).toBeGreaterThanOrEqual(44);
    expect(moves[2]!.y).toBeLessThan(halfTop);
  });

  it('findForeignStoryTapPointFromXml returns null on scrolled Home without story tray and skips Your story when tray is visible', () => {
    const scrolledHomeXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeCell name="media-cell" visible="true" x="0" y="258" width="414" height="277"/>
      <XCUIElementTypeButton name="feed-item-header-user-button" label="mousesports" visible="true" x="52" y="222" width="291" height="19"/>
    </XCUIElementTypeApplication>`;
    expect(findForeignStoryTapPointFromXml(scrolledHomeXml, 414, 736)).toBeNull();

    const topHomeXml = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeCell name="story-tray-cell-0" label="Your story" visible="true" x="8" y="88" width="84" height="92"/>
      <XCUIElementTypeCell name="story-tray-cell-1" label="eslcs's story" visible="true" x="102" y="88" width="84" height="92"/>
      <XCUIElementTypeCell name="story-tray-cell-2" label="faceit's story" visible="true" x="196" y="88" width="84" height="92"/>
    </XCUIElementTypeApplication>`;
    const point = findForeignStoryTapPointFromXml(topHomeXml, 414, 736);
    expect(point).toEqual({ x: 144, y: 134 });
  });
});

