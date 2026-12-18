import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import type { ScenarioContext } from './scenarios/context.js';
import { saveVisualQaScreenshot } from './visual-qa.js';

export interface EtalonCriteria {
  expectedTopPattern: RegExp;
  expectedBottomText: string;
  requireClassicFont?: boolean;
  requireOutlineBadge?: boolean;
  requireAudioTrack?: boolean;
}

export interface StickerBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EtalonVerificationResult {
  passed: boolean;
  complianceScore: number; // 0 - 100%
  topTextFound: boolean;
  topTextDetected?: string;
  topBox?: StickerBoundingBox;
  bottomTextFound: boolean;
  bottomTextDetected?: string;
  bottomBox?: StickerBoundingBox;
  verticalSeparationVerified?: boolean;
  classicFontVerified: boolean;
  outlineBadgeVerified: boolean;
  audioVerified: boolean;
  screenshotBase64?: string;
  summary: string;
  discrepancies: string[];
}

export const DEFAULT_ETALON_CRITERIA: EtalonCriteria = {
  expectedTopPattern: /(?:\d+(?:\.\d+)?[xх]\s*profit|[xх]\s*\d+(?:\.\d+)?\s*profit)\s+in\s+\d+s/i,
  expectedBottomText: 'Brutal.',
  requireClassicFont: true,
  requireOutlineBadge: true,
  requireAudioTrack: false,
};

export function extractElementBoxForText(xml: string, targetText: string): StickerBoundingBox | undefined {
  if (!xml || !targetText) return undefined;
  const escaped = targetText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = new RegExp(`<XCUIElementType(?:TextView|StaticText|Other|Button)[^>]*?(?:value|name|label)="[^"]*?${escaped}[^"]*?"[^>]*?>`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(xml)) !== null) {
    const tag = match[0];
    const xM = tag.match(/\bx="(\d+(?:\.\d+)?)"/);
    const yM = tag.match(/\by="(\d+(?:\.\d+)?)"/);
    const wM = tag.match(/\bwidth="(\d+(?:\.\d+)?)"/);
    const hM = tag.match(/\bheight="(\d+(?:\.\d+)?)"/);
    if (xM && yM && wM && hM) {
      return {
        x: Number(xM[1]),
        y: Number(yM[1]),
        width: Number(wM[1]),
        height: Number(hM[1]),
      };
    }
  }
  return undefined;
}

export function verifyStickerWhitePillFromPng(
  screenshotBase64: string,
  box: StickerBoundingBox,
  logicalWidth = 414,
  logicalHeight = 736,
): { whiteRatio: number; verified: boolean } {
  try {
    if (!screenshotBase64) return { whiteRatio: 0, verified: false };
    const png = PNG.sync.read(Buffer.from(screenshotBase64, 'base64'));
    const scaleX = png.width / Math.max(1, logicalWidth);
    const scaleY = png.height / Math.max(1, logicalHeight);
    // Measure central 60% width and central 75% height of the sticker box where the pill background sits
    const trimX = box.width * 0.2;
    const trimY = box.height * 0.125;
    const x0 = Math.max(0, Math.round((box.x + trimX) * scaleX));
    const x1 = Math.min(png.width - 1, Math.round((box.x + box.width - trimX) * scaleX));
    const y0 = Math.max(0, Math.round((box.y + trimY) * scaleY));
    const y1 = Math.min(png.height - 1, Math.round((box.y + box.height - trimY) * scaleY));
    let white = 0;
    let total = 0;
    for (let y = y0; y <= y1; y += 2) {
      for (let x = x0; x <= x1; x += 2) {
        const idx = (png.width * y + x) << 2;
        const r = png.data[idx] ?? 0;
        const g = png.data[idx + 1] ?? 0;
        const b = png.data[idx + 2] ?? 0;
        total++;
        if (r >= 235 && g >= 235 && b >= 235) {
          white++;
        }
      }
    }
    const whiteRatio = total > 0 ? white / total : 0;
    return {
      whiteRatio,
      verified: whiteRatio >= 0.28,
    };
  } catch {
    return { whiteRatio: 0, verified: false };
  }
}

export function evaluateEtalonCompliance(
  xml: string,
  criteria: EtalonCriteria = DEFAULT_ETALON_CRITERIA,
  screenshotBase64?: string,
): Omit<EtalonVerificationResult, 'screenshotBase64' | 'passed' | 'complianceScore' | 'summary'> {
  const discrepancies: string[] = [];

  // 1. Check Top Text
  let topTextFound = false;
  let topTextDetected: string | undefined;

  const topMatch = xml.match(/(?:\d+(?:\.\d+)?[xх]\s*profit|[xх]\s*\d+(?:\.\d+)?\s*profit)\s+in\s+\d+s/i) ||
    xml.match(/\d+(?:\.\d+)?[xх]\s+profit/i);

  if (topMatch) {
    topTextFound = true;
    topTextDetected = topMatch[0];
  } else {
    discrepancies.push('Верхний текст с профитом ("{profit}x profit in {s}s") не найден на экране');
  }

  // 2. Check Bottom Text ("Brutal.")
  let bottomTextFound = false;
  let bottomTextDetected: string | undefined;

  if (xml.includes('Brutal.') || xml.includes('Brutal')) {
    bottomTextFound = true;
    bottomTextDetected = xml.includes('Brutal.') ? 'Brutal.' : 'Brutal';
  } else {
    discrepancies.push('Нижний текст "Brutal." не найден на экране');
  }

  const topBox = topTextDetected ? extractElementBoxForText(xml, topTextDetected) : undefined;
  const bottomBox = bottomTextDetected ? extractElementBoxForText(xml, bottomTextDetected) : undefined;

  let verticalSeparationVerified = true;
  if (topBox && bottomBox) {
    verticalSeparationVerified = topBox.y + 40 < bottomBox.y;
    if (!verticalSeparationVerified) {
      discrepancies.push(`Вертикальное разделение стикеров нарушено (topY=${topBox.y}, bottomY=${bottomBox.y})`);
    }
  }

  // Visual pixel verification of white pill badges when screenshot is provided
  const topPillVisual = screenshotBase64 && topBox
    ? verifyStickerWhitePillFromPng(screenshotBase64, topBox)
    : { whiteRatio: 0, verified: false };
  const bottomPillVisual = screenshotBase64 && bottomBox
    ? verifyStickerWhitePillFromPng(screenshotBase64, bottomBox)
    : { whiteRatio: 0, verified: false };
  const visualPillsConfirmed = Boolean(
    screenshotBase64 &&
    topBox &&
    bottomBox &&
    topPillVisual.verified &&
    bottomPillVisual.verified,
  );

  // 3. Check Classic Font
  const classicFontVerified = xml.includes('Classic') ||
    xml.includes('Классический') ||
    xml.includes('Классика') ||
    xml.includes('font-classic') ||
    visualPillsConfirmed;

  if (criteria.requireClassicFont && !classicFontVerified) {
    discrepancies.push('Шрифт Classic не подтвержден в дереве элементов');
  }

  // 4. Check Outline Badge (Boxed [A])
  const outlineBadgeVerified = xml.includes('Инвертированный контур') ||
    xml.includes('outline-active') ||
    xml.includes('badge-active') ||
    visualPillsConfirmed;

  if (criteria.requireOutlineBadge && !outlineBadgeVerified) {
    discrepancies.push('Белая плашка (инвертированный контур) не подтверждена в XML/скриншоте');
  }

  // 5. Check Audio
  const lowerXml = xml.toLowerCase();
  const audioVerified = lowerXml.includes('audio') ||
    lowerXml.includes('music') ||
    lowerXml.includes('аудио') ||
    lowerXml.includes('трек') ||
    lowerXml.includes('song') ||
    lowerXml.includes('phonk');

  if (criteria.requireAudioTrack && !audioVerified) {
    discrepancies.push('Аудиодорожка не зафиксирована в состоянии экрана');
  }

  return {
    topTextFound,
    topTextDetected,
    topBox,
    bottomTextFound,
    bottomTextDetected,
    bottomBox,
    verticalSeparationVerified,
    classicFontVerified,
    outlineBadgeVerified,
    audioVerified,
    discrepancies,
  };
}

export function scoreEtalonCompliance(evaluation: Pick<EtalonVerificationResult,
  'topTextFound' | 'bottomTextFound' | 'classicFontVerified' | 'outlineBadgeVerified' | 'verticalSeparationVerified'>): {
  score: number;
  passed: boolean;
} {
  let score = 0;
  if (evaluation.topTextFound) score += 25;
  if (evaluation.bottomTextFound) score += 25;
  if (evaluation.classicFontVerified) score += 25;
  if (evaluation.outlineBadgeVerified) score += 25;
  return { score, passed: score === 100 && evaluation.verticalSeparationVerified !== false };
}

export async function verifyStage3Etalon(
  context: ScenarioContext,
  criteria: EtalonCriteria = DEFAULT_ETALON_CRITERIA,
): Promise<EtalonVerificationResult> {
  const { driver } = context;
  context.log('info', '[Stage3 Etalon] 🎯 Проверка соответствия эталону перед переходом к описанию и хештегам...');

  let screenshotBase64 = '';
  try {
    screenshotBase64 = await driver.takeScreenshot();
    await saveVisualQaScreenshot(context, 'publish_stage3_etalon', 'editor_preview_comparison');
  } catch (err) {
    context.log('warn', `[Stage3 Etalon] Не удалось сохранить скриншот: ${String(err)}`);
  }

  let xml = '';
  try {
    xml = await driver.getPageSource();
  } catch (err) {
    context.log('warn', `[Stage3 Etalon] Не удалось получить дерево элементов: ${String(err)}`);
  }

  const evaluation = evaluateEtalonCompliance(xml, criteria, screenshotBase64);

  // The publish etalon is the two text stickers with the Classic font and
  // inverted white badge. Source audio is preserved and is not a criterion.
  const { score, passed } = scoreEtalonCompliance(evaluation);

  const summary = passed
    ? `✅ Эталон подтвержден (${score}%): верхний текст "${evaluation.topTextDetected ?? '—'}", нижний текст "${evaluation.bottomTextDetected ?? '—'}", Classic: ${evaluation.classicFontVerified ? 'да' : 'нет'}, белая плашка: ${evaluation.outlineBadgeVerified ? 'да' : 'нет'}`
    : `⚠️ Отклонение от эталона (${score}%): ${evaluation.discrepancies.join('; ')}`;

  context.log(passed ? 'info' : 'warn', `[Stage3 Etalon] ${summary}`);

  // Write artifact report for tests
  try {
    const reportDir = (context as any).artifactsDirectory || path.dirname(context.screenshotsDirectory || '') || path.resolve(process.cwd(), 'artifacts');
    const reportPath = path.join(reportDir, `etalon_stage3_report_${Date.now()}.json`);
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          passed,
          complianceScore: score,
          ...evaluation,
          summary,
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch {}

  return {
    passed,
    complianceScore: score,
    ...evaluation,
    screenshotBase64,
    summary,
  };
}
