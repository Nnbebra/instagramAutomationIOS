import { describe, expect, it, vi } from 'vitest';
import { assertScreen } from './screen-assert.js';
import type { ScenarioContext } from './scenarios/context.js';
import { normalizeRunConfig } from './config.js';

/**
 * Unit pins for the screen-assert layer (methodology 2026-09-10).
 * XML layer: positive probes must pass, foreign-screen elements must fail.
 */

function makeElement(displayed: boolean) {
  return {
    isDisplayed: vi.fn().mockResolvedValue(displayed),
  };
}

function makeContext(xml: string, displayedSelector: string | null) {
  const driver = {
    $: vi.fn((selector: string) => Promise.resolve(makeElement(selector === displayedSelector))),
    getPageSource: vi.fn().mockResolvedValue(xml),
    performActions: vi.fn().mockResolvedValue(undefined),
    releaseActions: vi.fn().mockResolvedValue(undefined),
    getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
  };
  const context = {
    driver,
    config: normalizeRunConfig({ activeProfileId: 'test-user' }),
    runId: 'screen-assert-test',
    screenshotsDirectory: '',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: vi.fn(),
  } as unknown as ScenarioContext;
  return { context, driver };
}

const PLAYER_XML = `<XCUIElementTypeApplication>
  <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true"></XCUIElementTypeCell>
  <XCUIElementTypeButton name="like-button" visible="true"></XCUIElementTypeButton>
</XCUIElementTypeApplication>`;

describe('assertScreen (XML layer)', () => {
  it('passes when the reels player anchor is visible', async () => {
    const { context } = makeContext(PLAYER_XML, '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1');
    const result = await assertScreen(context, 'reels-player');
    expect(result.passed).toBe(true);
    expect(result.via).toBe('xml-positive');
  });

  it('accepts the visible player when the ordinary profile tab is also visible', async () => {
    const { context, driver } = makeContext(PLAYER_XML, null);
    (driver.$ as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (selector: string) => makeElement(
      selector.includes('sundial-viewer-video-cell') || selector.includes('name == "profile-tab"')));
    expect((await assertScreen(context, 'reels-player')).passed).toBe(true);
  });

  it('rejects a visible modal even if the underlying player remains visible', async () => {
    const withModal = PLAYER_XML.replace('</XCUIElementTypeApplication>',
      '<XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true"/></XCUIElementTypeApplication>');
    const { context } = makeContext(withModal, null);
    expect((await assertScreen(context, 'reels-player')).passed).toBe(false);
  });

  it('does not mistake an isolated like button for a Reels player', async () => {
    const likeSelector = '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "like-button" OR name == "comment-button") AND visible == 1';
    const { context } = makeContext('<XCUIElementTypeButton name="like-button" visible="true"/>', likeSelector);
    expect((await assertScreen(context, 'reels-player')).passed).toBe(false);
  });

  it('fails on a foreign profile screen (no player anchor)', async () => {
    const { context } = makeContext(
      '<XCUIElementTypeApplication><XCUIElementTypeButton name="profile-back-button" visible="true"/><XCUIElementTypeCell name="reels-video-thumbnail" visible="true"/></XCUIElementTypeApplication>',
      null,
    );
    const result = await assertScreen(context, 'reels-player');
    expect(result.passed).toBe(false);
  });

  it('does not mistake an ordinary profile screen for Reels', async () => {
    const profile = '-ios predicate string:type == "XCUIElementTypeButton" AND name == "profile-tab" AND visible == 1';
    const { context } = makeContext('<XCUIElementTypeButton name="profile-tab" visible="true"/>', profile);
    expect((await assertScreen(context, 'reels-player')).passed).toBe(false);
  });

  it('gallery-picker accepts the new-post navigation bar anchor', async () => {
    const selector = '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "Новая публикация" OR name CONTAINS[c] "New post" OR name == "Выбрать" OR label == "Выбрать") AND visible == 1';
    const { context } = makeContext('<app></app>', selector);
    const result = await assertScreen(context, 'gallery-picker');
    expect(result.passed).toBe(true);
  });

  it('never throws on driver errors — returns a failed result instead', async () => {
    const { context } = makeContext('', null);
    (context.driver.$ as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('session dead'));
    const result = await assertScreen(context, 'reels-player');
    // Graceful degradation: driver errors must surface as a FAILED verdict,
    // never as a thrown exception (the caller only branches on .passed).
    expect(result.passed).toBe(false);
    expect(['error', 'xml-negative']).toContain(result.via);
  });
});
