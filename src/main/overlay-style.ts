import { PNG } from 'pngjs';

/**
 * Pixel-level verification of the text overlay style.
 *
 * Why pixels: Instagram does not expose the text style (outline vs filled vs
 * highlight pill) through accessibility attributes — the operator's required
 * look can only be confirmed by inspecting the rendered frame. The overlay
 * word is always "Brutal." and always placed near the screen center by the
 * editor, so a small center crop is enough to classify the style.
 *
 * Contrast-pair approach (robust to dark video backgrounds): instead of
 * counting "black" and "white" pixels against the whole crop (the video
 * background is often near-black itself), we count DIRECT white<->black
 * color transitions. Their spatial pattern identifies the style:
 *  - 'outline'  : many transitions (each glyph stroke is wrapped in a white
 *                 ring -> black/white boundaries on both sides of a stroke).
 *  - 'highlight': few transitions but a large solid white area (the pill).
 *  - 'filled'   : black glyphs on a non-white background -> transitions
 *                 between black and NON-white colors only.
 */
export type OverlayStyle =
  | 'outline'
  | 'outline-thick'
  | 'highlight'
  | 'filled'
  | 'unknown';

export interface OverlayStyleAnalysis {
  style: OverlayStyle;
  blackRatio: number;
  whiteRatio: number;
  /** White<->black color transitions per 1000 pixels. */
  contrastPairDensity: number;
  /**
   * For outline styles: white-to-black area ratio inside the text zone.
   * Larger = thicker ring. Only meaningful when style is outline-ish.
   */
  ringWidthRatio: number;
}

function isBlackish(r: number, g: number, b: number): boolean {
  return r < 60 && g < 60 && b < 60;
}

function isWhiteish(r: number, g: number, b: number): boolean {
  // Light content: pure white outline/pill AND light-gray backgrounds.
  // A 120 threshold separates text-bearing frames from uniformly dark ones.
  return r > 120 && g > 120 && b > 120;
}

/**
 * Analyze a PNG screenshot and classify the overlay text style.
 * `crop` limits the scan to a region (fractions of width/height) — pass the
 * area where the text sticker sits to avoid background noise.
 */
export function analyzeOverlayStyle(
  pngBuffer: Buffer,
  crop?: { x: number; y: number; width: number; height: number },
): OverlayStyleAnalysis {
  const png = PNG.sync.read(pngBuffer);
  const x0 = Math.max(0, Math.floor((crop?.x ?? 0.25) * png.width));
  const y0 = Math.max(0, Math.floor((crop?.y ?? 0.3) * png.height));
  const x1 = Math.min(png.width, Math.ceil((crop?.x ?? 0.25) * png.width + (crop?.width ?? 0.5) * png.width));
  const y1 = Math.min(png.height, Math.ceil((crop?.y ?? 0.3) * png.height + (crop?.height ?? 0.4) * png.height));

  let total = 0;
  let black = 0;
  let white = 0;
  let contrastPairs = 0;

  const idx = (x: number, y: number): number => (png.width * y + x) << 2;
  const classOf = (x: number, y: number): 'black' | 'white' | 'other' => {
    const i = idx(x, y);
    const r = png.data[i]!;
    const g = png.data[i + 1]!;
    const b = png.data[i + 2]!;
    if (isBlackish(r, g, b)) return 'black';
    if (isWhiteish(r, g, b)) return 'white';
    return 'other';
  };

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cls = classOf(x, y);
      total += 1;
      if (cls === 'black') black += 1;
      if (cls === 'white') white += 1;
      // Direct horizontal/vertical white<->black adjacency = a contrast pair.
      const right = x + 1 < x1 ? classOf(x + 1, y) : null;
      const down = y + 1 < y1 ? classOf(x, y + 1) : null;
      for (const neighbor of [right, down]) {
        if (neighbor && neighbor !== cls && (neighbor === 'black' || neighbor === 'white') && (cls === 'black' || cls === 'white')) {
          contrastPairs += 1;
        }
      }
    }
  }

  if (total === 0) {
    return { style: 'unknown', blackRatio: 0, whiteRatio: 0, contrastPairDensity: 0, ringWidthRatio: 0 };
  }

  const blackRatio = black / total;
  const whiteRatio = white / total;
  const contrastPairDensity = (contrastPairs / total) * 1000;

  let style: OverlayStyle = 'unknown';
  let ringWidthRatio = 0;

  // Outline family first: glyph strokes wrapped in white rings. Calibrated on
  // fixtures (white/black ratio of glyph areas):
  //   thin ring  -> ring ~0.05..0.25  (ring narrower than the glyph band)
  //   thick ring -> ring ~0.25..1.5   (operator's target: wide white ring)
  //   highlight  -> ring > 1.5        (huge white pill dominates)
  ringWidthRatio = black > 0 ? whiteRatio / blackRatio : 0;
  if (contrastPairDensity > 25 && whiteRatio > 0.02 && ringWidthRatio < 1.5) {
    style = ringWidthRatio >= 0.25 ? 'outline-thick' : 'outline';
  } else if (whiteRatio > 0.45 && blackRatio > 0.08 && contrastPairDensity > 25) {
    // Highlight pill: huge solid white area with compact black glyphs.
    style = 'highlight';
  } else if (whiteRatio > 0.25 && blackRatio > 0.02) {
    // Filled: black glyphs on a light background, no ring pattern.
    style = 'filled';
  }
  // No white content and no contrast pairs -> nothing analyzable
  // (a uniformly dark frame carries no text signal) -> 'unknown'.

  return { style, blackRatio, whiteRatio, contrastPairDensity, ringWidthRatio };
}
