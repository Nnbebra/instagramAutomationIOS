import { describe, expect, it } from 'vitest';
import { detectReelsAd } from './reels-ad-detector.js';

describe('Reels Ad Detector', () => {
  it.each([
    'Sponsored',
    'Реклама',
    'Shop Now',
    'Подробнее',
  ])('detects the accessibility marker %s', marker => {
    const result = detectReelsAd(
      `<XCUIElementTypeStaticText name="${marker}" label="${marker}" />`,
    );
    expect(result.isAd).toBe(true);
  });

  it('does not classify an ordinary reel as an ad', () => {
    expect(detectReelsAd(
      '<XCUIElementTypeStaticText name="CS2 clutch" label="CS2 clutch" />',
    ).isAd).toBe(false);
  });
});
