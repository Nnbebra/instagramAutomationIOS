import { describe, it, expect, vi } from 'vitest';
import {
  analyzeScreenWithVision,
  decideWithLlama,
  extractActiveUsernameFromXml,
  verifyPublishStageWithDualAi,
} from './dual-ai-publish-verifier.js';
import type { ScenarioContext } from './scenarios/context.js';

describe('Dual AI Publish Verifier', () => {
  it('extracts active username only from explicit profile identity elements', () => {
    const profileXml = `
      <XCUIElementTypeApplication name="Instagram">
        <XCUIElementTypeButton name="user-switch-title-button" label="herangel626" />
        <XCUIElementTypeCell name="Grid" label="Сетка" />
      </XCUIElementTypeApplication>
    `;
    expect(extractActiveUsernameFromXml(profileXml)).toBe('herangel626');

    const feedXml = `
      <XCUIElementTypeApplication name="Instagram">
        <XCUIElementTypeOther label="wexbloodsoftware1. Фото профиля" />
      </XCUIElementTypeApplication>
    `;
    expect(extractActiveUsernameFromXml(feedXml)).toBeNull();
    expect(extractActiveUsernameFromXml('<XCUIElementTypeNavigationBar name="Новая публикация"/>')).toBeNull();
    expect(extractActiveUsernameFromXml('<XCUIElementTypeNavigationBar name="New Reel"/>')).toBeNull();
  });

  it('does not mistake a story-tray avatar for the active account', () => {
    const feedXml = `
      <XCUIElementTypeApplication name="Instagram">
        <XCUIElementTypeOther name="story-tray-profile-picture" label="target_profile. Фото профиля" />
        <XCUIElementTypeOther name="story-tray-profile-picture" label="another_user. Фото профиля" />
      </XCUIElementTypeApplication>
    `;
    expect(extractActiveUsernameFromXml(feedXml)).toBeNull();
  });

  it('verifies gallery picker stage with vision and llama decision', async () => {
    const galleryXml = `
      <XCUIElementTypeNavigationBar name="Новая публикация">
        <XCUIElementTypeButton name="Далее" label="Далее" />
      </XCUIElementTypeNavigationBar>
      <XCUIElementTypeCell name="gallery-video-cell-0" label="0:15" />
    `;

    const vision = await analyzeScreenWithVision(null, 'gallery_picker', '', galleryXml);
    expect(vision.verified).toBe(true);
    expect(vision.elements).toContain('next-button');

    const decision = await decideWithLlama(null, 'gallery_picker', 'herangel626', vision, galleryXml);
    expect(decision.action).toBe('proceed');
  });

  it('aborts when account identity on profile does not match target profile', async () => {
    const wrongProfileXml = `
      <XCUIElementTypeButton name="user-switch-title-button" label="other_user" />
      <XCUIElementTypeCell name="Grid" label="Сетка" />
    `;

    const vision = await analyzeScreenWithVision(null, 'account_identity', '', wrongProfileXml);
    const decision = await decideWithLlama(null, 'account_identity', 'herangel626', vision, wrongProfileXml);

    expect(decision.action).toBe('abort_account_mismatch');
    expect(decision.explanation).toContain('ожидался @herangel626');
  });

  it('verifies share screen and recommends proceed', async () => {
    const shareXml = `
      <XCUIElementTypeTextView name="Напишите подпись..." />
      <XCUIElementTypeButton name="Поделиться" label="Поделиться" />
    `;

    const vision = await analyzeScreenWithVision(null, 'share_screen', '', shareXml);
    expect(vision.verified).toBe(true);

    const decision = await decideWithLlama(null, 'share_screen', 'herangel626', vision, shareXml);
    expect(decision.action).toBe('proceed');
  });

  it('detects blocking dialogs and recommends dismissal', async () => {
    const dialogXml = `
      <XCUIElementTypeStaticText label="Информация о Reels" />
      <XCUIElementTypeButton name="Продолжить" label="Продолжить" />
    `;

    const vision = await analyzeScreenWithVision(null, 'reels_editor', '', dialogXml);
    const decision = await decideWithLlama(null, 'reels_editor', 'herangel626', vision, dialogXml);

    expect(decision.action).toBe('dismiss_dialog');
    expect(decision.explanation).toContain('Информация о Reels');
  });

  it('iron-clad confirms profile grid binding when video cell is visible and username matches', async () => {
    const profileGridXml = `
      <XCUIElementTypeButton name="user-switch-title-button" label="herangel626" />
      <XCUIElementTypeButton name="reels-grid-view">
        <XCUIElementTypeCell name="media-thumbnail-cell" label="Автор видео: herangel626." />
      </XCUIElementTypeButton>
    `;

    const mockDriver = {
      takeScreenshot: vi.fn().mockResolvedValue('fakebase64'),
      getPageSource: vi.fn().mockResolvedValue(profileGridXml),
    };

    const mockContext = {
      driver: mockDriver as any,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const verdict = await verifyPublishStageWithDualAi(
      mockContext,
      'profile_grid_binding',
      'herangel626',
      { xmlContext: profileGridXml },
    );

    expect(verdict.verified).toBe(true);
    expect(verdict.accountBound).toBe(true);
    expect(verdict.accountMatched).toBe(true);
    expect(verdict.confidence).toBeGreaterThanOrEqual(90);
  });

  it('fails closed when the active account username is unavailable', async () => {
    const xml = `
      <XCUIElementTypeApplication name="Instagram">
        <XCUIElementTypeButton name="Поделиться" label="Поделиться" />
      </XCUIElementTypeApplication>
    `;
    const mockContext = {
      driver: {
        takeScreenshot: vi.fn().mockResolvedValue('fakebase64'),
        getPageSource: vi.fn().mockResolvedValue(xml),
      },
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const verdict = await verifyPublishStageWithDualAi(mockContext, 'share_screen', 'herangel626', { xmlContext: xml });

    expect(verdict.accountMatched).toBe(false);
    expect(verdict.activeProfileId).toBeUndefined();
    expect(verdict.verified).toBe(false);
  });

  it('binds a username-hidden composer to the profile identity already verified in this attempt', async () => {
    const xml = '<XCUIElementTypeNavigationBar name="Новая публикация"/><XCUIElementTypeButton name="Поделиться" label="Поделиться"/>';
    const mockContext = {
      driver: {
        takeScreenshot: vi.fn().mockResolvedValue('fakebase64'),
        getPageSource: vi.fn().mockResolvedValue(xml),
      },
      _verifiedPublicationProfileId: 'herangel626',
      log: vi.fn(),
    } as unknown as ScenarioContext;
    const verdict = await verifyPublishStageWithDualAi(mockContext, 'share_screen', 'herangel626', { xmlContext: xml });
    expect(verdict.accountMatched).toBe(true);
    expect(verdict.activeProfileId).toBeUndefined();
  });

  it('fails closed when a different account is visible on the Share screen', async () => {
    const xml = `
      <XCUIElementTypeButton name="user-switch-title-button" label="other_user" />
      <XCUIElementTypeButton name="Поделиться" label="Поделиться" />
    `;
    const mockContext = {
      driver: {
        takeScreenshot: vi.fn().mockResolvedValue('fakebase64'),
        getPageSource: vi.fn().mockResolvedValue(xml),
      },
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const verdict = await verifyPublishStageWithDualAi(mockContext, 'share_screen', 'herangel626', { xmlContext: xml });

    expect(verdict.accountMatched).toBe(false);
    expect(verdict.activeProfileId).toBe('other_user');
    expect(verdict.verified).toBe(false);
  });
});
