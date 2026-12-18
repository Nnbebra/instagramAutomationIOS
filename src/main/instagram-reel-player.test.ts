import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { fingerprintInstagramReelFrame, readInstagramReelPlayer } from './instagram-reel-player.js';

const source = `
<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768" visible="true">
  <XCUIElementTypeCell name="sundial-viewer-video-cell" x="313" y="30" width="458" height="708" visible="true">
    <XCUIElementTypeOther name="Автор видео Reels reel.author." x="313" y="30" width="398" height="708" visible="true"/>
    <XCUIElementTypeOther name="Просмотр видео: 50 процентов" x="313" y="736" width="398" height="2" visible="true"/>
  </XCUIElementTypeCell>
</XCUIElementTypeApplication>`;

function screenshot(chrome: number): Buffer {
  const png = new PNG({ width: 512, height: 384 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const pixel = (y * png.width + x) * 4;
      const inside = x >= 157 && x < 355 && y >= 15 && y < 369;
      png.data.fill(inside ? (x * 7 + y * 11) % 256 : chrome, pixel, pixel + 3);
      png.data[pixel + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe('Instagram Reel player evidence', () => {
  it('extracts the player, author and playback position from the iPad layout', () => {
    expect(readInstagramReelPlayer(source)).toEqual({
      accountHandle: 'reel.author', playbackPercent: 50,
      viewport: { x: 0, y: 0, width: 1024, height: 768 },
      video: { x: 313, y: 30, width: 398, height: 708 },
    });
  });

  it('parses the current Instagram iPhone Reel viewer accessibility labels', () => {
    const currentIphone = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736" visible="true">
      <XCUIElementTypeOther name="reels-viewer" x="0" y="0" width="414" height="736" visible="true" />
      <XCUIElementTypeButton name="back-button" visible="true" />
      <XCUIElementTypeCell name="sundial-viewer-video-cell" x="0" y="0" width="414" height="736" visible="true">
        <XCUIElementTypeOther name="Reel by rosyfairy8." x="0" y="0" width="414" height="736" visible="true" />
        <XCUIElementTypeOther name="Video progress: 69 per cent" x="0" y="734" width="414" height="2" visible="true" />
      </XCUIElementTypeCell>
    </XCUIElementTypeApplication>`;
    expect(readInstagramReelPlayer(currentIphone)).toMatchObject({
      accountHandle: 'rosyfairy8', playbackPercent: 69,
      viewport: { x: 0, y: 0, width: 414, height: 736 },
      video: { x: 0, y: 0, width: 414, height: 736 },
    });
  });

  it('tolerates one-point WDA rounding on a full-screen iPhone Reel cell', () => {
    const rounded = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736" visible="true">
      <XCUIElementTypeOther name="reels-viewer" x="0" y="0" width="414" height="736" visible="true" />
      <XCUIElementTypeCell name="sundial-viewer-video-cell" x="0" y="1" width="414" height="736" visible="true">
        <XCUIElementTypeOther name="Reel by rosyfairy8." x="0" y="1" width="414" height="736" visible="true" />
        <XCUIElementTypeOther name="Video progress: 12 per cent" x="0" y="735" width="414" height="2" visible="true" />
      </XCUIElementTypeCell>
    </XCUIElementTypeApplication>`;
    expect(readInstagramReelPlayer(rounded)).toMatchObject({ accountHandle: 'rosyfairy8', playbackPercent: 12 });
  });

  it('rejects ambiguous, unpositioned or obscured playback', () => {
    expect(readInstagramReelPlayer(source.replace('50 процентов', '105 процентов'))).toBeNull();
    expect(readInstagramReelPlayer(source.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeAlert visible="true" /></XCUIElementTypeApplication>'))).toBeNull();
    expect(readInstagramReelPlayer(source.replace('x="313" y="30" width="398"', 'x="0" y="0" width="398"'))).toBeNull();
  });

  it('keeps the fingerprint independent of chrome outside the observed player', () => {
    const player = readInstagramReelPlayer(source)!;
    const first = fingerprintInstagramReelFrame(player, screenshot(0), 1.2);
    expect(first.informative).toBe(true);
    expect(first).toEqual(fingerprintInstagramReelFrame(player, screenshot(255), 1.2));
    expect(() => fingerprintInstagramReelFrame(player, screenshot(0), -1)).toThrow(/sample time/);
  });
});
