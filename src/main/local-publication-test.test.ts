import { describe, expect, it, vi } from 'vitest';
import { isLocalPublicationFixture, localPublicationTestContent, localPublicationTestEnabled } from './local-publication-test.js';

describe('isolated local publication test', () => {
  it('requires both the local edition and explicit test opt-in', () => {
    expect(localPublicationTestEnabled({})).toBe(false);
    expect(localPublicationTestEnabled({ LOCAL_IPHONE_PUBLICATION_TEST: '1' })).toBe(false);
    expect(localPublicationTestEnabled({ LOCAL_IPHONE_EDITION: '1', LOCAL_IPHONE_PUBLICATION_TEST: '1' })).toBe(true);
    expect(localPublicationTestContent().caption).toBe('LOCAL SOFTWARE TEST');
    expect(localPublicationTestContent()).toMatchObject({ topText: '4.2x profit in 6s', bottomText: 'Brutal.' });
  });
  it('limits the visibly labelled publication fixture to iPhone 7 Plus but accepts any selected account there', () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    vi.stubEnv('LOCAL_IPHONE_PUBLICATION_TEST', '1');
    vi.stubEnv('LOCAL_IPHONE_DEVICE_KEY', 'iphone-11-pro-max');
    try {
      expect(isLocalPublicationFixture('wexblood3', 'video-queue/local-publication-test.mp4')).toBe(false);
      expect(isLocalPublicationFixture('wexbloodsoftware', 'video-queue/local-publication-test.mp4')).toBe(false);
      expect(isLocalPublicationFixture('wexblood3', 'video-queue/another.mp4')).toBe(false);
      expect(isLocalPublicationFixture('wexblood67', 'video-queue/local-publication-test.mp4', {
        LOCAL_IPHONE_EDITION: '1', LOCAL_IPHONE_PUBLICATION_TEST: '1', LOCAL_IPHONE_DEVICE_KEY: 'iphone-7-plus',
      })).toBe(true);
      expect(isLocalPublicationFixture('any-current-iphone-7-account', 'video-queue/local-publication-test.mp4', {
        LOCAL_IPHONE_EDITION: '1', LOCAL_IPHONE_PUBLICATION_TEST: '1', LOCAL_IPHONE_DEVICE_KEY: 'iphone-7-plus',
      })).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });
});
