export interface TextSizeSliderInfo {
  found: boolean;
  x: number;
  fromY: number;
  toY: number;
  value?: string;
}

export function parseTextSizeSliderFromXml(
  xml: string,
  screenWidth = 414,
  screenHeight = 736,
  compactLocal = false,
): TextSizeSliderInfo {
  for (const m of xml.matchAll(/<XCUIElementTypeOther\b[^>]*(?:name|label)="(?:Изменение размера текста|Размер текста|Text size|Adjust text size|Change text size|Font size|Adjust font size|text-entry-font-size-slider|Resize text)"[^>]*>/giu)) {
    const tag = m[0];
    if (/(?:visible|enabled)="(?:false|0)"/iu.test(tag)) continue;
    const x = Number(tag.match(/ x="(-?[\d.]+)"/u)?.[1] ?? -13);
    const y = Number(tag.match(/ y="(-?[\d.]+)"/u)?.[1] ?? 215);
    const w = Number(tag.match(/ width="([\d.]+)"/u)?.[1] ?? 26);
    const h = Number(tag.match(/ height="([\d.]+)"/u)?.[1] ?? 265);
    const val = tag.match(/ value="([^"]*)"/u)?.[1];
    const touchX = x < 0 ? Math.round(screenWidth * 0.02) : Math.max(5, Math.min(screenWidth - 5, Math.round(x + w / 2)));
    if (!(h > 40 && y >= 0 && y + h <= screenHeight && touchX < screenWidth * 0.2)) continue;
    // Current Instagram Classic slider retracts against the left edge after typing.
    // Measured on 414x896: size 30 at y=311, drag to 344 for size 25 (track 147..411).
    if (compactLocal && /(?:name|label)="(?:text-entry-font-size-slider|Resize text)"/iu.test(tag)) {
      const fromY = Math.round(y + h * 0.62);
      return { found: true, x: Math.round(screenWidth * 0.02), fromY, toY: fromY + Math.round(h / 8), value: val };
    }
    const fromY = Math.round(y + h * 0.28);
    const toY = Math.round(y + h * (compactLocal ? 0.38 : 0.51));
    return { found: true, x: touchX, fromY, toY, value: val };
  }
  return {
    found: false,
    x: Math.round(screenWidth * 0.02), // ~8 pt
    fromY: Math.round(screenHeight * 0.394), // ~290 pt
    toY: Math.round(screenHeight * (compactLocal ? 0.43 : 0.477)),
  };
}
