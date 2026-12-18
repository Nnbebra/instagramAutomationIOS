import { PNG } from 'pngjs';
import { parseXmlNodes } from './dom/fast-xml-index.js';
import type { TimedFrameFingerprint } from './media-identity.js';
import { computeImageDHash, computeImagePHash, type CropRect } from './video-visual-fingerprint.js';

export interface InstagramReelPlayer {
  accountHandle: string;
  playbackPercent: number;
  viewport: CropRect;
  video: CropRect;
}

function contains(outer: CropRect, inner: CropRect): boolean {
  // WDA reports the full-screen iPhone Reel cell at y=1 with a 736-point
  // height inside a 736-point application window. Allow one point for that
  // accessibility-bound rounding while still rejecting materially clipped UI.
  const edgeRoundingTolerance = 1;
  return inner.width > 0 && inner.height > 0
    && inner.x >= outer.x - edgeRoundingTolerance && inner.y >= outer.y - edgeRoundingTolerance
    && inner.x + inner.width <= outer.x + outer.width + edgeRoundingTolerance
    && inner.y + inner.height <= outer.y + outer.height + edgeRoundingTolerance;
}

/** Read the actual Reel player bounds and playback position from a WDA snapshot. */
export function readInstagramReelPlayer(xml: string): InstagramReelPlayer | null {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const application = nodes.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  const cells = nodes.filter(node => node.type === 'XCUIElementTypeCell' && node.name === 'sundial-viewer-video-cell');
  if (application.length !== 1 || cells.length !== 1 || nodes.some(node => node.type === 'XCUIElementTypeAlert')) return null;
  const viewport = application[0]!;
  const cell = cells[0]!;
  if (!contains(viewport, cell)) return null;
  const authors = nodes.flatMap(node => {
    if (node.type !== 'XCUIElementTypeOther' || !contains(cell, node)) return [];
    const author = /^(?:Автор видео Reels|Reel by)\s+@?([a-z0-9_.]{1,30})\.?$/iu.exec(node.name);
    return author ? [{ accountHandle: author[1]!.replace(/\.$/u, '').toLowerCase(), node }] : [];
  });
  if (authors.length !== 1 || !authors[0]!.accountHandle) return null;
  const { accountHandle, node: video } = authors[0]!;
  const progress = nodes.flatMap(node => {
    if (!contains(video, node) || node.height > 12) return [];
    const percent = /^(?:Просмотр видео:|Video (?:playback|progress):)\s+(\d{1,3})(?:\s+процент\S*|\s+per cent|\s*%)$/iu.exec(node.name);
    return percent && Number(percent[1]) <= 100 ? [Number(percent[1])] : [];
  });
  const hasShortReelControls = process.env.LOCAL_IPHONE_EDITION === '1'
    && progress.length === 0
    && !nodes.some(node => /^(?:Просмотр видео:|Video (?:playback|progress):)/iu.test(node.name))
    && nodes.some(node => node.type === 'XCUIElementTypeButton'
      && ['send-button', 'ufi-send-button'].includes(node.name) && contains(cell, node));
  if (progress.length !== 1 && !hasShortReelControls) return null;
  return {
    accountHandle,
    playbackPercent: progress[0] ?? 0,
    viewport: { x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height },
    video: { x: video.x, y: video.y, width: video.width, height: video.height },
  };
}

/** Fingerprint the player interior. The caller must bind samples to a post ID. */
export function fingerprintInstagramReelFrame(
  player: InstagramReelPlayer,
  screenshot: Buffer,
  atSeconds: number,
): TimedFrameFingerprint {
  const { viewport, video } = player;
  const png = PNG.sync.read(screenshot);
  const sx = png.width / viewport.width;
  const sy = png.height / viewport.height;
  if (!contains(viewport, video) || !Number.isFinite(sx / sy) || Math.abs(sx / sy - 1) > 0.04
      || !Number.isFinite(atSeconds) || atSeconds < 0) {
    throw new Error('Reel screenshot does not match the observed player geometry or sample time.');
  }
  const crop = {
    x: Math.round((video.x - viewport.x + video.width * 0.12) * sx),
    y: Math.round((video.y - viewport.y + video.height * 0.10) * sy),
    width: Math.floor(video.width * 0.76 * sx),
    height: Math.floor(video.height * 0.66 * sy),
  };
  const size = Math.min(crop.width, crop.height);
  const square = {
    x: crop.x + Math.floor((crop.width - size) / 2),
    y: crop.y + Math.floor((crop.height - size) / 2),
    width: size,
    height: size,
  };
  const hash = computeImageDHash(screenshot, crop);
  const pHash = computeImagePHash(screenshot, crop);
  return {
    atSeconds, hash, pHash, squarePHash: computeImagePHash(screenshot, square),
    informative: hash !== '0000000000000000' && hash !== 'ffffffffffffffff',
  };
}
