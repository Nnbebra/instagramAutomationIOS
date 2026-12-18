import { describe, expect, it, vi } from 'vitest';
import {
  verifyLikeAction,
  verifyCommentSheetAction,
  verifyRepostAction,
  verifyFollowAction,
  isLikeButtonExplicitlyInactive,
  isExplicitVisibleLikeActiveFromXml,
} from './action-verifier.js';

describe('Action Verification Engine', () => {
  it('instantly verifies pre-existing likes without extra calls', async () => {
    const mockDriver = {} as any;
    const res = await verifyLikeAction(mockDriver, true, 100);
    expect(res.verified).toBe(true);
    expect(res.method).toBe('pre-existing-like');
    expect(res.action).toBe('LIKE');
  });

  it('verifies like from XML snapshot attribute value="1"', async () => {
    const mockDriver = {
      getPageSource: vi.fn().mockResolvedValue(`
        <XCUIElementTypeApplication>
          <XCUIElementTypeButton name="like-button" value="1" label="Нравится" />
        </XCUIElementTypeApplication>
      `),
      $: vi.fn(),
    };

    const res = await verifyLikeAction(mockDriver as any, false, 500);
    expect(res.verified).toBe(true);
    expect(res.method).toBe('xml-snapshot-attribute');
  });

  it('detects the observed active like regardless of attribute order and rejects unrelated controls', () => {
    const active = '<XCUIElementTypeButton type="XCUIElementTypeButton" value="1" name="like-button" label="Liked" visible="true"/>';
    expect(isExplicitVisibleLikeActiveFromXml(active)).toBe(true);
    expect(isExplicitVisibleLikeActiveFromXml(active.replace('visible="true"', 'visible="false"'))).toBe(false);
    expect(isExplicitVisibleLikeActiveFromXml(active + active)).toBe(false);
    expect(isExplicitVisibleLikeActiveFromXml(active.replace('name="like-button"', 'name="comment-like-button"'))).toBe(false);
    // Real iOS Instagram exposes wrapper ufi-like-button alongside inner like-button on a single Reel
    const realIosReel = `<XCUIElementTypeButton name="ufi-like-button" label="" value="" visible="true"/>${active}`;
    expect(isExplicitVisibleLikeActiveFromXml(realIosReel)).toBe(true);
  });

  it('verifies comment sheet opened from XML snapshot', async () => {
    const mockDriver = {
      getPageSource: vi.fn().mockResolvedValue(`
        <XCUIElementTypeSheet name="comment_sheet">
          <XCUIElementTypeTable name="comments_table" />
        </XCUIElementTypeSheet>
      `),
      $: vi.fn(),
    };

    const res = await verifyCommentSheetAction(mockDriver as any, 500);
    expect(res.verified).toBe(true);
    expect(res.action).toBe('COMMENTS_OPENED');
  });

  it('verifies the observed comment composer but rejects an unrelated generic modal', async () => {
    const modal = (label: string) => `<XCUIElementTypeApplication>
      <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="358" width="414" height="938"/>
      <XCUIElementTypeTextView label="${label}" visible="true" x="30" y="750" width="300" height="45"/>
    </XCUIElementTypeApplication>`;
    const makeDriver = (xml: string) => ({ getPageSource: vi.fn().mockResolvedValue(xml), $: vi.fn(() => ({ isDisplayed: vi.fn().mockResolvedValue(false) })) }) as any;
    expect((await verifyCommentSheetAction(makeDriver(modal('Add a comment')), 250)).verified).toBe(true);
    expect((await verifyCommentSheetAction(makeDriver(modal('Search')), 250)).verified).toBe(false);
  });

  it('returns unverified on timeout when element state never changes', async () => {
    const mockDriver = {
      getPageSource: vi.fn().mockResolvedValue(`
        <XCUIElementTypeApplication>
          <XCUIElementTypeButton name="like-button" value="0" />
        </XCUIElementTypeApplication>
      `),
      $: vi.fn(() => ({
        isDisplayed: vi.fn().mockResolvedValue(false),
      })),
    };

    const res = await verifyLikeAction(mockDriver as any, false, 250);
    expect(res.verified).toBe(false);
    expect(res.method).toBe('timeout-unconfirmed');
    expect(res.error).toBeDefined();
  });

  it('verifies follow action when button shows "Following" or "Подписки"', async () => {
    const mockDriver = {
      getPageSource: vi.fn().mockResolvedValue(`
        <XCUIElementTypeApplication>
          <XCUIElementTypeButton name="following-button" label="Подписки" />
        </XCUIElementTypeApplication>
      `),
      $: vi.fn(),
    };

    const res = await verifyFollowAction(mockDriver as any, 500);
    expect(res.verified).toBe(true);
    expect(res.action).toBe('FOLLOW');
  });

  it('allows the like-button fallback tap only when the button is explicitly inactive', async () => {
    const driverWith = (attrs: Record<string, string | null>) => ({
      $: vi.fn(() => ({ getAttribute: vi.fn(async (a: string) => attrs[a] ?? null) })),
    }) as any;

    expect(await isLikeButtonExplicitlyInactive(driverWith({ name: 'like-button', label: 'Нравится', value: '0' }), '~like-button')).toBe(true);
    expect(await isLikeButtonExplicitlyInactive(driverWith({ name: 'like-button', label: 'Like' }), '~like-button')).toBe(true);
    // Already liked / unknown state -> never toggle (would UNLIKE the reel)
    expect(await isLikeButtonExplicitlyInactive(driverWith({ name: 'like-button', label: 'Нравится', value: '1' }), '~like-button')).toBe(false);
    expect(await isLikeButtonExplicitlyInactive(driverWith({ name: 'unlike-button', label: 'Не нравится' }), '~like-button')).toBe(false);
    expect(await isLikeButtonExplicitlyInactive(driverWith({ name: 'like-button', label: 'Не нравится' }), '~like-button')).toBe(false);
    expect(await isLikeButtonExplicitlyInactive(driverWith({ name: 'like-button' }), '~like-button')).toBe(false);
  });
});
