import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const execFileAsync = promisify(execFile);

export interface VideoProfitAnalysis {
  multiplier: number;
  multiplierLabel: string;
  seconds: number;
  topText: string;
  bottomText: string;
  confidence: number;
  source: 'ocr-multiplier' | 'price-ratio' | 'probability-formula' | 'deepseek-vision' | 'fallback';
}

export interface VideoProfitOptions {
  ffmpegBinary?: string;
  ffprobeBinary?: string;
  tesseractBinary?: string;
  deepseekApiKey?: string;
  forceRandomSeconds?: number;
  fallbackMultiplierMin?: number;
  fallbackMultiplierMax?: number;
}

/**
 * Static UI filter buttons in CS2 upgrade sites (Hellcase, Key-Drop, etc.)
 * These appear on screen as buttons and should not be confused with the actual won multiplier
 * unless corroborated by price ratio or explicit context.
 */
const STATIC_UI_BUTTON_MULTIPLIERS = new Set([1.5, 2.0, 5.0, 10.0]);

/**
 * Parses profit multiplier from raw text using regex patterns covering:
 * - "x7.2 profit", "x5.2", "x6.2"
 * - "4.2x profit", "7x profit", "26x profit", "57x profit in 7s"
 * - Price ratios: "$72.05" -> "$256.99" => 3.56x
 * - Probability: "12.25%" => ~6.2x, "25.24%" => ~3.6x
 */
export function parseMultiplierFromText(text: string): { multiplier: number; confidence: number; source?: VideoProfitAnalysis['source'] } | null {
  if (!text) return null;

  // 1. Explicit profit phrases: "x7.2 profit" or "4.2x profit" or "7x profit in 5s" or "57x profit"
  const profitMatch = text.match(/(?:[xхXХ]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[xхXХ])\s*profit/i);
  if (profitMatch) {
    const valStr = profitMatch[1] || profitMatch[2];
    const val = parseFloat(valStr || '0');
    if (val >= 1.1 && val <= 500) {
      return { multiplier: Math.round(val * 10) / 10, confidence: 95, source: 'ocr-multiplier' };
    }
  }

  // 2. Standalone multiplier: "x6.2", "x3.6", "x12.5", "50x"
  const multMatches = Array.from(
    text.matchAll(/(?:(?:^|\s)[xхXХ]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[xхXХ](?:\s|$|\.|\!|\?))/gi)
  );

  let bestStandalone: number | null = null;
  for (const m of multMatches) {
    const valStr = m[1] || m[2];
    const val = parseFloat(valStr || '0');
    if (val >= 1.2 && val <= 350) {
      // If it's a known static UI button (e.g. 2x, 5x, 10x), give lower priority
      if (STATIC_UI_BUTTON_MULTIPLIERS.has(val)) {
        if (bestStandalone === null) bestStandalone = val;
      } else {
        bestStandalone = val; // Higher priority for true multipliers like 3.6, 6.2, 57
        break;
      }
    }
  }

  // 3. Price ratio deduction: look for reasonable prices like "$72.05" and "$256.99"
  // Exclude skin IDs (e.g. > $4000) and tiny noise (< $1)
  const priceMatches = Array.from(text.matchAll(/\$\s*(\d+(?:\.\d+)?)/g))
    .map(m => parseFloat(m[1] || '0'))
    .filter(p => p >= 1.0 && p <= 4000.0);

  let priceRatio: number | null = null;
  if (priceMatches.length >= 2) {
    const sorted = [...priceMatches].sort((a, b) => a - b);
    const initial = sorted[0]!;
    const won = sorted[sorted.length - 1]!;
    if (initial >= 2.0 && won > initial) {
      const rawRatio = won / initial;
      if (rawRatio >= 1.2 && rawRatio <= 300) {
        priceRatio = Math.round(rawRatio * 10) / 10;
      }
    }
  }

  // 4. Winning chance percentage: in CS2 upgrades, expected_multiplier ~= 90..95 / win_pct
  const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%/);
  let pctDerivedMultiplier: number | null = null;
  if (pctMatch) {
    const winPct = parseFloat(pctMatch[1] || '0');
    if (winPct >= 0.2 && winPct <= 85.0) {
      const derived = 95.0 / winPct;
      if (derived >= 1.1 && derived <= 350) {
        pctDerivedMultiplier = Math.round(derived * 10) / 10;
      }
    }
  }

  // Corroboration / consensus between standalone multiplier and price ratio
  if (bestStandalone !== null && priceRatio !== null) {
    // Check if standalone is missing a decimal point (e.g. OCR read "36" instead of "3.6", or "62" instead of "6.2")
    if (bestStandalone >= 10 && Math.abs(bestStandalone / 10 - priceRatio) / priceRatio <= 0.25) {
      const fixed = Math.round((bestStandalone / 10) * 10) / 10;
      return { multiplier: fixed, confidence: 98, source: 'ocr-multiplier' };
    }

    // Direct match between standalone and price ratio
    const diffRatio = Math.abs(bestStandalone - priceRatio) / priceRatio;
    if (diffRatio <= 0.25) {
      return { multiplier: bestStandalone, confidence: 98, source: 'ocr-multiplier' };
    }

    // If price ratio has high confidence from explicit item prices, prefer price ratio over ambiguous standalone
    return { multiplier: priceRatio, confidence: 90, source: 'price-ratio' };
  }

  // Cross-corroborate with winning chance percentage if standalone might miss decimal point
  if (bestStandalone !== null && pctDerivedMultiplier !== null) {
    if (bestStandalone >= 10 && Math.abs(bestStandalone / 10 - pctDerivedMultiplier) / pctDerivedMultiplier <= 0.25) {
      const fixed = Math.round((bestStandalone / 10) * 10) / 10;
      return { multiplier: fixed, confidence: 95, source: 'ocr-multiplier' };
    }
  }

  // If standalone is a non-static multiplier, it has very high credibility
  if (bestStandalone !== null && !STATIC_UI_BUTTON_MULTIPLIERS.has(bestStandalone)) {
    return { multiplier: bestStandalone, confidence: 90, source: 'ocr-multiplier' };
  }

  // If price ratio exists and looks solid
  if (priceRatio !== null) {
    return { multiplier: priceRatio, confidence: 85, source: 'price-ratio' };
  }

  // If percentage derived multiplier is available
  if (pctDerivedMultiplier !== null) {
    return { multiplier: pctDerivedMultiplier, confidence: 75, source: 'probability-formula' };
  }

  if (bestStandalone !== null) {
    return { multiplier: bestStandalone, confidence: 70, source: 'ocr-multiplier' };
  }

  return null;
}

/**
 * Generates a realistic random multiplier for CS2 upgrades (e.g. 3.2x - 8.5x)
 */
export function generateFallbackMultiplier(min = 3.2, max = 8.5): number {
  const raw = min + Math.random() * (max - min);
  return Math.round(raw * 10) / 10;
}

/**
 * Generates random seconds from 4s to 15s (as requested by user: "from 4s to 15s random")
 */
export function generateRandomSeconds(min = 4, max = 15): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Formats multiplier to string:
 * - If >= 10: rounds to integer (e.g. 50x, 57x, 26x)
 * - If < 10 and has decimal: keeps 1 decimal (e.g. 3.6x, 4.2x)
 * - If < 10 and integer: e.g. 7x
 */
export function formatMultiplierString(val: number): string {
  if (val >= 10) {
    return `${Math.round(val)}x`;
  }
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}x` : `${rounded.toFixed(1)}x`;
}

/**
 * Main video analyzer function:
 * Samples candidate frames across the video duration, applies multi-angle rotation
 * to handle tilted phone camera recordings (-24°, 0°, +24°), runs OCR, and deduces profit.
 */
export async function analyzeVideoProfit(
  videoPath: string,
  options: VideoProfitOptions = {},
): Promise<VideoProfitAnalysis> {
  const ffprobe = options.ffprobeBinary ?? (process.platform === 'win32' ? 'ffprobe' : '/usr/bin/ffprobe');
  const ffmpeg = options.ffmpegBinary ?? (process.platform === 'win32' ? 'ffmpeg' : '/usr/bin/ffmpeg');
  const tesseract = options.tesseractBinary ?? (process.platform === 'win32' ? 'tesseract' : '/usr/bin/tesseract');

  const seconds = options.forceRandomSeconds ?? generateRandomSeconds(4, 15);
  const bottomText = 'Brutal.';

  let duration = 0;
  try {
    const { stdout } = await execFileAsync(ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ]);
    duration = parseFloat(stdout.trim()) || 0;
  } catch {}

  if (duration <= 0) {
    const fallbackMul = generateFallbackMultiplier(options.fallbackMultiplierMin, options.fallbackMultiplierMax);
    const mulLabel = formatMultiplierString(fallbackMul);
    return {
      multiplier: fallbackMul,
      multiplierLabel: mulLabel,
      seconds,
      topText: `${mulLabel} profit in ${seconds}s`,
      bottomText,
      confidence: 50,
      source: 'fallback',
    };
  }

  // Sample 5 candidate timestamps across video duration
  const fractions = [0.15, 0.25, 0.40, 0.60, 0.85];
  // Rotate angles: -24° (most common tilted phone angle for monitor recordings), 0° (flat), 24°
  const rotationAngles = [-24, 0];

  const tmpDir = path.join(path.dirname(videoPath), `.tmp_profit_${Date.now()}`);
  await mkdir(tmpDir, { recursive: true });

  const candidatePool: Array<{ multiplier: number; confidence: number; source: VideoProfitAnalysis['source'] }> = [];

  try {
    for (let fIdx = 0; fIdx < fractions.length; fIdx++) {
      const ts = duration * fractions[fIdx]!;

      for (const angle of rotationAngles) {
        const framePath = path.join(tmpDir, `f_${fIdx}_${angle}.jpg`);
        try {
          const vf = angle !== 0 ? `rotate=${angle}*PI/180:ow='hypot(iw,ih)':oh=ow` : 'null';
          await execFileAsync(ffmpeg, [
            '-ss', ts.toFixed(2),
            '-i', videoPath,
            '-vf', vf,
            '-frames:v', '1',
            '-q:v', '2',
            framePath,
            '-y',
          ]);
        } catch {
          continue;
        }

        if (!existsSync(framePath)) continue;

        try {
          const { stdout: ocrText } = await execFileAsync(tesseract, [
            framePath,
            'stdout',
            '--psm', '11',
          ]);

          const parsed = parseMultiplierFromText(ocrText);
          if (parsed && parsed.multiplier >= 1.2) {
            candidatePool.push({
              multiplier: parsed.multiplier,
              confidence: parsed.confidence,
              source: parsed.source ?? 'ocr-multiplier',
            });
            // If explicit phrase or corroborated match with 95% confidence found, early exit!
            if (parsed.confidence >= 95) break;
          }
        } catch {
          // Tesseract error on this frame, continue
        }
      }

      if (candidatePool.some(c => c.confidence >= 95)) break;
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  if (candidatePool.length > 0) {
    // Cluster candidates within +/- 15% delta
    const clusters: Array<{ multiplier: number; count: number; maxConfidence: number; source: VideoProfitAnalysis['source'] }> = [];
    for (const cand of candidatePool) {
      let matched = false;
      for (const cl of clusters) {
        const delta = Math.abs(cl.multiplier - cand.multiplier) / cl.multiplier;
        if (delta <= 0.18) {
          cl.count += 1;
          if (cand.confidence > cl.maxConfidence) {
            cl.maxConfidence = cand.confidence;
            cl.source = cand.source;
          }
          matched = true;
          break;
        }
      }
      if (!matched) {
        clusters.push({
          multiplier: cand.multiplier,
          count: 1,
          maxConfidence: cand.confidence,
          source: cand.source,
        });
      }
    }

    // Rank clusters by (count * 20 + maxConfidence)
    clusters.sort((a, b) => (b.count * 20 + b.maxConfidence) - (a.count * 20 + a.maxConfidence));
    const winner = clusters[0]!;

    const mulLabel = formatMultiplierString(winner.multiplier);
    return {
      multiplier: winner.multiplier,
      multiplierLabel: mulLabel,
      seconds,
      topText: `${mulLabel} profit in ${seconds}s`,
      bottomText,
      confidence: Math.min(99, winner.maxConfidence + (winner.count > 1 ? 5 : 0)),
      source: winner.source,
    };
  }

  // Graceful fallback if OCR completely failed on all frames and angles
  const fallbackMul = generateFallbackMultiplier(options.fallbackMultiplierMin, options.fallbackMultiplierMax);
  const mulLabel = formatMultiplierString(fallbackMul);
  return {
    multiplier: fallbackMul,
    multiplierLabel: mulLabel,
    seconds,
    topText: `${mulLabel} profit in ${seconds}s`,
    bottomText,
    confidence: 60,
    source: 'fallback',
  };
}
