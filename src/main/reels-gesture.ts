import { createHash } from 'node:crypto';

export interface ReelsDragVector {
  duration: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  amplitudeRatio: number;
}

/**
 * Device-aware vertical Reels/Search forward swipe vector.
 * - iPhone 7 Plus (414x736, Home button): keeps start above tab bar (<= 80%) and end below header (>= 16%).
 * - iPhone 11 Pro Max (414x896, Face ID / Home Indicator): keeps start safely above bottom Reels bar &
 *   Home Indicator (<= 75%) and end below notch/header (>= 17%) with >= 54% amplitude so tall cards
 *   never rubber-band snap back to the current video.
 */
export function createReelsDragVector(
  width: number,
  height: number,
  random: () => number,
  amplitudeScale = 1,
): ReelsDragVector {
  const isTallFaceIdScreen = height >= 812;
  const maxFromYRatio = isTallFaceIdScreen ? 0.76 : 0.80;
  const minToYRatio = isTallFaceIdScreen ? 0.17 : 0.16;
  const maxSafeSpan = maxFromYRatio - minToYRatio;

  const baseSpan = isTallFaceIdScreen ? 0.54 : 0.58;
  const desiredSpan = Math.min(maxSafeSpan, Math.max(0.50, baseSpan * amplitudeScale));
  const centerYRatio = isTallFaceIdScreen ? 0.465 : 0.48;

  const fromYRatio = Math.min(maxFromYRatio, centerYRatio + desiredSpan / 2);
  const toYRatio = Math.max(minToYRatio, fromYRatio - desiredSpan);
  const actualAmplitudeRatio = Number((fromYRatio - toYRatio).toFixed(4));

  const fromXRatio = 0.46 + random() * 0.08;
  const curveOffsetRatio = (random() - 0.5) * 0.06;

  return {
    duration: 0.25 + random() * 0.15,
    fromX: Math.round(width * fromXRatio),
    fromY: Math.round(height * fromYRatio),
    toX: Math.round(width * Math.min(0.56, Math.max(0.44, fromXRatio + curveOffsetRatio))),
    toY: Math.round(height * toYRatio),
    amplitudeRatio: actualAmplitudeRatio,
  };
}

interface ParsedCellBlock {
  xml: string;
  visible: boolean;
  y: number;
  height: number;
}

function extractNumericAttr(tag: string, attr: string): number | null {
  const match = new RegExp(`\\b${attr}="(-?\\d+(?:\\.\\d+)?)"`, 'u').exec(tag);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Finds the active on-screen video cell in iOS UICollectionView XML.
 * UICollectionView keeps off-screen previous (y = -736 / -896, visible="false")
 * and next cells mounted simultaneously; always picking the first cell in XML
 * order hashes the previous video instead of the visible one.
 */
function extractActiveVideoCellXml(source: string, viewportHeight = 896): string {
  const cellMarker = 'name="sundial-viewer-video-cell"';
  const candidates: ParsedCellBlock[] = [];
  let searchPos = 0;

  while (searchPos < source.length) {
    const markerIndex = source.indexOf(cellMarker, searchPos);
    if (markerIndex < 0) break;
    const cellStart = source.lastIndexOf('<XCUIElementTypeCell', markerIndex);
    const cellEnd = source.indexOf('</XCUIElementTypeCell>', markerIndex);
    if (cellStart >= 0 && cellEnd > cellStart) {
      const openTagEnd = source.indexOf('>', cellStart);
      const openTag = openTagEnd > cellStart ? source.slice(cellStart, openTagEnd + 1) : '';
      const y = extractNumericAttr(openTag, 'y') ?? 0;
      const h = extractNumericAttr(openTag, 'height') ?? viewportHeight;
      const visibleAttr = /\bvisible="(true|false)"/iu.exec(openTag)?.[1]?.toLowerCase();
      const visible = visibleAttr ? visibleAttr === 'true' : (y >= -40 && y < viewportHeight * 0.7);
      candidates.push({
        xml: source.slice(cellStart, cellEnd + '</XCUIElementTypeCell>'.length),
        visible,
        y,
        height: h,
      });
      searchPos = cellEnd + '</XCUIElementTypeCell>'.length;
    } else {
      searchPos = markerIndex + cellMarker.length;
    }
  }

  if (candidates.length > 0) {
    // Prefer visible cells whose top is near the viewport origin (0), not off-screen previous (y < -100)
    const ranked = [...candidates].sort((a, b) => {
      const aOnScreen = a.visible && a.y >= -60 && a.y < viewportHeight * 0.65;
      const bOnScreen = b.visible && b.y >= -60 && b.y < viewportHeight * 0.65;
      if (aOnScreen !== bOnScreen) return aOnScreen ? -1 : 1;
      if (a.visible !== b.visible) return a.visible ? -1 : 1;
      return Math.abs(a.y) - Math.abs(b.y);
    });
    return ranked[0]!.xml;
  }

  // Fallback for Search / Explore fullscreen video player (non-sundial cells):
  // filter out explicitly invisible elements so preloaded off-screen cards do not mask transitions.
  const visibleTags = [...source.matchAll(/<XCUIElementType(?:StaticText|Button|Other)[^>]+>/gu)]
    .map(m => m[0])
    .filter(tag => {
      if (/\bvisible="false"/iu.test(tag)) return false;
      const y = extractNumericAttr(tag, 'y');
      if (y !== null && (y < -20 || y > viewportHeight + 20)) return false;
      return true;
    });

  return visibleTags.length > 0 ? visibleTags.join('\n') : source;
}

export function fingerprintReelsSource(source: string, viewportHeight = 896): string {
  const relevantSource = extractActiveVideoCellXml(source, viewportHeight);

  const tokens = [...relevantSource.matchAll(
    /(?:name|label|value)="([^"]+)"/gu,
  )]
    .map(match => match[1]?.trim())
    .filter((value): value is string => Boolean(value))
    .filter(value => !constantReelsTokens.has(value));

  const payload = tokens.length > 0
    ? tokens.join('\n')
    : relevantSource.replace(/\s+(?:x|y|width|height|index)="[^"]*"/gu, '');
  return createHash('sha256').update(payload).digest('hex');
}

const constantReelsTokens = new Set([
  'sundial-viewer-video-cell',
  'ufi-like-button',
  'like-button',
  'unlike-button',
  'ufi-comment-button',
  'comment-button',
  'repost-button',
  'ufi-send-button',
  'send-button',
  'more-options-button',
  'mainfeed-tab',
  'reels-tab',
  'direct-inbox-tab',
  'explore-tab',
  'profile-tab',
]);
