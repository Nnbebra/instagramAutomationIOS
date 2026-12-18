import { describe, expect, it } from 'vitest';
import { defaultRunConfig, normalizeRunConfig, runConfigSchema } from './config.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { profilesToSelectors } from '../shared/profile-utils.js';

describe('run config', () => {
  it('accepts generated selectors for a maximum-length Instagram username', () => {
    const selector = profilesToSelectors(['a'.repeat(30)])[0]!;
    expect(selector.length).toBeGreaterThan(500);
    expect(runConfigSchema.parse({ ...defaultRunConfig, profileSelectors: [selector] }).profileSelectors).toEqual([selector]);
  });
  it('accepts the safe master pipeline defaults', () => {
    expect(runConfigSchema.parse(defaultRunConfig).scenario).toBe('master-pipeline');
    expect(runConfigSchema.parse(defaultRunConfig).devicePasscode).toBe('');
  });

  it('requires a bundle id for an interactive scenario', () => {
    expect(() => runConfigSchema.parse({
      ...defaultRunConfig,
      scenario: 'instagram-feed',
      bundleId: '',
    })).toThrow();
  });

  it('rejects an inverted delay interval', () => {
    expect(() => runConfigSchema.parse({
      ...defaultRunConfig,
      delayMinMs: 5_000,
      delayMaxMs: 1_000,
    })).toThrow();
  });

  it('allows at most one state-changing allowlist click per run', () => {
    expect(() => runConfigSchema.parse({
      ...defaultRunConfig,
      maxAllowlistClicks: 2,
    })).toThrow();
  });

  it('keeps persistent action execution flags enabled for live engagement by default', () => {
    const config = normalizeRunConfig(null);
    expect(config.enableLiveInteractions).toBe(true);
    expect(config.enableShareConfirm).toBe(false);
  });

  it('migrates the old scroll scenario to the Instagram feed preset', () => {
    const migrated = normalizeRunConfig({ scenario: 'scroll' as never });
    expect(migrated.scenario).toBe('instagram-feed');
  });

  it('migrates legacy feed selectors to Reels-scoped selectors', () => {
    const migrated = normalizeRunConfig({
      allowedClickSelectors: [
        '~like-button',
        '-ios class chain:**/XCUIElementTypeCell[`name == "action-cell"`]/**/XCUIElementTypeButton[`name == "repost-button"`]',
      ],
    });
    expect(migrated.allowedClickSelectors).toEqual([
      instagramSelectors.reels.like,
      instagramSelectors.reels.repost,
    ]);
  });

  it('supports an existing Photo Library asset without MediaSeeder fields', () => {
    expect(runConfigSchema.parse({
      ...defaultRunConfig,
      scenario: 'media-publish',
      useExistingPhotoLibraryMedia: true,
      mediaPath: '',
      mediaSeederBundleId: '',
    }).useExistingPhotoLibraryMedia).toBe(true);
  });

  it('migrates retired or invalid operation modes to default without error', () => {
    expect(normalizeRunConfig({
      operationMode: 'unknown-retired-mode' as never,
    }).operationMode).toBe('pure-warmup');
    expect(normalizeRunConfig({
      operationMode: 'legacy-publish-mode' as never,
    }).operationMode).toBe('warmup-publish');
  });

  it('migrates the retired test-publish-mechanics mode to warmup-publish', () => {
    const parsed = normalizeRunConfig({
      operationMode: 'test-publish-mechanics' as never,
      vpnSwapProfileId: 'wexbloodsoftware1',
    });
    expect(parsed.operationMode).toBe('warmup-publish');
    expect(parsed.vpnSwapProfileId).toBe('wexbloodsoftware1');
  });

  it('defaults vpnSwapProfileId to empty (direct VPN rotation)', () => {
    expect(normalizeRunConfig(null).vpnSwapProfileId).toBe('');
  });

  it('supports independent device modes and per-device publish confirmation flags', () => {
    const config = normalizeRunConfig({
      deviceModel: 'both-devices',
      iphoneOperationMode: 'warmup-publish',
      ipadOperationMode: 'pure-warmup',
      iphonePublishConfirmed: true,
      ipadPublishConfirmed: false,
    });
    expect(config.iphoneOperationMode).toBe('warmup-publish');
    expect(config.ipadOperationMode).toBe('pure-warmup');
    expect(config.iphonePublishConfirmed).toBe(true);
    expect(config.ipadPublishConfirmed).toBe(false);
  });

  it('persists an owner-selected recent-video scope per device and rejects incomplete scope', () => {
    const ipadScope = { kind: 'recent-videos' as const, count: 20 };
    const config = normalizeRunConfig({ ipadPhotosInventoryScope: ipadScope });
    expect(config.ipadPhotosInventoryScope).toEqual(ipadScope);
    expect(config.iphonePhotosInventoryScope).toEqual({ kind: 'recent-videos', count: 20 });
    expect(() => normalizeRunConfig({ ipadPhotosInventoryScope: { kind: 'recent-videos', count: 2 } }))
      .toThrow();
    expect(() => normalizeRunConfig({ ipadPhotosInventoryScope: { kind: 'album', localIdentifier: '', title: 'Publication' } }))
      .toThrow();
  });

  it('defaults publication scans to the owner-selected newest 20 and preserves explicit full-library scope', () => {
    const defaults = normalizeRunConfig(null);
    const recent = { kind: 'recent-videos', count: 20 };
    expect(defaults.photosInventoryScope).toEqual(recent);
    expect(defaults.ipadPhotosInventoryScope).toEqual(recent);
    expect(defaults.iphonePhotosInventoryScope).toEqual(recent);

    const fullLibrary = { kind: 'full-library' as const };
    expect(normalizeRunConfig({ photosInventoryScope: fullLibrary }).photosInventoryScope).toEqual(fullLibrary);
    expect(normalizeRunConfig({ ipadPhotosInventoryScope: fullLibrary }).ipadPhotosInventoryScope).toEqual(fullLibrary);
  });
});
