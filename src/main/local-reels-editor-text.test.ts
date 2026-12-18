import { parseTextSizeSliderFromXml } from './reels-text-size.js';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { hasExactLocalReelsCaption, hasSolidWhiteReelsBadge, readExactReelsSticker } from './local-reels-editor-text.js';

const sticker = (value: string, y: number, visible = true) =>
  `<XCUIElementTypeTextView name="Text on your story" label="Text on your story" value="${value}" visible="${visible}" x="0" y="${y}" width="414" height="98"/>`;

describe('local Reels sticker identity', () => {
  it('distinguishes a filled white badge with black text from white or outlined letters', () => {
    const viewport = { width: 414, height: 896 };
    const node = readExactReelsSticker(sticker('Brutal', 243), 'Brutal')!;
    const screenshot = (filled: boolean) => {
      const png = new PNG(viewport);
      for (let y = node.centerY - 23; y <= node.centerY + 23; y += 1) {
        for (let x = node.centerX - 45; x <= node.centerX + 45; x += 1) {
          const letters = Math.abs(y - node.centerY) < 11 && x % 7 < 4;
          const white = filled ? !letters : letters;
          png.data.fill(white ? 255 : 0, (y * png.width + x) * 4, (y * png.width + x) * 4 + 3);
          png.data[(y * png.width + x) * 4 + 3] = 255;
        }
      }
      return PNG.sync.write(png).toString('base64');
    };
    expect(hasSolidWhiteReelsBadge(screenshot(true), node, viewport)).toBe(true);
    expect(hasSolidWhiteReelsBadge(screenshot(false), node, viewport)).toBe(false);
  });

  it('uses the exact text of the unique visible sticker and its measured location', () => {
    const xml = sticker('CS2 Highlight', 123).replace('visible="true"', 'visible="true" enabled="false"')
      + sticker('CS2 Highlight', 243, false) + sticker('CS2 Highlight extra', 530);
    expect(readExactReelsSticker(xml, 'CS2 Highlight')).toMatchObject({ centerX: 207, centerY: 172 });
    expect(readExactReelsSticker(xml, 'Highlight')).toBeUndefined();
  });

  it('does not use a caption field or accept two visible copies of the sticker', () => {
    const caption = '<XCUIElementTypeTextView name="Caption" value="Brutal." x="10" y="130" width="300" height="90"/>';
    expect(readExactReelsSticker(caption, 'Brutal.')).toBeUndefined();
    expect(readExactReelsSticker(sticker('Brutal.', 123) + sticker('Brutal.', 603), 'Brutal.')).toBeUndefined();
  });

  it('confirms the saved caption separately from in-video overlays', () => {
    const xml = '<XCUIElementTypeTextView name="caption-cell-text-view" value="CS2 Highlight. App in bio. #cs2" x="10" y="130" width="300" height="90"/>';
    expect(hasExactLocalReelsCaption(xml, 'CS2 Highlight. App in bio. #cs2')).toBe(true);
    expect(hasExactLocalReelsCaption(xml, 'CS2 Highlight. App in bio.')).toBe(false);
    expect(hasExactLocalReelsCaption(sticker('CS2 Highlight. App in bio. #cs2', 123), 'CS2 Highlight. App in bio. #cs2')).toBe(false);
  });
});

it.each([[736, 215, 265, 289, 316], [896, 260, 320, 350, 382]])(
  'makes a small adjustment to the local Classic text on a %i pt display', (height, y, track, fromY, toY) => {
    const xml = `<XCUIElementTypeOther name="Изменение размера текста" visible="true" x="-13" y="${y}" width="26" height="${track}" value="30"/>`;
    expect(parseTextSizeSliderFromXml(xml, 414, height, true)).toEqual({ x: 8, found: true, fromY, toY, value: '30' });
    expect(parseTextSizeSliderFromXml(xml.replace('true', 'false'), 414, height, true).found).toBe(false);
  });

it.each([
  ['name="text-entry-font-size-slider" label="Resize text"', -13, 896, 147],
  ['name="text-entry-font-size-slider"', 11, 736, 100],
  ['label="Resize text"', -13, 896, 147],
] as const)('uses the Classic slider after it retracts (%s)', (attrs, x, height, y) => {
  const xml = `<XCUIElementTypeOther value="30" ${attrs} enabled="true" visible="true" x="${x}" y="${y}" width="26" height="264"/>`;
  expect(parseTextSizeSliderFromXml(xml, 414, height, true)).toEqual({
    found: true, x: 8, fromY: y + 164, toY: y + 197, value: '30',
  });
  expect(parseTextSizeSliderFromXml(xml.replace('enabled="true"', 'enabled="false"'), 414, height, true).found).toBe(false);
});
