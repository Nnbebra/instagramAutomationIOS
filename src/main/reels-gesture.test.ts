import { describe, expect, it } from 'vitest';
import {
  createReelsDragVector,
  fingerprintReelsSource,
} from './reels-gesture.js';
import { SeenVideoGuard, isCurrentReelLikedInXml } from './warmup/seen-video-guard.js';

describe('Reels gesture physics (iPhone 7 Plus & iPhone 11 Pro Max)', () => {
  it('keeps iPhone 7 Plus (414x736) swipe inside safe vertical bounds with >= 54% span', () => {
    const vector = createReelsDragVector(414, 736, () => 0.5);
    expect(vector.fromY).toBeLessThanOrEqual(Math.round(736 * 0.80));
    expect(vector.toY).toBeGreaterThanOrEqual(Math.round(736 * 0.16));
    expect(vector.fromY - vector.toY).toBeGreaterThanOrEqual(Math.floor(736 * 0.54));
    expect(vector.duration).toBeGreaterThanOrEqual(0.25);
    expect(vector.duration).toBeLessThanOrEqual(0.4);
  });

  it('keeps iPhone 11 Pro Max (414x896) swipe safely above bottom bar/Home Indicator and below notch', () => {
    const normal = createReelsDragVector(414, 896, () => 0.5, 1);
    const retry = createReelsDragVector(414, 896, () => 0.5, 1.15);
    expect(normal.fromY).toBeLessThanOrEqual(Math.round(896 * 0.76));
    expect(normal.toY).toBeGreaterThanOrEqual(Math.round(896 * 0.17));
    expect(normal.fromY - normal.toY).toBeGreaterThanOrEqual(Math.floor(896 * 0.52));

    expect(retry.fromY).toBeLessThanOrEqual(Math.round(896 * 0.76));
    expect(retry.toY).toBeGreaterThanOrEqual(Math.round(896 * 0.17));
    expect(retry.amplitudeRatio).toBeGreaterThan(normal.amplitudeRatio);
  });
});

describe('Reels XML viewport fingerprint & SeenVideoGuard', () => {
  it('ignores layout x-coordinates and changes for another reel caption', () => {
    const first = reelsSource('creator-a', 'first caption', 10);
    const moved = reelsSource('creator-a', 'first caption', 40);
    const next = reelsSource('creator-b', 'next caption', 10);

    expect(fingerprintReelsSource(first, 736)).toBe(fingerprintReelsSource(moved, 736));
    expect(fingerprintReelsSource(first, 736)).not.toBe(fingerprintReelsSource(next, 736));
  });

  it('hashes the VISIBLE on-screen cell instead of the off-screen cached previous cell (y = -896)', () => {
    const multiCellXmlA = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="false" x="0" y="-896" width="414" height="896">
          <XCUIElementTypeStaticText name="old cached video" label="old cached video" />
        </XCUIElementTypeCell>
        <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="896">
          <XCUIElementTypeStaticText name="active cs2 clutch A" label="active cs2 clutch A" />
        </XCUIElementTypeCell>
      </XCUIElementTypeApplication>`;

    const multiCellXmlB = `<?xml version="1.0"?>
      <XCUIElementTypeApplication>
        <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="false" x="0" y="-896" width="414" height="896">
          <XCUIElementTypeStaticText name="old cached video" label="old cached video" />
        </XCUIElementTypeCell>
        <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="896">
          <XCUIElementTypeStaticText name="active cs2 clutch B" label="active cs2 clutch B" />
        </XCUIElementTypeCell>
      </XCUIElementTypeApplication>`;

    expect(fingerprintReelsSource(multiCellXmlA, 896)).not.toBe(fingerprintReelsSource(multiCellXmlB, 896));
  });

  it('tracks seen fingerprints in SeenVideoGuard and detects already-liked reels in XML', () => {
    const guard = new SeenVideoGuard(25);
    expect(guard.hasSeen('fp-1')).toBe(false);
    guard.markSeen('fp-1', true);
    expect(guard.hasSeen('fp-1')).toBe(true);
    expect(guard.wasEngaged('fp-1')).toBe(true);

    const likedXml = `<XCUIElementTypeButton name="unlike-button" label="Не нравится" visible="true" />`;
    const unlikedXml = `<XCUIElementTypeButton name="like-button" label="Нравится" visible="true" />`;
    expect(isCurrentReelLikedInXml(likedXml)).toBe(true);
    expect(isCurrentReelLikedInXml(unlikedXml)).toBe(false);
  });
});

function reelsSource(author: string, caption: string, x: number): string {
  return `<?xml version="1.0"?>
    <XCUIElementTypeApplication>
      <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="${x}" y="0" width="414" height="736">
        <XCUIElementTypeButton name="Опубликовано ${author}" label="Опубликовано ${author}" />
        <XCUIElementTypeStaticText name="${caption}" label="${caption}" />
        <XCUIElementTypeButton name="like-button" label="Нравится" />
      </XCUIElementTypeCell>
    </XCUIElementTypeApplication>`;
}
