import { describe, expect, it, vi } from 'vitest';
import { normalizeRunConfig } from '../config.js';
import { instagramSelectors } from './instagram-selectors.js';
import {
  dismissReelsOverlay,
  enterReelsPlayer,
} from './reels-state-machine.js';
import type { ScenarioContext } from './context.js';

interface FakeState {
  overlayOpen: boolean;
  reelsSelected: boolean;
  playerVisible: boolean;
  clicks: string[];
}

function createContext(state: FakeState): ScenarioContext {
  const visible = (selector: string): boolean => {
    if (selector === instagramSelectors.reels.overlay.close) return state.overlayOpen;
    if (selector === instagramSelectors.reels.overlay.shareCell) return state.overlayOpen;
    if (selector === instagramSelectors.tabs.reels) return !state.overlayOpen;
    if (selector === instagramSelectors.reels.player) {
      return state.playerVisible && !state.overlayOpen;
    }
    return false;
  };

  const driver = {
    $: vi.fn(async (selector: string) => ({
      isExisting: async () => visible(selector),
      isDisplayed: async () => visible(selector),
      waitForDisplayed: async () => {
        if (!visible(selector)) throw new Error(`not displayed: ${selector}`);
      },
      getAttribute: async (attribute: string) => {
        if (selector !== instagramSelectors.tabs.reels) return null;
        if (attribute === 'value') return state.reelsSelected ? '1' : null;
        if (attribute === 'selected') return state.reelsSelected ? 'true' : 'false';
        return null;
      },
      click: async () => {
        state.clicks.push(selector);
        if (selector === instagramSelectors.reels.overlay.close) {
          state.overlayOpen = false;
          state.playerVisible = true;
        }
        if (selector === instagramSelectors.tabs.reels) {
          state.reelsSelected = true;
          state.playerVisible = true;
        }
      },
    })),
    executeScript: vi.fn(async () => null),
    waitUntil: vi.fn(async (condition: () => Promise<boolean>) => {
      if (!(await condition())) throw new Error('condition was not met');
    }),
  };

  return {
    driver: driver as unknown as ScenarioContext['driver'],
    config: normalizeRunConfig(null),
    runId: 'reels-test',
    screenshotsDirectory: 'C:\\test-results\\screenshots',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: vi.fn(),
  };
}

describe('Reels state machine', () => {
  it('dismisses a stale overlay before explicitly selecting reels-tab', async () => {
    const state: FakeState = {
      overlayOpen: true,
      reelsSelected: false,
      playerVisible: false,
      clicks: [],
    };

    await enterReelsPlayer(createContext(state));

    expect(state.clicks).toEqual([
      instagramSelectors.reels.overlay.close,
      instagramSelectors.tabs.reels,
    ]);
    expect(state.reelsSelected).toBe(true);
    expect(state.playerVisible).toBe(true);
  });

  it('closes a confirmed comment sheet through the observed safe backdrop', async () => {
    let open = true;
    const sheet = `<XCUIElementTypeApplication>
      <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="358" width="414" height="938"/>
      <XCUIElementTypeTextView label="Add a comment" visible="true" x="30" y="750" width="300" height="45"/>
    </XCUIElementTypeApplication>`;
    const driver = {
      $: vi.fn(async (selector: string) => ({ isDisplayed: async () => open && selector === instagramSelectors.reels.overlay.partialModal })),
      getPageSource: vi.fn(async () => open ? sheet : '<XCUIElementTypeApplication/>'),
      getWindowSize: vi.fn(async () => ({ width: 414, height: 896 })),
      performActions: vi.fn(async (actions: Array<{ id: string }>) => {
        if (actions[0]?.id === 'dismiss-confirmed-reels-backdrop') open = false;
      }),
      releaseActions: vi.fn(async () => {}),
      waitUntil: vi.fn(async (condition: () => Promise<boolean>) => { if (!(await condition())) throw Error('still open'); }),
    };
    const context = { driver, config: normalizeRunConfig(null), signal: new AbortController().signal, log: vi.fn() } as unknown as ScenarioContext;
    expect(await dismissReelsOverlay(context, false)).toBe(true);
    expect(open).toBe(false);
    expect(driver.performActions).toHaveBeenCalledOnce();
  });

  it('reports failure when an identified overlay remains open', async () => {
    const state: FakeState = { overlayOpen: true, reelsSelected: false, playerVisible: false, clicks: [] };
    const context = createContext(state);
    (context.driver.$ as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (selector: string) => ({
      isDisplayed: async () => selector === instagramSelectors.reels.overlay.close,
      isExisting: async () => selector === instagramSelectors.reels.overlay.close,
      click: async () => {},
    }));
    expect(await dismissReelsOverlay(context, false)).toBe(false);
  });

  it('waits for the share overlay to disappear before returning to Reels', async () => {
    const state: FakeState = {
      overlayOpen: true,
      reelsSelected: true,
      playerVisible: true,
      clicks: [],
    };

    const dismissed = await dismissReelsOverlay(createContext(state));

    expect(dismissed).toBe(true);
    expect(state.overlayOpen).toBe(false);
    expect(state.clicks).toEqual([instagramSelectors.reels.overlay.close]);
  });
});
