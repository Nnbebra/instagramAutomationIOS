import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { analyzeOverlayStyle } from './overlay-style.js';

function makePng(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (png.width * y + x) << 2;
      const [r, g, b] = paint(x, y);
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe('overlay style pixel analysis', () => {
  it('classifies the highlight pill style (white pill + black text)', () => {
    // White pill across the middle band, black glyphs inside it.
    const png = makePng(200, 200, (x, y) => {
      if (y > 60 && y < 140 && x > 30 && x < 170) {
        // Black "glyph" block in the center of the pill.
        if (y > 85 && y < 115 && x > 70 && x < 130) return [10, 10, 10];
        return [250, 250, 250];
      }
      return [20, 24, 30]; // dark video background
    });
    const result = analyzeOverlayStyle(png);
    expect(result.style).toBe('highlight');
  });

  it('classifies the thin outline style (black glyphs with white ring)', () => {
    // Thin black glyph strokes, each fully surrounded by a NARROW white ring
    // (ring area < glyph area) — one tap short of the operator's target.
    const png = makePng(200, 200, (x, y) => {
      const stroke = (y > 90 && y < 110 && ((x > 55 && x < 65) || (x > 95 && x < 105) || (x > 135 && x < 145)));
      const outlineRing = (y > 88 && y < 112 && ((x > 53 && x < 67) || (x > 93 && x < 107) || (x > 133 && x < 147)));
      if (stroke) return [10, 10, 10];
      if (outlineRing) return [245, 245, 245];
      return [20, 24, 30];
    });
    const result = analyzeOverlayStyle(png);
    expect(result.style).toBe('outline');
  });

  it('classifies the THICK outline style (wide white ring — operator target)', () => {
    // Same black strokes but wrapped in a WIDE white ring: the ring area is
    // >= 1.2x the glyph area — two taps further in the style carousel.
    const png = makePng(200, 200, (x, y) => {
      const stroke = (y > 90 && y < 110 && ((x > 55 && x < 65) || (x > 95 && x < 105) || (x > 135 && x < 145)));
      const outlineRing = (y > 80 && y < 120 && ((x > 45 && x < 75) || (x > 85 && x < 115) || (x > 125 && x < 155)));
      if (stroke) return [10, 10, 10];
      if (outlineRing) return [245, 245, 245];
      return [20, 24, 30];
    });
    const result = analyzeOverlayStyle(png);
    expect(result.style).toBe('outline-thick');
  });

  it('classifies plain filled black text (no white ring)', () => {
    // Black glyphs on a mid-gray background: both colors present, but few
    // direct black<->white boundaries (no outline ring).
    const png = makePng(200, 200, (x, y) => {
      const stroke = (y > 90 && y < 110 && ((x > 55 && x < 65) || (x > 95 && x < 105) || (x > 135 && x < 145)));
      return stroke ? [10, 10, 10] : [140, 140, 145];
    });
    const result = analyzeOverlayStyle(png);
    expect(result.style).toBe('filled');
  });

  it('returns unknown for a frame without text', () => {
    // Uniform dark background with NO glyphs inside the analysis crop
    // (0.25..0.75 x 0.3..0.7).
    const png = makePng(200, 200, (x, y) => (x >= 50 && x < 150 && y >= 60 && y < 140) ? [20, 24, 30] : [20, 24, 30]);
    const result = analyzeOverlayStyle(png);
    expect(result.style).toBe('unknown');
  });
});
