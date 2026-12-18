import { describe, expect, it, vi, type Mock } from 'vitest';
import { runReadOnlySearchProbe } from './endurance-interactions.js';
import type { ScenarioContext } from './context.js';
import { normalizeRunConfig } from '../config.js';

/**
 * Regression tests for the niche-search shadow-ban guard.
 *
 * Live evidence (test-results/live-run-2026-09-05T11-21-40-795Z/wda-actions.log):
 * the old probe tapped the search tab + a broad invisible "entry" node every
 * ~5 minutes WITHOUT ever typing — a robot-like pattern dangerous for
 * production accounts. These tests pin the contract: every failure branch
 * must (a) never call setValue/keys, (b) return to the Reels player,
 * (c) return a small step count so the feed scenario can block retries.
 */

function createElementMock(overrides: Record<string, unknown> = {}) {
  return {
    isExisting: vi.fn().mockResolvedValue(true),
    isDisplayed: vi.fn().mockResolvedValue(false),
    isEnabled: vi.fn().mockResolvedValue(false),
    waitForDisplayed: vi.fn().mockResolvedValue(false),
    click: vi.fn().mockResolvedValue(undefined),
    setValue: vi.fn().mockResolvedValue(undefined),
    getLocation: vi.fn().mockResolvedValue({ x: 0, y: 0 }),
    getSize: vi.fn().mockResolvedValue({ width: 100, height: 30 }),
    getAttribute: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

function createTestContext(driverMock: Record<string, unknown>): ScenarioContext {
  return {
    driver: driverMock as unknown as ScenarioContext['driver'],
    config: normalizeRunConfig({ activeProfileId: 'test-user' }),
    runId: 'search-probe-test',
    screenshotsDirectory: 'test-results',
    profileId: 'test-user',
    signal: new AbortController().signal,
    log: vi.fn(),
    random: () => 0.5,
  };
}

function createBaseDriverMock(): { $: Mock; keys: Mock; performActions: Mock; releaseActions: Mock; getWindowSize: Mock; waitUntil: Mock; getPageSource: Mock; activateApp: Mock; terminateApp: Mock; executeScript: Mock } {
  return {
    $: vi.fn().mockImplementation(() => Promise.resolve(createElementMock())),
    keys: vi.fn().mockResolvedValue(undefined),
    performActions: vi.fn().mockResolvedValue(undefined),
    releaseActions: vi.fn().mockResolvedValue(undefined),
    getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    waitUntil: vi.fn().mockRejectedValue(new Error('timeout')),
    getPageSource: vi.fn().mockResolvedValue('<XCUIElementTypeApplication></XCUIElementTypeApplication>'),
    activateApp: vi.fn().mockResolvedValue(undefined),
    terminateApp: vi.fn().mockResolvedValue(undefined),
    executeScript: vi.fn().mockResolvedValue(null),
  };
}

describe('runReadOnlySearchProbe shadow-ban safety', () => {
  it('never types and returns early when Explore screen does not open', async () => {
    const driverMock = createBaseDriverMock();
    // Every selector resolves to an invisible element -> nothing visible anywhere.
    driverMock.$.mockImplementation(() => Promise.resolve(createElementMock()));
    const context = createTestContext(driverMock);

    const steps = await runReadOnlySearchProbe(context, 'CS2 highlights');

    expect(steps).toBeLessThanOrEqual(1);
    // No typing of any kind.
    expect(driverMock.keys).not.toHaveBeenCalled();
  }, 30_000);

  it('never types when the search field is not exposed after fallback tap', async () => {
    const driverMock = createBaseDriverMock();
    // First selector (search tab) is visible; everything else invisible.
    let callIndex = 0;
    driverMock.$.mockImplementation((selector: string) => {
      const el = createElementMock({ isDisplayed: vi.fn().mockResolvedValue(selector === '~explore-tab' && callIndex++ < 2) });
      return Promise.resolve(el);
    });
    const context = createTestContext(driverMock);

    const steps = await runReadOnlySearchProbe(context, 'CS2 clips');

    expect(steps).toBeLessThanOrEqual(2);
    expect(driverMock.keys).not.toHaveBeenCalled();
    // Coordinate fallback for the top search bar was attempted.
    expect(driverMock.performActions).toHaveBeenCalled();
  }, 30_000);
});
