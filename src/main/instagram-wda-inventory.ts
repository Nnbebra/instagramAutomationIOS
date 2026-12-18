import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';
import { parseInstagramProfileHeader } from './instagram-profile-header.js';
import type { InstagramInventoryAdapter, InstagramInventoryPage, InstagramInventorySurface } from './instagram-profile-inventory.js';
import { readInstagramReelPlayer } from './instagram-reel-player.js';
import { readInstagramGridPost, readInstagramOpenedPostContext } from './instagram-post-context.js';
import { captureOpenedInstagramGridVideoEvidence, captureOpenedInstagramPostVisualAnchor, captureOpenedInstagramReelEvidence, InstagramReelCycleAnchorMismatchError, prepareInstagramClipboardMarker,
  readOpenedInstagramPostId, restoreInstagramClipboardMarker, type OpenedInstagramReelEvidence, type PostVisualAnchor } from './instagram-wda-reel-link.js';
import { activeAppInfo, waitForInstagramForeground } from './target-app-activator.js';
import { createTrustedIpadFrameProvider, type TrustedIpadFrameProvider } from './ipad-fast-frame-provider.js';
import type { Driver } from './scenarios/context.js';
import { computeHammingDistance } from './video-visual-fingerprint.js';
import { PNG } from 'pngjs';
import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const INSTAGRAM_BUNDLE_ID = 'com.burbn.instagram';

/** Tile selectors observed on both profile surfaces. Their positions are not post IDs. */
export function visibleInstagramProfileTiles(xml: string, surface: InstagramInventorySurface) {
  const nodes = parseXmlNodes(xml);
  const grid = surface === 'profile-video-grid';
  const container = nodes.filter(node => (node.visible || (node.width > 0 && node.height > 0)) && (grid
    ? node.type === 'XCUIElementTypeCollectionView' && ['profile', 'self_profile'].includes(node.name)
    : node.type === 'XCUIElementTypeButton' && node.name === 'reels-grid-view'));
  if (container.length !== 1) return [];
  const bounds = container[0]!;
  return nodes.filter(node => node.visible && node.width > 0 && node.height > 0
    && (grid ? node.type === 'XCUIElementTypeButton' && node.name === 'media-thumbnail-cell'
      : node.type === 'XCUIElementTypeCell' && node.name === 'reels-video-thumbnail')
    && node.x + node.width > bounds.x && node.x < bounds.x + bounds.width
    && node.y + node.height > bounds.y && node.y < bounds.y + bounds.height);
}

const selectedReels = 'ig_icon_reels_pano_prism_filled_24';
const selectedGrid = 'ig_icon_photo_grid_tall_filled_24';
const isSelectedProfileTab = (name: string, expected: string) => name === expected || (process.env.LOCAL_IPHONE_EDITION === '1' && expected === selectedReels && name === 'ig_icon_reels_tall_ufi_filled_24');
const tileKey = (tile: { x: number; y: number; width: number; height: number }) =>
  [tile.x, tile.y, tile.width, tile.height].join(':');

/** Re-anchor only when the complete thumbnail pixels match uniquely in both views. */
export function matchProfileTileByPixels(beforePng: Buffer, afterPng: Buffer,
  before: ReturnType<typeof instagramProfileTileViewport>, after: ReturnType<typeof instagramProfileTileViewport>,
  target: IndexedXmlNode): IndexedXmlNode | null {
  try {
    const a = PNG.sync.read(beforePng), b = PNG.sync.read(afterPng);
    if (a.width !== b.width || a.height !== b.height || before.screen.width !== after.screen.width
      || before.screen.height !== after.screen.height) return null;
    const pixels = (img: PNG, tile: IndexedXmlNode, screen: typeof before.screen, dx = 0, dy = 0): Buffer | null => {
      const sx = img.width / screen.width, sy = img.height / screen.height;
      // Two interior square regions avoid thumbnail borders and bottom overlays.
      const coreWidth = Math.floor(tile.width * 0.6 / 8) * 8, coreHeight = coreWidth;
      const x = Math.round((tile.x - screen.x + Math.floor((tile.width - coreWidth) / 2)) * sx) + dx;
      const width = Math.round(coreWidth * sx), height = Math.round(coreHeight * sy);
      const rows: Buffer[] = [];
      for (const offset of [0.1, 0.35]) {
        const y = Math.round((tile.y - screen.y + Math.floor(tile.height * offset)) * sy) + dy;
        if (x < 0 || y < 0 || width < 16 || height < 16 || x + width > img.width || y + height > img.height) return null;
        for (let row = y; row < y + height; row++) rows.push(img.data.subarray((row * img.width + x) * 4, (row * img.width + x + width) * 4));
      }
      return Buffer.concat(rows);
    };
    const targetPixels = pixels(a, target, before.screen);
    const same = (other: Buffer | null): boolean => {
      if (!targetPixels || !other || targetPixels.length !== other.length) return false;
      let total = 0;
      let outliers = 0;
      for (let i = 0; i < other.length; i++) {
        const delta = Math.abs(targetPixels[i]! - other[i]!);
        if (delta > 16) return false;
        if (delta > 2) outliers += 1;
        total += delta;
      }
      return outliers <= Math.max(2, Math.floor(other.length * 0.0001)) && total / other.length <= 0.02;
    };
    if (!targetPixels) return null;
    let min = 255, max = 0;
    for (let i = 0; i < targetPixels.length; i++) {
      if (i % 4 === 3) continue;
      min = Math.min(min, targetPixels[i]!); max = Math.max(max, targetPixels[i]!);
    }
    if (max - min < 32 || before.tiles.filter(tile => same(pixels(a, tile, before.screen))).length !== 1) return null;
    const matches = after.tiles.filter(tile => tile.type === target.type && tile.name === target.name
      && tile.label === target.label && Math.abs(tile.width - target.width) <= 2 && Math.abs(tile.height - target.height) <= 2
      && [-2, -1, 0, 1, 2].some(dy => [-2, -1, 0, 1, 2].some(dx => same(pixels(b, tile, after.screen, dx, dy)))));
    return matches.length === 1 ? matches[0]! : null;
  } catch { return null; }
}

/** Detect a visible drafts entry without opening or treating draft media as published history. */
export function hasVisibleInstagramDraftEntry(xml: string): boolean {
  return parseXmlNodes(xml).some(node => node.visible
    && (node.name === 'open-drafts' || /^черновики$/iu.test(node.label.trim())));
}

/** A stalled gesture is not an end marker; require the observed profile scrollbar at 100%. */
export function instagramProfileScrollAtEnd(xml: string): boolean {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  if (nodes.some(node => node.type === 'XCUIElementTypeActivityIndicator' || node.type === 'XCUIElementTypeAlert')) return false;
  const scrollbars = nodes.flatMap(node => {
    const name = node.name.replace(/\s+/gu, ' ');
    const value = node.value.replace(/\s+/gu, ' ').trim();
    const pages = /^(?:Вертикальная полоса прокрутки|Vertical scroll bar),\s*(\d+)\s*(?:страниц\p{L}*|pages?)$/iu.exec(name);
    const percent = /^(\d{1,3})\s*%$/u.exec(value);
    return pages && percent && Number(percent[1]) <= 100
      ? [{ pages: Number(pages[1]), percent: Number(percent[1]) }] : [];
  });
  return scrollbars.length === 1 && (scrollbars[0]!.percent === 100
    || (scrollbars[0]!.pages === 1 && scrollbars[0]!.percent === 0));
}

export function instagramProfileTileViewport(
  xml: string,
  surface: InstagramInventorySurface,
  allowScrolledHeader = false,
) {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const roots = nodes.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  const selected = surface === 'profile-reels-tab' ? selectedReels : selectedGrid;
  const tabs = nodes.filter(node => node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selected));
  const surfaceTiles = visibleInstagramProfileTiles(xml, surface);
  const scrolledSurfaceActive = allowScrolledHeader && process.env.LOCAL_IPHONE_EDITION === '1'
    && tabs.length === 0 && surfaceTiles.length > 0;
  if (roots.length !== 1 || (tabs.length !== 1 && !scrolledSurfaceActive) || nodes.some(node => node.type === 'XCUIElementTypeAlert')) {
    throw new Error(`The selected Instagram profile surface is not confirmed: ${surface}.`);
  }
  const screen = roots[0]!;
  const top = tabs.length === 1 ? Math.max(screen.y, tabs[0]!.y + tabs[0]!.height) : screen.y + 98;
  const tabBar = process.env.LOCAL_IPHONE_EDITION === '1'
    ? nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab'
      && node.y > screen.y + screen.height * 0.75)
    : [];
  const bottomLimit = tabBar.length === 1 ? Math.min(screen.y + screen.height, tabBar[0]!.y) : screen.y + screen.height;
  // iPhone WDA rounds the rightmost 138.5-point column up to 139 points,
  // placing its reported right edge one point outside the 414-point screen.
  // Its tappable center and interior pixels are still fully on-screen.
  const horizontalTolerance = process.env.LOCAL_IPHONE_EDITION === '1' ? 1 : 0;
  const tiles = surfaceTiles
    .filter(tile => tile.x >= screen.x - horizontalTolerance && tile.x + tile.width <= screen.x + screen.width + horizontalTolerance
      && tile.y >= top && tile.y + tile.height <= bottomLimit)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return { screen, top, tiles };
}

/** Keep pagination gestures above Instagram's bottom navigation bar. */
export function profilePaginationGesture(screen: { y: number; height: number }, top: number, tileHeight: number) {
  const bottom = screen.y + screen.height - Math.max(64, Math.round(screen.height * 0.09));
  const available = bottom - top;
  if (available < 90) throw new Error('No safe overlapping scroll region for profile pagination.');
  const step = Math.min(Math.floor(available * 0.45), Math.floor(tileHeight * 0.8));
  const endY = top + Math.floor(available * 0.25);
  return { startY: endY + step, endY };
}

/** Start searching below a tall profile header without touching the bottom navigation. */
export function profileAnchorSearchGesture(screen: { y: number; height: number }, top: number, tileHeight: number) {
  const available = screen.y + screen.height - Math.max(64, Math.round(screen.height * 0.09)) - top;
  return available >= 90 ? profilePaginationGesture(screen, top, tileHeight)
    : { startY: screen.y + Math.floor(screen.height * 0.60), endY: screen.y + Math.floor(screen.height * 0.40) };
}

/** A profile shell is verified by its exact owner and selected surface even if
 * the next tile is clipped by the viewport and cannot yet be opened safely. */
export function isVerifiedInstagramProfileSurface(xml: string, expectedHandle: string,
  surface: InstagramInventorySurface, requireSurface = true): boolean {
  if (parseInstagramProfileHeader(xml)?.handle !== expectedHandle) return false;
  if (!requireSurface) return true;
  try {
    instagramProfileTileViewport(xml, surface);
    return true;
  } catch {
    return false;
  }
}

/** When a scrolled tile returns via Back on iPhone, the header handle can sit
 * above the viewport while own-profile chrome, selected tab, and tiles prove
 * the exact own profile surface before readPage scrolls back to the header. */
export function isScrolledOwnProfileSurface(xml: string, surface: InstagramInventorySurface): boolean {
  if (process.env.LOCAL_IPHONE_EDITION !== '1') return false;
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const screens = nodes.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  if (screens.length !== 1) return false;
  if (nodes.some(node => node.type === 'XCUIElementTypeAlert' || node.name === 'bottom_sheet_background'
    || node.name === 'ig-partial-modal-sheet-view-controller-content')) {
    return false;
  }
  const ownProfileChrome = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-add-button').length === 1
    && nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-more-button').length === 1
    && nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab').length === 1;
  if (!ownProfileChrome) return false;
  const selected = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
  const tabs = nodes.filter(node => node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selected));
  return tabs.length === 1 && visibleInstagramProfileTiles(xml, surface).length > 0;
}

/** After WDA foregrounding, Instagram may restore a different scroll offset.
 * Re-anchor coordinates only when the exact profile counter proves there is
 * exactly one published post and the selected surface exposes exactly one tile. */
export function resolveUniqueProfileTileAfterAppSwitch(xml: string, expectedHandle: string,
  surface: InstagramInventorySurface, priorTilePosition: string): IndexedXmlNode | null {
  if (parseInstagramProfileHeader(xml)?.handle !== expectedHandle
      || parseInstagramProfileHeader(xml)?.exactPostCount !== 1) return null;
  let viewport: ReturnType<typeof instagramProfileTileViewport>;
  try { viewport = instagramProfileTileViewport(xml, surface); } catch { return null; }
  const prior = viewport.tiles.filter(tile => tileKey(tile) === priorTilePosition);
  if (prior.length === 1) return prior[0]!;
  const observed = visibleInstagramProfileTiles(xml, surface);
  if (viewport.tiles.length === 1 && observed.length === 1) return viewport.tiles[0]!;
  // On iPad the sole Reel can extend below the viewport while its owner
  // counter remains visible. Scrolling enough to show the whole tile hides
  // that counter, so open only a large, unobstructed visible portion instead.
  if (surface !== 'profile-reels-tab' || viewport.tiles.length !== 0 || observed.length !== 1) return null;
  const tile = observed[0]!;
  const escapedOwner = expectedHandle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (!new RegExp(`^(?:Видео Reels от|Reel by|Reel from)\\s+@?${escapedOwner}(?:\\s*[—–-]|$)`, 'iu').test(tile.label.trim())) return null;
  const bottom = viewport.screen.y + viewport.screen.height;
  const visibleTop = Math.max(tile.y, viewport.top);
  const visibleBottom = Math.min(tile.y + tile.height, bottom);
  if (!tile.enabled || tile.x < viewport.screen.x || tile.x + tile.width > viewport.screen.x + viewport.screen.width
      || visibleBottom - visibleTop < 96) return null;
  return tile;
}

/** Move only far enough to expose the sole clipped tile. A full-height swipe
 * can hide the owner header and selected tab before they can be re-verified. */
export function singleProfileTileRevealDistance(xml: string, expectedHandle: string,
  surface: InstagramInventorySurface): number | null {
  if (parseInstagramProfileHeader(xml)?.handle !== expectedHandle
      || parseInstagramProfileHeader(xml)?.exactPostCount !== 1) return null;
  let viewport: ReturnType<typeof instagramProfileTileViewport>;
  try { viewport = instagramProfileTileViewport(xml, surface); } catch { return null; }
  if (viewport.tiles.length !== 0) return null;
  const tiles = visibleInstagramProfileTiles(xml, surface);
  if (tiles.length !== 1) return null;
  const tile = tiles[0]!;
  const bottom = viewport.screen.y + viewport.screen.height;
  if (tile.y < viewport.top || tile.y >= bottom || tile.y + tile.height <= bottom) return null;
  const overflow = tile.y + tile.height - bottom;
  const selected = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
  const tab = parseXmlNodes(xml).filter(node => node.visible && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selected));
  if (tab.length !== 1) return null;
  const maxDistance = Math.min(Math.floor(viewport.screen.height * 0.2), Math.floor(tab[0]!.y - viewport.screen.y - 12));
  if (maxDistance < 24) return null;
  return Math.min(maxDistance, Math.max(24, overflow + 12));
}

export { readInstagramGridPost } from './instagram-post-context.js';

export type InstagramGridTileKind = 'video' | 'non-video' | 'unknown';

export class InstagramGridVideoLinkUnavailableError extends Error {
  constructor(cause: unknown) {
    super('A confirmed Instagram grid video has no Copy link action.', { cause });
    this.name = 'InstagramGridVideoLinkUnavailableError';
  }
}

export class InstagramGridVideoAnchorUnboundError extends Error {
  constructor(cause: unknown) {
    super('A confirmed owner-labelled grid Reel has an unbound pause anchor.', { cause });
    this.name = 'InstagramGridVideoAnchorUnboundError';
  }
}

export function bindInstagramGridVideoEvidence(evidence: OpenedInstagramReelEvidence): {
  postId: string;
  accountHandle: string;
  kind: 'video';
  reelEvidence: OpenedInstagramReelEvidence;
} {
  return { ...evidence, kind: 'video', reelEvidence: evidence };
}

/** A sole published post that is independently confirmed as one Reel on both
 * profile surfaces has a unique canonical ID even when Instagram omits Copy
 * link from the landscape grid viewer. This must never generalize to a profile
 * with more than one post or more than one captured Reel. */
export function resolveUniqueGridReelAssociation(input: {
  exactProfilePostCount: number | null;
  gridTileKind: InstagramGridTileKind;
  gridAccountHandle: string;
  targetHandle: string;
  reels: Array<{ postId: string; accountHandle: string }>;
}): string | null {
  const target = input.targetHandle.replace(/^@+/u, '').trim().toLowerCase();
  const gridOwner = input.gridAccountHandle.replace(/^@+/u, '').trim().toLowerCase();
  if (input.exactProfilePostCount !== 1 || input.gridTileKind !== 'video'
      || !target || gridOwner !== target || input.reels.length !== 1) return null;
  const reel = input.reels[0]!;
  return reel.accountHandle.replace(/^@+/u, '').trim().toLowerCase() === target
    && /^[A-Za-z0-9_-]+$/u.test(reel.postId) ? reel.postId : null;
}

export function resolveUniqueGridReelAssociationAfterFailure(
  error: unknown,
  input: Parameters<typeof resolveUniqueGridReelAssociation>[0],
): string | null {
  const isLinkUnavailable = error instanceof InstagramGridVideoLinkUnavailableError
    || (error instanceof Error && error.message.includes('Instagram copy-link action is not visible.'));
  const isAnchorUnbound = error instanceof InstagramGridVideoAnchorUnboundError
    || error instanceof InstagramReelCycleAnchorMismatchError;
  if (!isLinkUnavailable && !isAnchorUnbound) return null;
  return resolveUniqueGridReelAssociation(input);
}

/** Classify a profile tile only when Instagram explicitly labels its media type and owner. */
export function classifyInstagramGridTileLabel(label: string, expectedHandle: string): InstagramGridTileKind {
  const owner = expectedHandle.replace(/^@+/u, '').trim().toLowerCase();
  if (!/^[a-z0-9_.]{1,30}$/u.test(owner)) return 'unknown';
  const escapedOwner = owner.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const suffix = '(?:\\b|[,.:;]|$)';
  const hasOwner = (prefix: string) => new RegExp(`^(?:${prefix})\\s+@?${escapedOwner}${suffix}`, 'iu').test(label.trim());
  if (hasOwner('video by|reel by|reel from|видео от|видео reels от|видео автора|автор видео:')) return 'video';
  // A generic carousel may contain video slides even when its cover is a photo.
  if (hasOwner('photo by|фото от|фотография от')) {
    return 'non-video';
  }
  return 'unknown';
}

async function touch(driver: Driver, x: number, y: number, endY = y) {
  await driver.performActions([{ type: 'pointer', id: 'profile-reels', parameters: { pointerType: 'touch' }, actions: [
    { type: 'pointerMove', duration: 0, x, y }, { type: 'pointerDown', button: 0 },
    ...(endY === y
      ? [{ type: 'pause' as const, duration: 80 }]
      : [{ type: 'pointerMove' as const, duration: 550, x, y: endY }]),
    { type: 'pointerUp', button: 0 },
  ] }]);
  await driver.releaseActions();
}

/** Prefer XCTest's accessibility click for a post tile. Coordinate touch actions
 * can be interpreted as a long press by some WDA/iOS combinations. */
export async function clickInstagramProfileTile(
  driver: Driver,
  tile: { type: string; name: string; x: number; y: number; width: number; height: number },
): Promise<void> {
  const nodes = parseXmlNodes(await driver.getPageSource());
  const current = nodes.filter(node => node.visible && node.enabled
    && node.type === tile.type && node.name === tile.name && node.x === tile.x && node.y === tile.y
    && node.width === tile.width && node.height === tile.height);
  if (current.length !== 1) {
    throw new Error('The exact Instagram profile tile is not uniquely accessible.');
  }
  // WDA element.click() can return success without dispatching a tap to the
  // Instagram collection cell. Use XCTest's native tap at the already
  // verified center of that exact visible cell instead.
  const apps = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  if (apps.length !== 1) throw new Error('The Instagram viewport is not unique before the profile tile tap.');
  const screen = apps[0]!;
  const tabBar = process.env.LOCAL_IPHONE_EDITION === '1'
    ? nodes.filter(node => node.visible && node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab'
      && node.y > screen.y + screen.height * 0.75)
    : [];
  const bottomLimit = tabBar.length === 1 ? Math.min(screen.y + screen.height, tabBar[0]!.y) : screen.y + screen.height;
  const visibleTop = Math.max(tile.y, screen.y);
  const visibleBottom = Math.min(tile.y + tile.height, bottomLimit);
  if (visibleBottom - visibleTop < 96) throw new Error('The Instagram profile tile has too little visible area to tap safely.');
  const x = tile.x + Math.floor(tile.width / 2);
  const y = visibleTop + Math.floor((visibleBottom - visibleTop) / 2);
  if (nodes.some(node => node.visible && node.enabled && node.type === 'XCUIElementTypeButton'
      && node.name !== 'reels-grid-view' && node.name !== tile.name
      && node.x <= x && x < node.x + node.width && node.y <= y && y < node.y + node.height)) {
    throw new Error('An Instagram control overlaps the profile tile tap point.');
  }
  await driver.execute('mobile: tap', {
    x,
    y,
    duration: 0.15,
  });
}

export async function swipeProfileContentDown(driver: Driver, screen: { x: number; y: number; width: number; height: number }, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const x = screen.x + Math.floor(screen.width / 2);
  const startY = screen.y + Math.floor(screen.height * 0.50);
  const endY = screen.y + Math.floor(screen.height * 0.88);
  try {
    await driver.performActions([{ type: 'pointer', id: 'profile-header-recovery', parameters: { pointerType: 'touch' }, actions: [
      { type: 'pointerMove', duration: 0, x, y: startY }, { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 450, x, y: endY }, { type: 'pointerUp', button: 0 },
    ] }]);
  } finally {
    await driver.releaseActions();
  }
  signal?.throwIfAborted();
}

/** Select and verify only the profile's Grid/Reels tab cell. */
export async function clickInstagramProfileSurfaceTab(
  driver: Driver, surface: InstagramInventorySurface, initialXml?: string,
): Promise<void> {
  const name = surface === 'profile-video-grid' ? 'Grid' : 'Reels';
  const tabs = parseXmlNodes(initialXml ?? await driver.getPageSource()).filter(node => node.visible && node.enabled
    && node.type === 'XCUIElementTypeCell' && node.name === name);
  if (tabs.length !== 1) {
    throw new Error(`The exact Instagram profile ${name} tab is not uniquely accessible.`);
  }
  await driver.execute('mobile: tap', {
    x: tabs[0]!.x + Math.floor(tabs[0]!.width / 2),
    y: tabs[0]!.y + Math.floor(tabs[0]!.height / 2),
    duration: 0.15,
  });
  const selected = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
  await driver.waitUntil(async () => parseXmlNodes(await driver.getPageSource())
    .some(node => node.visible && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selected)),
  { timeout: process.env.LOCAL_IPHONE_EDITION === '1' ? 20_000 : 5000,
    timeoutMsg: `The Instagram profile ${name} tab did not become selected.` });
}

/** XCTest element clicks can miss Instagram's compact Back control on iPhone. */
export async function tapInstagramPostBack(driver: Driver, xml: string, _surface: InstagramInventorySurface): Promise<void> {
  // WDA can restore an opened grid video as Instagram's Reels viewer after an
  // app switch. Its exact Back control is named `back-button` on that surface.
  const names = ['back-button', 'BackButton', 'Back', 'Назад'];
  const back = parseXmlNodes(xml).filter(node => node.visible && node.enabled
    && node.type === 'XCUIElementTypeButton' && names.includes(node.name));
  if (back.length !== 1) throw new Error('The opened post back button is not confirmed.');
  const button = back[0]!;
  await driver.execute('mobile: tap', {
    x: button.x + Math.floor(button.width / 2),
    y: button.y + Math.floor(button.height / 2),
    duration: 0.15,
  });
}

export async function tapInstagramOwnProfileTab(driver: Driver, xml: string): Promise<void> {
  const nodes = parseXmlNodes(xml);
  const visibleTabs = nodes.filter(node => node.visible && node.enabled
    && node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab');
  let tab = visibleTabs.length === 1 ? visibleTabs[0] : undefined;
  if (!tab && visibleTabs.length === 0) {
    // Instagram's share sheet hides the underlying tab bar in WDA XML even
    // though the left rail remains visible and can dismiss the sheet. Permit
    // this only for the exact, recognizable Copy Link sheet and only when its
    // sole hidden profile tab is geometrically outside the sheet overlay.
    const copyLink = nodes.filter(node => node.visible && node.enabled
      && node.type === 'XCUIElementTypeButton'
      && ['Копировать ссылку', 'Copy Link'].includes(node.name));
    const hiddenTabs = nodes.filter(node => !node.visible && node.enabled
      && node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab');
    const app = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeApplication'
      && node.name === 'Instagram');
    const overlays = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeOther'
      && node.x > 0 && node.y > 0 && node.width > 300 && node.height > 300)
      .map(({ x, y, width, height }) => ({ x, y, width, height }));
    const uniqueOverlays = overlays.filter((overlay, index) => overlays.findIndex(other =>
      other.x === overlay.x && other.y === overlay.y && other.width === overlay.width && other.height === overlay.height) === index);
    const candidate = hiddenTabs.length === 1 ? hiddenTabs[0] : undefined;
    const overlay = uniqueOverlays.length === 1 ? uniqueOverlays[0] : undefined;
    const intersects = !!candidate && !!overlay
      && candidate.x < overlay.x + overlay.width && candidate.x + candidate.width > overlay.x
      && candidate.y < overlay.y + overlay.height && candidate.y + candidate.height > overlay.y;
    if (copyLink.length === 1 && hiddenTabs.length === 1 && app.length === 1
      && uniqueOverlays.length === 1 && candidate && !intersects) tab = candidate;
  }
  if (!tab) throw new Error('Instagram own-profile tab is not uniquely visible.');
  await driver.execute('mobile: tap', {
    x: tab.x + Math.floor(tab.width / 2),
    y: tab.y + Math.floor(tab.height / 2),
    duration: 0.15,
  });
}

async function requireInstagramForeground(driver: Driver): Promise<void> {
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    try { await waitForInstagramForeground(driver); return; } catch { /* Report the actual foreground below. */ }
  }
  const active = await activeAppInfo(driver);
  if (active.bundleId !== INSTAGRAM_BUNDLE_ID) {
    throw new Error(`Instagram inventory stopped because foreground changed to ${active.bundleId ?? 'unknown'}; no further device gesture was sent.`);
  }
}

export function matchCapturedInstagramCycle(
  anchor: Pick<PostVisualAnchor, 'pHash' | 'squarePHash'>,
  accountHandle: string,
  captured: Iterable<OpenedInstagramReelEvidence>,
) {
  const matches = [...captured].filter(evidence => evidence.accountHandle === accountHandle
    && evidence.frames.some(frame => frame.informative && frame.pHash && frame.squarePHash
      && computeHammingDistance(frame.pHash, anchor.pHash) <= 14
      && computeHammingDistance(frame.squarePHash, anchor.squarePHash) <= 14));
  return matches.length === 1 ? matches[0] : undefined;
}

async function readProfileVideoTileIdentity(
  driver: Driver,
  input: {
    expectedHandle: string;
    runnerBundleId: string;
    signal: AbortSignal;
    priorEvidence?: OpenedInstagramReelEvidence;
    knownCaptured?: ReadonlyMap<string, OpenedInstagramReelEvidence>;
  },
  readPost: Parameters<typeof readOpenedInstagramPostId>[3],
  clipboardMarker: Awaited<ReturnType<typeof prepareInstagramClipboardMarker>>,
  pauseVideo: boolean,
) {
  const anchor = await captureOpenedInstagramPostVisualAnchor(driver, readPost, pauseVideo);
  const local = process.env.LOCAL_IPHONE_EDITION === '1';
  const matched = local
    ? matchCapturedInstagramCycle(anchor, input.expectedHandle, input.knownCaptured?.values() ?? [])
    : input.priorEvidence;
  const cycleFrames = matched?.frames.filter(frame => frame.informative && frame.pHash && frame.squarePHash)
    .map(frame => ({ pHash: frame.pHash!, squarePHash: frame.squarePHash! }));
  const identity = await readOpenedInstagramPostId(driver, input.runnerBundleId, input.signal,
    readPost, { ...anchor, ...(cycleFrames?.length ? { cycleFrames } : {}) }, clipboardMarker);
  if (local && matched && identity.postId !== matched.postId) {
    throw new InstagramReelCycleAnchorMismatchError('The copied Instagram post ID differs from the matched playback cycle.');
  }
  return identity;
}

/** Open a fully visible tile and verify the opened post before returning to the grid. */
export async function captureInstagramProfileReelTile(
  driver: Driver,
  input: {
    tilePosition: string;
    expectedHandle: string;
    runnerBundleId: string;
    signal: AbortSignal;
    frameProvider?: TrustedIpadFrameProvider;
    priorEvidence?: OpenedInstagramReelEvidence;
    knownCaptured?: ReadonlyMap<string, OpenedInstagramReelEvidence>;
  },
  captureFrames = true,
): Promise<OpenedInstagramReelEvidence | { postId: string; accountHandle: string }> {
  await requireInstagramForeground(driver);
  return withOpenedProfileTile(driver, input, 'profile-reels-tab', readInstagramReelPlayer, async (_tile, clipboardMarker) => {
    if (!captureFrames) {
      const identity = await readProfileVideoTileIdentity(driver, input, readInstagramReelPlayer, clipboardMarker,
        process.env.LOCAL_IPHONE_EDITION === '1');
      if (identity.accountHandle !== input.expectedHandle) throw new Error('The Reel author changed during identity re-verification.');
      return identity;
    }
    const evidence = await captureOpenedInstagramReelEvidence(driver, input.runnerBundleId, input.signal, undefined, clipboardMarker, input.frameProvider);
    if (evidence.accountHandle !== input.expectedHandle) throw new Error('The Reel author changed during collection.');
    return evidence;
  });
}

export async function readInstagramProfileGridTile(
  driver: Driver,
  input: {
    tilePosition: string;
    expectedHandle: string;
    runnerBundleId: string;
    signal: AbortSignal;
    frameProvider?: TrustedIpadFrameProvider;
    priorEvidence?: OpenedInstagramReelEvidence;
    knownCaptured?: ReadonlyMap<string, OpenedInstagramReelEvidence>;
  },
  captureFrames = true,
): Promise<{ postId: string; accountHandle: string; kind: InstagramGridTileKind; reelEvidence?: OpenedInstagramReelEvidence }> {
  await requireInstagramForeground(driver);
  const readPost = (xml: string) => readInstagramGridPost(xml) ?? readInstagramReelPlayer(xml) ?? readInstagramOpenedPostContext(xml);
  return withOpenedProfileTile(driver, input, 'profile-video-grid', readPost, async (tile, clipboardMarker) => {
    const tileKind = classifyInstagramGridTileLabel(tile.label, input.expectedHandle);
    const reel = readInstagramReelPlayer(await driver.getPageSource());
    if ((reel || tileKind === 'video') && captureFrames && input.knownCaptured && input.knownCaptured.size > 0) {
      try {
        const anchor = await captureOpenedInstagramPostVisualAnchor(driver, readPost, process.env.LOCAL_IPHONE_EDITION !== '1');
        const matchedEvidence = [...input.knownCaptured.values()].filter(evidence =>
          evidence.frames.some(frame => frame.informative && frame.pHash && frame.squarePHash
            && computeHammingDistance(frame.pHash, anchor.pHash) <= 14
            && computeHammingDistance(frame.squarePHash, anchor.squarePHash) <= 14));
        const cycleFrames = matchedEvidence.length === 1
          ? matchedEvidence[0]!.frames.filter(f => f.informative && f.pHash && f.squarePHash)
            .map(f => ({ pHash: f.pHash!, squarePHash: f.squarePHash! }))
          : undefined;
        const identity = await readOpenedInstagramPostId(driver, input.runnerBundleId, input.signal,
          readPost, { ...anchor, ...(cycleFrames?.length ? { cycleFrames } : {}) }, clipboardMarker);
        if (identity.accountHandle !== input.expectedHandle) throw new Error('The opened grid video author changed during identity verification.');
        if (input.knownCaptured.has(identity.postId)
          && (!matchedEvidence.length || identity.postId === matchedEvidence[0]!.postId)) {
          return { ...identity, kind: 'video' as const };
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('Instagram copy-link action is not visible.')) {
          throw new InstagramGridVideoLinkUnavailableError(error);
        }
        if (error instanceof Error && (error.name === 'InstagramReplayOpenedReelPlayer'
          || error.message.includes('returned to a different Instagram post'))) {
          // Fall through to full video evidence capture below.
        } else {
          throw error;
        }
      }
    }
    if (reel) {
      if (!captureFrames) {
        try {
          const identity = await readProfileVideoTileIdentity(driver, input, readPost, clipboardMarker, false);
          if (identity.accountHandle !== input.expectedHandle) throw new Error('The opened grid Reel author changed during identity re-verification.');
          return { ...identity, kind: 'video' as const };
        } catch (error) {
          if (error instanceof Error && error.message.includes('Instagram copy-link action is not visible.')) {
            throw new InstagramGridVideoLinkUnavailableError(error);
          }
          if (error instanceof InstagramReelCycleAnchorMismatchError) {
            throw new InstagramGridVideoAnchorUnboundError(error);
          }
          throw error;
        }
      }
      try {
        const identity = await captureOpenedInstagramReelEvidence(driver, input.runnerBundleId, input.signal, undefined, clipboardMarker, input.frameProvider);
        if (identity.accountHandle !== input.expectedHandle) throw new Error('The opened grid Reel belongs to a different profile.');
        return { ...identity, kind: 'video' as const, reelEvidence: identity };
      } catch (error) {
        if (tileKind === 'video' && error instanceof InstagramReelCycleAnchorMismatchError) {
          throw new InstagramGridVideoAnchorUnboundError(error);
        }
        throw error;
      }
    }
    if (tileKind === 'video') {
      if (!captureFrames) {
        try {
          const identity = await readProfileVideoTileIdentity(driver, input, readPost, clipboardMarker, false);
          if (identity.accountHandle !== input.expectedHandle) throw new Error('The opened grid video author changed during identity re-verification.');
          return { ...identity, kind: 'video' as const };
        } catch (error) {
          if (error instanceof Error && error.message.includes('Instagram copy-link action is not visible.')) {
            throw new InstagramGridVideoLinkUnavailableError(error);
          }
          if (error instanceof InstagramReelCycleAnchorMismatchError) {
            throw new InstagramGridVideoAnchorUnboundError(error);
          }
          throw error;
        }
      }
      try {
        const evidence = await captureOpenedInstagramGridVideoEvidence(driver, input.runnerBundleId,
          input.signal, input.expectedHandle, readPost, clipboardMarker, input.frameProvider);
        return bindInstagramGridVideoEvidence(evidence);
      } catch (error) {
        if (error instanceof Error && error.message.includes('Instagram copy-link action is not visible.')) {
          throw new InstagramGridVideoLinkUnavailableError(error);
        }
        if (error instanceof InstagramReelCycleAnchorMismatchError) {
          throw new InstagramGridVideoAnchorUnboundError(error);
        }
        throw error;
      }
    }
    const visualAnchor = await captureOpenedInstagramPostVisualAnchor(driver, readPost);
    const identity = await readOpenedInstagramPostId(driver, input.runnerBundleId, input.signal, readPost, visualAnchor, clipboardMarker);
    if (identity.accountHandle !== input.expectedHandle) throw new Error('Grid post identity changed during collection.');
    return { ...identity, kind: tileKind };
  });
}

async function withOpenedProfileTile<T>(
  driver: Driver,
  input: { tilePosition: string; expectedHandle: string; runnerBundleId: string; signal: AbortSignal },
  surface: InstagramInventorySurface,
  readPost: (xml: string) => { accountHandle: string } | null,
  collect: (tile: IndexedXmlNode, clipboardMarker: Awaited<ReturnType<typeof prepareInstagramClipboardMarker>>) => Promise<T>,
): Promise<T> {
  const { tilePosition, expectedHandle, signal } = input;
  signal.throwIfAborted();
  await requireInstagramForeground(driver);
  const beforeXml = await driver.getPageSource();
  const before = instagramProfileTileViewport(beforeXml, surface, process.env.LOCAL_IPHONE_EDITION === '1');
  const matches = before.tiles.filter(tile => tileKey(tile) === tilePosition);
  if (matches.length === 0) {
    const clipped = resolveUniqueProfileTileAfterAppSwitch(beforeXml, expectedHandle, surface, tilePosition);
    if (clipped && tileKey(clipped) === tilePosition) matches.push(clipped);
  }
  if (matches.length !== 1) throw new Error('The profile tile moved before it could be opened.');
  let selectedTile = matches[0]!;
  const localTileScreenshot = process.env.LOCAL_IPHONE_EDITION === '1'
    ? Buffer.from(await driver.takeScreenshot(), 'base64') : null;
  const clipboardMarker = await prepareInstagramClipboardMarker(driver, input.runnerBundleId);
  let collectionFailed = false;
  let collectionError: unknown;
  try {
    signal.throwIfAborted();
    await requireInstagramForeground(driver);
    let preparedXml = await driver.getPageSource();
    if (process.env.LOCAL_IPHONE_EDITION === '1' && !parseInstagramProfileHeader(preparedXml)) {
      const nodes = parseXmlNodes(preparedXml).filter(node => node.visible);
      const screens = nodes.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
      const edit = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-action-bar-button'
        && /^(?:edit profile|редактировать профиль)$/iu.test(node.label.trim()));
      const selected = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
      const ownProfileChrome = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-add-button').length === 1
        && nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-more-button').length === 1
        && nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab').length === 1;
      if (screens.length === 1 && (edit.length === 1 || ownProfileChrome)
        && nodes.filter(node => node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selected)).length === 1
        && !nodes.some(node => node.type === 'XCUIElementTypeAlert' || node.name === 'bottom_sheet_background'
          || node.name === 'ig-partial-modal-sheet-view-controller-content')) {
        for (let attempt = 0; attempt < 4 && !parseInstagramProfileHeader(preparedXml); attempt += 1) {
          await swipeProfileContentDown(driver, screens[0]!);
          await new Promise(resolve => setTimeout(resolve, 600));
          preparedXml = await driver.getPageSource();
        }
      }
    }
    if (parseInstagramProfileHeader(preparedXml)?.handle !== expectedHandle) {
      throw new Error('The expected Instagram profile changed while preparing a safe link read.');
    }
    const selectedTab = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
    if (!parseXmlNodes(preparedXml).some(node => node.visible && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selectedTab))) {
      await clickInstagramProfileSurfaceTab(driver, surface);
      await new Promise(resolve => setTimeout(resolve, 900));
    }
    let preparedXmlAfterScroll = preparedXml;
    if (!parseXmlNodes(preparedXmlAfterScroll).some(node => node.visible && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selectedTab))) {
      preparedXmlAfterScroll = await driver.getPageSource();
    }
    let viewportAfterScroll: ReturnType<typeof instagramProfileTileViewport> | null = null;
    try { viewportAfterScroll = instagramProfileTileViewport(preparedXmlAfterScroll, surface, process.env.LOCAL_IPHONE_EDITION === '1'); } catch {}
    const afterMatches = viewportAfterScroll?.tiles.filter(tile => tileKey(tile) === tilePosition) ?? [];
    let anchoredTile = afterMatches.length === 1 ? afterMatches[0]! : resolveUniqueProfileTileAfterAppSwitch(preparedXmlAfterScroll, expectedHandle, surface, tilePosition);
    if (localTileScreenshot && viewportAfterScroll) {
      anchoredTile = matchProfileTileByPixels(localTileScreenshot, Buffer.from(await driver.takeScreenshot(), 'base64'),
        before, viewportAfterScroll, selectedTile);
    }
    if (!anchoredTile && localTileScreenshot && viewportAfterScroll) {
      for (let attempt = 0; attempt < 3 && !anchoredTile; attempt += 1) {
        const candidates = visibleInstagramProfileTiles(preparedXmlAfterScroll, surface).filter(tile =>
          tile.type === selectedTile.type && tile.name === selectedTile.name && tile.label === selectedTile.label
          && Math.abs(tile.width - selectedTile.width) <= 2 && Math.abs(tile.height - selectedTile.height) <= 2);
        if (candidates.length !== 1 || candidates[0]!.y + candidates[0]!.height <= viewportAfterScroll.screen.y + viewportAfterScroll.screen.height) break;
        const screen = viewportAfterScroll.screen;
        const distance = Math.min(Math.ceil(candidates[0]!.y + candidates[0]!.height - screen.y - screen.height + 18), Math.floor(screen.height * 0.3));
        await requireInstagramForeground(driver);
        await touch(driver, screen.x + Math.floor(screen.width * 0.5), screen.y + Math.floor(screen.height * 0.7),
          screen.y + Math.floor(screen.height * 0.7) - distance);
        await new Promise(resolve => setTimeout(resolve, 600));
        preparedXmlAfterScroll = await driver.getPageSource();
        try { viewportAfterScroll = instagramProfileTileViewport(preparedXmlAfterScroll, surface, process.env.LOCAL_IPHONE_EDITION === '1'); } catch { break; }
        const afterScreenshot = Buffer.from(await driver.takeScreenshot(), 'base64');
        anchoredTile = matchProfileTileByPixels(localTileScreenshot, afterScreenshot,
          before, viewportAfterScroll, selectedTile);
      }
    }
    // Restoring the exact account header can move a previously verified tile
    // below the viewport. Search downwards only on the same confirmed profile
    // surface, and open it only after its thumbnail matches uniquely.
    if (!anchoredTile && localTileScreenshot && viewportAfterScroll && process.env.LOCAL_IPHONE_EDITION === '1') {
      for (let attempt = 0; attempt < 12 && !anchoredTile; attempt += 1) {
        signal.throwIfAborted();
        await requireInstagramForeground(driver);
        const viewport = viewportAfterScroll;
        // At the top of a tall profile header the selected tab can sit near
        // the bottom of the screen. Scroll the confirmed profile content first;
        // subsequent steps use the overlapping tile region when it is usable.
        const gesture = profileAnchorSearchGesture(viewport.screen, viewport.top, selectedTile.height);
        await touch(driver, viewport.screen.x + Math.floor(viewport.screen.width / 2), gesture.startY, gesture.endY);
        await new Promise(resolve => setTimeout(resolve, 600));
        preparedXmlAfterScroll = await driver.getPageSource();
        try { viewportAfterScroll = instagramProfileTileViewport(preparedXmlAfterScroll, surface, process.env.LOCAL_IPHONE_EDITION === '1'); } catch { break; }
        const searchScreenshot = Buffer.from(await driver.takeScreenshot(), 'base64');
        anchoredTile = matchProfileTileByPixels(localTileScreenshot, searchScreenshot,
          before, viewportAfterScroll, selectedTile);
        if (process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS) {
          const dir = process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS;
          await Promise.all([
            writeFile(path.join(dir, 'search-before.png'), localTileScreenshot),
            writeFile(path.join(dir, `search-after-${attempt}.png`), searchScreenshot),
            writeFile(path.join(dir, `search-geometry-${attempt}.json`), JSON.stringify({ before, target: selectedTile, after: viewportAfterScroll })),
          ]);
        }
      }
    }
    for (let attempt = 0; !anchoredTile && parseInstagramProfileHeader(preparedXmlAfterScroll)?.exactPostCount === 1
        && visibleInstagramProfileTiles(preparedXmlAfterScroll, surface).length === 1 && attempt < 5; attempt += 1) {
      const viewport = instagramProfileTileViewport(preparedXmlAfterScroll, surface);
      const distance = singleProfileTileRevealDistance(preparedXmlAfterScroll, expectedHandle, surface);
      if (distance === null) break;
      await touch(driver, viewport.screen.x + Math.floor(viewport.screen.width / 2),
        viewport.screen.y + Math.floor(viewport.screen.height * 0.60),
        viewport.screen.y + Math.floor(viewport.screen.height * 0.60) - distance);
      await new Promise(resolve => setTimeout(resolve, 700));
      preparedXmlAfterScroll = await driver.getPageSource();
      await requireInstagramForeground(driver);
      if (!isVerifiedInstagramProfileSurface(preparedXmlAfterScroll, expectedHandle, surface)) {
        throw new Error('The expected Instagram profile surface changed while re-anchoring its only tile.');
      }
      anchoredTile = resolveUniqueProfileTileAfterAppSwitch(preparedXmlAfterScroll, expectedHandle, surface, tilePosition);
    }
    if (!anchoredTile) throw new Error('The profile tile changed while preparing a safe link read.');
    selectedTile = anchoredTile;
    await clickInstagramProfileTile(driver, selectedTile);
    await driver.waitUntil(async () => {
      signal.throwIfAborted();
      return !!readPost(await driver.getPageSource());
    }, { timeout: 10_000, timeoutMsg: 'The selected profile tile did not open a verified post.' });
    if (readPost(await driver.getPageSource())?.accountHandle !== expectedHandle) {
      throw new Error('The opened post is not authored by the verified profile.');
    }
    return await collect(selectedTile, clipboardMarker);
  } catch (error) {
    collectionFailed = true;
    collectionError = error;
    throw error;
  } finally {
    try {
    const foreground = (await activeAppInfo(driver)).bundleId;
    await restoreInstagramClipboardMarker(driver, input.runnerBundleId, clipboardMarker, foreground ?? INSTAGRAM_BUNDLE_ID);
    await requireInstagramForeground(driver);
    let xml = await driver.getPageSource();
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      const visible = parseXmlNodes(xml).filter(node => node.visible);
      const modal = visible.filter(node => node.name === 'ig-partial-modal-sheet-view-controller-content');
      const dismiss = visible.filter(node => node.type === 'XCUIElementTypeButton' && node.label === 'Dismiss');
      const app = visible.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
      if (modal.length === 1 && dismiss.length === 1 && app.length === 1
        && modal[0]!.y > app[0]!.y + app[0]!.height * 0.25) {
        await driver.execute('mobile: tap', { x: app[0]!.x + Math.floor(app[0]!.width / 2),
          y: app[0]!.y + Math.floor(app[0]!.height * 0.2), duration: 0.15 });
        await driver.waitUntil(async () => !parseXmlNodes(await driver.getPageSource()).some(node => node.visible
          && node.name === 'ig-partial-modal-sheet-view-controller-content'),
        { timeout: 5000, timeoutMsg: 'Instagram share sheet remained open during profile restoration.' });
        xml = await driver.getPageSource();
      }
    }
    const popovers = parseXmlNodes(xml).filter(node => node.visible && node.name === 'PopoverDismissRegion');
    if (popovers.length > 1) throw new Error('Instagram post has ambiguous popover dismissal regions.');
    if (popovers.length === 1) {
      const app = parseXmlNodes(xml).filter(node => node.visible
        && node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
      if (app.length !== 1) throw new Error('Cannot safely dismiss the Instagram post popover without one visible app viewport.');
      await driver.execute('mobile: tap', {
        x: app[0]!.x + Math.floor(app[0]!.width / 2),
        y: app[0]!.y + Math.floor(app[0]!.height / 12),
        duration: 0.15,
      });
      await driver.waitUntil(async () => !parseXmlNodes(await driver.getPageSource())
        .some(node => node.visible && node.name === 'PopoverDismissRegion'),
      { timeout: 5_000, timeoutMsg: 'Instagram post popover did not close before profile restoration.' });
      xml = await driver.getPageSource();
    }
    const actionSheetItems = parseXmlNodes(xml).filter(node => node.visible && ['Сохранить', 'Save', 'Цепочка', 'Сделать ремикс'].includes(node.name));
    if (actionSheetItems.length > 0) {
      await driver.execute('mobile: tap', { x: 100, y: 100, duration: 0.15 });
      await new Promise(resolve => setTimeout(resolve, 800));
      xml = await driver.getPageSource();
    }
    let returnedXml = '';
    const profileRestored = (candidateXml: string, requireSurface = true): boolean =>
      isVerifiedInstagramProfileSurface(candidateXml, expectedHandle, surface, requireSurface)
      || isScrolledOwnProfileSurface(candidateXml, surface);
    let surfaceReturned = profileRestored(xml);
    if (!surfaceReturned) {
      signal.throwIfAborted();
      await requireInstagramForeground(driver);
      await tapInstagramPostBack(driver, xml, surface);
    }
    try {
      if (!surfaceReturned) await driver.waitUntil(async () => {
        signal.throwIfAborted();
        await requireInstagramForeground(driver);
        returnedXml = await driver.getPageSource();
        surfaceReturned = profileRestored(returnedXml);
        return surfaceReturned;
      }, { timeout: 4_000, timeoutMsg: 'The selected profile surface has not returned yet.' });
    } catch {
      signal.throwIfAborted();
      await requireInstagramForeground(driver);
      returnedXml = await driver.getPageSource();
      if (!profileRestored(returnedXml, false)) {
        const backStillVisible = parseXmlNodes(returnedXml).some(node => node.visible && node.enabled
          && node.type === 'XCUIElementTypeButton' && ['back-button', 'BackButton', 'Back', 'Назад'].includes(node.name));
        if (backStillVisible) {
          await tapInstagramPostBack(driver, returnedXml, surface);
        } else {
          await tapInstagramOwnProfileTab(driver, returnedXml);
        }
        await driver.waitUntil(async () => {
          signal.throwIfAborted();
          await requireInstagramForeground(driver);
          returnedXml = await driver.getPageSource();
          return profileRestored(returnedXml, false);
        }, { timeout: 8_000, timeoutMsg: 'Instagram did not return to the expected own profile.' });
      }
      if (!parseXmlNodes(returnedXml).some(node => node.visible && node.type === 'XCUIElementTypeButton'
        && isSelectedProfileTab(node.name, surface === 'profile-video-grid' ? selectedGrid : selectedReels))) {
        await clickInstagramProfileSurfaceTab(driver, surface);
        returnedXml = await driver.getPageSource();
      }
      await driver.waitUntil(async () => {
        signal.throwIfAborted();
        await requireInstagramForeground(driver);
        returnedXml = await driver.getPageSource();
        surfaceReturned = profileRestored(returnedXml);
        return surfaceReturned;
      }, { timeout: 8_000, timeoutMsg: 'Could not verify the active profile surface after restoring the own profile.' });
    }
    if (!surfaceReturned) throw new Error('The opened post return did not verify the expected profile surface.');
    } catch (cleanupError) {
      if (!collectionFailed) throw cleanupError;
      throw new AggregateError([collectionError, cleanupError], `Instagram post collection and profile restoration failed: ${String(collectionError)}; ${String(cleanupError)}`);
    }
  }
}

/**
 * WDA adapter for profile history. Lack of a verifiable end leaves the scan
 * partial even after some videos have been collected.
 */
export function createInstagramWdaInventoryAdapter(
  driver: Driver,
  runnerBundleId = process.env.WDA_BUNDLE_ID || (process.env.LOCAL_IPHONE_EDITION === '1' ? '' : 'com.himaksim.WebDriverAgentRunner.xctrunner'),
  suppliedFrameProvider?: TrustedIpadFrameProvider,
): InstagramInventoryAdapter {
  if (!runnerBundleId) throw new Error('Local WDA runner bundle is not configured; inventory stopped.');
  const fastFrameUrl = process.env.IPAD_FAST_FRAME_URL?.trim();
  const fastFrameUdid = process.env.IPAD_FAST_FRAME_UDID?.trim();
  const capabilityUdid = String((driver.capabilities as Record<string, unknown> | undefined)?.['appium:udid']
    ?? (driver.capabilities as Record<string, unknown> | undefined)?.udid ?? '').trim();
  const localFrameProvider = process.env.LOCAL_IPHONE_EDITION === '1' && /^[a-f0-9]{8}-[a-f0-9]{16}$/iu.test(capabilityUdid)
    ? createTrustedIpadFrameProvider({ baseUrl: 'http://127.0.0.1:8199', udid: capabilityUdid,
      expectedWidth: 1242, expectedHeight: 2688 }) : undefined;
  const frameProvider = suppliedFrameProvider ?? localFrameProvider ?? (fastFrameUrl && fastFrameUdid && capabilityUdid === fastFrameUdid
    ? createTrustedIpadFrameProvider({
      baseUrl: fastFrameUrl,
      udid: fastFrameUdid,
      expectedWidth: Number(process.env.IPAD_FAST_FRAME_WIDTH ?? 2048),
      expectedHeight: Number(process.env.IPAD_FAST_FRAME_HEIGHT ?? 1536),
      framePath: process.env.IPAD_FAST_FRAME_PATH === '/frame-small.png' ? '/frame-small.png' : '/frame.png',
    }) : undefined);
  let expectedHandle: string | null = null;
  let expectedPostCount: number | null = null;
  let scan: {
    surface: InstagramInventorySurface;
    cursor: string | null;
    emittedPages: number;
    index: number;
    positions: string[];
    scrolls: number;
    seen: Set<string>;
    newOnViewport: number;
    previousIds: Set<string> | null;
    currentIds: Set<string>;
    lastTileAnchor?: { png: Buffer; viewport: ReturnType<typeof instagramProfileTileViewport>; tile: IndexedXmlNode; postId?: string };
  } | null = null;
  const captured = new Map<string, OpenedInstagramReelEvidence>();
  const abort = (signal: AbortSignal) => { if (signal.aborted) throw new Error('Instagram inventory cancelled'); };
  const bounded = async <T>(operation: PromiseLike<T>, label: string, signal: AbortSignal, timeoutMs = 15_000): Promise<T> => {
    abort(signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`WDA ${label} timed out after ${timeoutMs}ms.`)), timeoutMs);
    });
    const cancelled = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new Error('Instagram inventory cancelled'));
      else {
        onAbort = () => reject(new Error('Instagram inventory cancelled'));
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    try { return await Promise.race([operation, timeout, cancelled]); }
    finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  };
  const source = async (signal: AbortSignal) => {
    const xml = await bounded(driver.getPageSource(), 'page source', signal);
    abort(signal);
    return xml;
  };
  const requireProfileForeground = async (signal: AbortSignal): Promise<void> => {
    const message = 'Instagram profile inventory requires Instagram foreground; no further device gesture was sent.';
    signal.throwIfAborted();
    if ((await bounded(activeAppInfo(driver), 'foreground app', signal)).bundleId === INSTAGRAM_BUNDLE_ID) return;
    if (process.env.LOCAL_IPHONE_EDITION !== '1') throw new Error(message);

    // Restore only a verified device lock. Another foreground app can also
    // mean the user has taken the phone, so never force it away.
    const locked = await bounded(driver.executeScript('mobile: isLocked', []).catch(() => false), 'device lock state', signal);
    if (locked === true) {
      signal.throwIfAborted();
      await bounded(driver.executeScript('mobile: unlock', []), 'unlock local iPhone', signal);
      signal.throwIfAborted();
      const stillLocked = await bounded(driver.executeScript('mobile: isLocked', []), 'verify local iPhone unlock', signal);
      if (stillLocked !== false) throw new Error(message);
      signal.throwIfAborted();
      await bounded(driver.executeScript('mobile: activateApp', [{ bundleId: INSTAGRAM_BUNDLE_ID }]),
        'restore Instagram after device lock', signal);
    }
    try {
      await bounded(waitForInstagramForeground(driver), 'foreground settle', signal, 15_000);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(message, { cause: error });
    }
  };
  const profileSource = async (signal: AbortSignal) => {
    await requireProfileForeground(signal);
    return source(signal);
  };
  const profileAtTop = async (signal: AbortSignal, surface: InstagramInventorySurface): Promise<string> => {
    let xml = await profileSource(signal);
    for (let attempt = 0; attempt <= 8; attempt += 1) {
      const header = parseInstagramProfileHeader(xml);
      if (header && expectedHandle !== null && header.handle !== expectedHandle) throw new Error('The active Instagram profile changed before surface selection.');
      if (header && expectedPostCount !== null && header.exactPostCount !== expectedPostCount) {
        throw new Error('The exact Instagram profile post count changed before surface selection.');
      }
      const nodes = parseXmlNodes(xml);
      const hasOwnProfileTitle = nodes.some(node => node.visible && node.type === 'XCUIElementTypeButton'
        && node.name === 'user-switch-title-button');
      const isTransientOfflineProfile = hasOwnProfileTitle
        && /No Internet Connection|Нет подключения к интернету/iu.test(xml);
      if (!header && !isTransientOfflineProfile
        && visibleInstagramProfileTiles(xml, surface).length === 0
        && visibleInstagramProfileTiles(xml, surface === 'profile-reels-tab' ? 'profile-video-grid' : 'profile-reels-tab').length === 0) {
        throw new Error('The Instagram profile header is hidden and the expected profile surface cannot be confirmed.');
      }
      if (!header && isTransientOfflineProfile && attempt < 8) {
        abort(signal);
        await bounded(new Promise(resolve => setTimeout(resolve, 2_500)), 'profile offline reconnect wait', signal);
        const screen = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
        if (screen.length === 1) {
          await swipeProfileContentDown(driver, screen[0]!, signal);
          await bounded(new Promise(resolve => setTimeout(resolve, 1_000)), 'profile offline refresh settle', signal);
        }
        xml = await profileSource(signal);
        continue;
      }
      const counters = nodes.filter(node => node.type === 'XCUIElementTypeButton'
        && node.name === 'user-detail-header-media-button');
      const screen = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
      const selectedTab = nodes.some(node => node.visible && node.type === 'XCUIElementTypeButton'
        && (isSelectedProfileTab(node.name, selectedGrid) || isSelectedProfileTab(node.name, selectedReels)));
      const counter = counters[0];
      // On the physical iPad the exact counter was still visible at y=-2 with
      // 78 of 80 pixels inside the viewport. Requiring y>=0 caused an
      // unnecessary swipe that hung WDA during an otherwise verified scan.
      const counterIntersectsScreen = screen.length === 1 && counter && counter.visible
        && counter.width > 0 && counter.height > 0
        && counter.x < screen[0]!.x + screen[0]!.width && counter.x + counter.width > screen[0]!.x
        && counter.y < screen[0]!.y + screen[0]!.height && counter.y + counter.height > screen[0]!.y;
      if (header && counters.length === 1 && selectedTab && counterIntersectsScreen) return xml;
      if (attempt === 8) break;
      abort(signal);
      if (screen.length !== 1) throw new Error('Could not identify one Instagram viewport for profile header recovery.');
      // Wait for this gesture and its release before letting another surface
      // take control. The WebDriver transport bounds either command.
      await swipeProfileContentDown(driver, screen[0]!, signal);
      await bounded(new Promise(resolve => setTimeout(resolve, 450)), 'profile scroll settle', signal);
      xml = await profileSource(signal);
    }
    throw new Error('Could not bring the verified profile header and surface tabs into view.');
  };
  const restoreProfileHeader = async (signal: AbortSignal, surface: InstagramInventorySurface): Promise<string> => {
    const deadline = AbortSignal.timeout(45_000);
    try {
      return await profileAtTop(AbortSignal.any([signal, deadline]), surface);
    } catch (error) {
      signal.throwIfAborted();
      if (deadline.aborted) throw new Error('Instagram profile header restoration exceeded 45 seconds.', { cause: error });
      throw error;
    }
  };
  const adapter: InstagramInventoryAdapter = {
    async readProfile(signal) {
      let xml = await profileSource(signal);
      let header = parseInstagramProfileHeader(xml);
      if (!header) {
        const scrolledSurface = (['profile-video-grid', 'profile-reels-tab'] as const)
          .find(surface => isScrolledOwnProfileSurface(xml, surface));
        if (scrolledSurface) {
          xml = await restoreProfileHeader(signal, scrolledSurface);
          header = parseInstagramProfileHeader(xml);
        }
      }
      if (!header) {
        await tapInstagramOwnProfileTab(driver, xml);
        await bounded(driver.waitUntil(async () => {
          abort(signal);
          xml = await profileSource(signal);
          header = parseInstagramProfileHeader(xml);
          return !!header;
        }, { timeout: 15_000, timeoutMsg: 'Instagram did not render an exact own-profile header.' }),
        'restore exact own-profile header', signal, 16_000);
      }
      if (!header) throw new Error('The own-profile header and exact post count are not visible.');
      if (expectedHandle !== null && expectedHandle !== header.handle) throw new Error('Instagram account changed during inventory.');
      expectedHandle = header.handle;
      expectedPostCount = header.exactPostCount;
      const draftEntryVisible = hasVisibleInstagramDraftEntry(xml);
      return { ...header, draftEntryVisible };
    },
    async readPage(surface: InstagramInventorySurface, cursor: string | null, signal: AbortSignal,
      captureEvidence = true): Promise<InstagramInventoryPage> {
      await requireProfileForeground(signal);
      if (cursor !== null) {
        if (!scan || scan.surface !== surface || scan.cursor !== cursor) {
          throw new Error('The continuation is not tied to the current profile surface.');
        }
        // withOpenedProfileTile has just verified this exact profile and
        // surface after Back. Allow the native transition to settle, then
        // re-read the header; do not scroll a just-restored profile blindly.
        let resumedProfile = await profileSource(signal);
        let returnedToHeader = false;
        if (!parseInstagramProfileHeader(resumedProfile)) {
          // A Reel can return to the selected Reels surface at its previous
          // scroll offset, with the profile header and tab controls offscreen.
          // First verify that profile tiles are present, then scroll only that
          // confirmed profile surface back to its header before reselecting.
          if (visibleInstagramProfileTiles(resumedProfile, surface).length > 0) {
            resumedProfile = await restoreProfileHeader(signal, surface);
            returnedToHeader = true;
          } else {
            await bounded(driver.waitUntil(async () => {
              abort(signal);
              const xml = await profileSource(signal);
              if (parseInstagramProfileHeader(xml)?.handle !== expectedHandle) return false;
              resumedProfile = xml;
              return true;
            }, { timeout: 8_000, timeoutMsg: 'The verified Instagram profile header did not return after the post.' }),
            'restore verified profile header', signal, 9_000);
          }
        }
        const resumedHeader = parseInstagramProfileHeader(resumedProfile);
        if (resumedHeader?.handle !== expectedHandle
          || (process.env.LOCAL_IPHONE_EDITION === '1' && resumedHeader?.exactPostCount !== expectedPostCount)) {
          throw new Error('The expected Instagram profile header did not return after the post.');
        }
        const selectedTab = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
        const selectedConfirmed = parseXmlNodes(resumedProfile).some(node => node.visible
          && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selectedTab));
        if (!selectedConfirmed) {
          const local = process.env.LOCAL_IPHONE_EDITION === '1';
          await bounded(clickInstagramProfileSurfaceTab(driver, surface, local ? resumedProfile : undefined),
            `restore ${surface} selection`, signal, local ? 35_000 : 15_000);
          await bounded(new Promise(resolve => setTimeout(resolve, 1200)), 'restore profile surface settle', signal);
          await bounded(driver.waitUntil(async () => {
            abort(signal);
            const xml = await profileSource(signal);
            const selected = parseXmlNodes(xml).some(node => node.visible
              && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selectedTab));
            if (parseInstagramProfileHeader(xml)?.handle !== expectedHandle || !selected) return false;
            resumedProfile = xml;
            return true;
          }, { timeout: 8_000, timeoutMsg: 'The verified profile header and selected surface did not return after restoring the tab.' }),
          'restore verified profile header after tab selection', signal, 9_000);
        }
        let current = instagramProfileTileViewport(resumedProfile, surface);
        let positions = current.tiles.map(tileKey);
        if (process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS) await appendFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'anchor-trace.jsonl'), JSON.stringify({ event: 'resume', index: scan.index, scrolls: scan.scrolls, positions, previous: scan.positions, returnedToHeader }) + '\n');
        // Returning from an opened post can force the header back into view.
        // Reapply only pagination gestures previously verified in this scan;
        // the normal viewport/overlap checks below still reject ambiguity.
        if (process.env.LOCAL_IPHONE_EDITION === '1' && scan.scrolls > 0 && scan.lastTileAnchor) {
          let restoredAnchor = matchProfileTileByPixels(scan.lastTileAnchor.png,
            Buffer.from(await bounded(driver.takeScreenshot(), 'returned profile screenshot', signal, 30_000), 'base64'),
            scan.lastTileAnchor.viewport, current, scan.lastTileAnchor.tile);
          for (let restored = 0; restored < scan.scrolls + 3 && !restoredAnchor; restored += 1) {
            abort(signal);
            const gesture = profileAnchorSearchGesture(current.screen, current.top, scan.lastTileAnchor.tile.height);
            await bounded(touch(driver, current.screen.x + Math.floor(current.screen.width / 2), gesture.startY, gesture.endY),
              'restore previous profile pagination', signal, 30_000);
            await bounded(new Promise(resolve => setTimeout(resolve, 900)), 'restore pagination settle', signal);
            resumedProfile = await profileSource(signal);
            try {
              current = instagramProfileTileViewport(resumedProfile, surface, true);
            } catch {
              await bounded(new Promise(resolve => setTimeout(resolve, 900)), 'restore surface settle', signal);
              resumedProfile = await profileSource(signal);
              current = instagramProfileTileViewport(resumedProfile, surface, true);
            }
            positions = current.tiles.map(tileKey);
            restoredAnchor = matchProfileTileByPixels(scan.lastTileAnchor.png,
              Buffer.from(await bounded(driver.takeScreenshot(), 'restored profile screenshot', signal, 30_000), 'base64'),
              scan.lastTileAnchor.viewport, current, scan.lastTileAnchor.tile);
          }
          if (!restoredAnchor) throw new Error('Cannot uniquely restore the last verified profile tile after returning to the header.');
          scan.positions = positions;
          scan.index = current.tiles.indexOf(restoredAnchor) + 1;
          scan.newOnViewport = 0;
        }
        if (!positions.length && expectedHandle) {
          const clipped = resolveUniqueProfileTileAfterAppSwitch(resumedProfile, expectedHandle, surface, '');
          if (clipped) positions = [tileKey(clipped)];
        }
        for (let attempt = 0; !positions.length && attempt < 5; attempt += 1) {
          abort(signal);
          await bounded(touch(driver, current.screen.x + Math.floor(current.screen.width / 2),
            current.screen.y + Math.floor(current.screen.height * 0.60),
            current.screen.y + Math.floor(current.screen.height * 0.40)), 'restore profile tiles', signal);
          await bounded(new Promise(resolve => setTimeout(resolve, 700)), 'profile tile restore settle', signal);
          resumedProfile = await profileSource(signal);
          current = instagramProfileTileViewport(resumedProfile, surface);
          positions = current.tiles.map(tileKey);
        }
        if (expectedPostCount !== null && scan.seen.size === expectedPostCount) {
          return { items: [], terminalObserved: true, nextCursor: null };
        }
        if (positions.join('|') !== scan.positions.join('|')) {
          // Instagram may restore a different profile scroll offset after a
          // post closes. Re-read visible IDs instead of trusting old coords.
          if (!positions.length) throw new Error('The verified profile surface returned without readable tiles.');
          let nextIndex = 0;
          if (process.env.LOCAL_IPHONE_EDITION === '1' && scan.lastTileAnchor && current.tiles.length) {
            const afterPng = Buffer.from(await bounded(driver.takeScreenshot(), 'restored profile screenshot', signal, 30_000), 'base64');
            const matched = matchProfileTileByPixels(scan.lastTileAnchor.png, afterPng,
              scan.lastTileAnchor.viewport, current, scan.lastTileAnchor.tile);
            const diagnosticDir = process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS;
            if (!matched && diagnosticDir) {
              await Promise.all([
                writeFile(path.join(diagnosticDir, 'anchor-before.png'), scan.lastTileAnchor.png),
                writeFile(path.join(diagnosticDir, 'anchor-after.png'), afterPng),
                writeFile(path.join(diagnosticDir, 'anchor-geometry.json'), JSON.stringify({ before: scan.lastTileAnchor.viewport, target: scan.lastTileAnchor.tile, after: current })),
              ]);
              throw new Error('Profile tile anchor mismatch; local diagnostic images captured.');
            }
            if (matched) nextIndex = current.tiles.indexOf(matched) + 1;
          }
          scan.positions = positions;
          // The tile coordinates identify a viewport, not a post. If that
          // viewport changed after Back or tab selection, restart its local
          // ordinal and rely on canonical post IDs to skip already-read tiles.
          // An unchanged viewport preserves the ordinal and cannot cycle.
          scan.index = nextIndex;
          scan.newOnViewport = 0;
        }
        while (scan.index >= scan.positions.length) {
          if (scan.previousIds && ![...scan.currentIds].some(id => scan!.previousIds!.has(id))) {
            throw new Error('Adjacent profile viewports have no verified post ID overlap.');
          }
          if (expectedPostCount !== null && scan.seen.size === expectedPostCount) {
            return { items: [], terminalObserved: true, nextCursor: null };
          }
          const { screen, top, tiles } = current;
          const { startY, endY } = profilePaginationGesture(screen, top, tiles[0]!.height);
          let nextPositions = positions;
          let nextViewport = current;
          let endObserved = instagramProfileScrollAtEnd(await source(signal));
          for (let probe = 0; probe < 2; probe += 1) {
            abort(signal);
            await touch(driver, screen.x + Math.floor(screen.width / 2), startY, endY);
            await new Promise(resolve => setTimeout(resolve, 900));
            let nextXml = await source(signal);
            try {
              nextViewport = instagramProfileTileViewport(nextXml, surface, true);
            } catch {
              await new Promise(resolve => setTimeout(resolve, 900));
              nextXml = await source(signal);
              nextViewport = instagramProfileTileViewport(nextXml, surface, true);
            }
            nextPositions = nextViewport.tiles.map(tileKey);
            endObserved = endObserved && instagramProfileScrollAtEnd(nextXml);
            if (nextPositions.join('|') !== positions.join('|')) break;
          }
          if (nextPositions.join('|') === positions.join('|')) {
            if (!endObserved) throw new Error('Profile viewport stalled without an observed scrollbar end.');
            return { items: [], terminalObserved: true, nextCursor: null };
          }
          if (!nextPositions.length) throw new Error('Scrolling exposed no fully visible profile tile.');
          scan.positions = nextPositions;
          scan.index = 0;
          scan.newOnViewport = 0;
          scan.previousIds = scan.currentIds;
          scan.currentIds = new Set();
          scan.scrolls += 1;
          if (process.env.LOCAL_IPHONE_EDITION === '1' && scan.lastTileAnchor?.postId) {
            let afterPng = Buffer.from(await bounded(driver.takeScreenshot(), 'scrolled profile screenshot', signal, 30_000), 'base64');
            let matched = matchProfileTileByPixels(scan.lastTileAnchor.png, afterPng,
              scan.lastTileAnchor.viewport, nextViewport, scan.lastTileAnchor.tile);
            for (let nudge = 0; nudge < 2 && !matched; nudge += 1) {
              abort(signal);
              const nudgeDistance = Math.max(40, Math.floor(scan.lastTileAnchor.tile.height * 0.45));
              const centerX = nextViewport.screen.x + Math.floor(nextViewport.screen.width / 2);
              const nudgeStartY = nextViewport.screen.y + Math.floor(nextViewport.screen.height * 0.35);
              await touch(driver, centerX, nudgeStartY, nudgeStartY + nudgeDistance);
              await new Promise(resolve => setTimeout(resolve, 700));
              const nudgedXml = await source(signal);
              nextViewport = instagramProfileTileViewport(nudgedXml, surface, true);
              nextPositions = nextViewport.tiles.map(tileKey);
              afterPng = Buffer.from(await bounded(driver.takeScreenshot(), 'nudged profile screenshot', signal, 30_000), 'base64');
              matched = matchProfileTileByPixels(scan.lastTileAnchor.png, afterPng,
                scan.lastTileAnchor.viewport, nextViewport, scan.lastTileAnchor.tile);
            }
            if (matched) {
              scan.positions = nextPositions;
              scan.index = nextViewport.tiles.indexOf(matched) + 1;
              scan.currentIds.add(scan.lastTileAnchor.postId);
            } else {
              throw new Error('Cannot verify pagination overlap with the last verified profile tile.');
            }
            if (process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS) {
              const dir = process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS;
              await appendFile(path.join(dir, 'anchor-trace.jsonl'), JSON.stringify({ event: 'scroll-anchor', matched: !!matched, index: scan.index }) + '\n');
            }
          }
          current = nextViewport;
          positions = nextPositions;
          if (process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS) await appendFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'anchor-trace.jsonl'), JSON.stringify({ event: 'scroll', positions: nextPositions, scrolls: scan.scrolls }) + '\n');
        }
        return readTile(scan, signal, captureEvidence);
      }
      const topXml = await profileAtTop(signal, surface);
      const local = process.env.LOCAL_IPHONE_EDITION === '1';
      const expectedSelection = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
      const selectionVerified = local && parseXmlNodes(topXml).some(node =>
        node.visible && node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, expectedSelection));
      let xml = topXml;
      if (!selectionVerified) {
        await bounded(clickInstagramProfileSurfaceTab(driver, surface, local ? topXml : undefined),
          `select ${surface}`, signal, local ? 35_000 : 15_000);
        await bounded(new Promise(resolve => setTimeout(resolve, 1200)), 'settle profile surface', signal);
        xml = await profileSource(signal);
      }
      // Selecting Reels on the iPhone scrolls the header out of view. Restore
      // it before rechecking the exact account and post count.
      if (process.env.LOCAL_IPHONE_EDITION === '1' && !parseInstagramProfileHeader(xml)) {
        xml = await profileAtTop(signal, surface);
      }
      const header = parseInstagramProfileHeader(xml);
      if (!header || header.handle !== expectedHandle) throw new Error('The profile changed during inventory.');
      const emptyReels = (page: string) => surface === 'profile-reels-tab'
        && parseXmlNodes(page).filter(node => node.visible).some(node => {
          const value = `${node.name} ${node.label} ${node.value}`.replace(/\s+/gu, ' ').toLowerCase();
          return value.includes('создайте свое первое видео reels') || value.includes('create your first reel');
        });
      if (header.exactPostCount !== 0 || visibleInstagramProfileTiles(xml, surface).length !== 0) {
        let positions = instagramProfileTileViewport(xml, surface).tiles.map(tileKey);
        if (!positions.length && expectedHandle) {
          const clipped = resolveUniqueProfileTileAfterAppSwitch(xml, expectedHandle, surface, '');
          if (clipped) positions = [tileKey(clipped)];
        }
        for (let attempt = 0; !positions.length && !emptyReels(xml) && attempt < 5; attempt += 1) {
          const screen = instagramProfileTileViewport(xml, surface).screen;
          abort(signal);
          await touch(driver, screen.x + Math.floor(screen.width / 2),
            screen.y + Math.floor(screen.height * 0.60), screen.y + Math.floor(screen.height * 0.40));
          await new Promise(resolve => setTimeout(resolve, 700));
          xml = await source(signal);
          positions = instagramProfileTileViewport(xml, surface).tiles.map(tileKey);
        }
        if (emptyReels(xml) && !positions.length) return { items: [], terminalObserved: true, nextCursor: null };
        if (!positions.length) throw new Error('Non-empty profile has no fully visible tiles on this surface.');
        scan = { surface, cursor: null, emittedPages: 0, index: 0, positions, scrolls: 0, seen: new Set(), newOnViewport: 0,
          previousIds: null, currentIds: new Set() };
        return readTile(scan, signal, captureEvidence);
      }
      const nodes = parseXmlNodes(xml).filter(node => node.visible);
      const selected = surface === 'profile-video-grid' ? selectedGrid : selectedReels;
      if (!nodes.some(node => node.type === 'XCUIElementTypeButton' && isSelectedProfileTab(node.name, selected))) {
        throw new Error(`The selected ${surface} tab is not confirmed.`);
      }
      if (surface === 'profile-reels-tab') {
        const texts = nodes.map(node => `${node.name} ${node.label} ${node.value}`.replace(/\s+/gu, ' ').toLowerCase());
        const explicitEmptyMessage = texts.some(text => text.includes('создайте свое первое видео reels') || text.includes('create your first reel'));
        // Some Instagram accounts expose a selected, empty Reels collection
        // without an explanatory label. Accept only the rendered collection
        // root, no visible Reel tiles, and an exact zero profile-post counter;
        // the inventory still re-reads both surfaces and the counter before
        // coverage can be marked complete.
        const emptyCollectionRoot = nodes.some(node => node.type === 'XCUIElementTypeButton' && node.name === 'reels-grid-view');
        const verifiedZeroPostEmptySurface = expectedPostCount === 0
          && emptyCollectionRoot
          && visibleInstagramProfileTiles(xml, surface).length === 0;
        if (!explicitEmptyMessage && !verifiedZeroPostEmptySurface) {
          throw new Error('The Reels empty state is not confirmed.');
        }
      }
      return { items: [], terminalObserved: true, nextCursor: null };
    },
    async collectVideo(postId, signal) {
      abort(signal);
      const evidence = captured.get(postId);
      if (!evidence) throw new Error('The post has no verified frames from an opened profile tile.');
      return { ...evidence };
    },
  };

  if (process.env.LOCAL_IPHONE_EDITION !== '1') return adapter;
  return {
    ...adapter,
    async readPage(...args) {
      // Only a page successfully returned to the collector may advance the
      // cursor. Keep the last confirmed tile as the recovery anchor.
      const checkpoint = scan && {
        ...scan,
        seen: new Set(scan.seen),
        currentIds: new Set(scan.currentIds),
        lastTileAnchor: scan.lastTileAnchor && { ...scan.lastTileAnchor },
      };
      try {
        return await adapter.readPage(...args);
      } catch (error) {
        scan = checkpoint;
        throw error;
      }
    },
  };

  async function readTile(page: NonNullable<typeof scan>, signal: AbortSignal, captureEvidence: boolean): Promise<InstagramInventoryPage> {
    if (process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS) await appendFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'anchor-trace.jsonl'), JSON.stringify({ event: 'tile', index: page.index, scrolls: page.scrolls, positions: page.positions }) + '\n');
    if (!expectedHandle || page.index >= page.positions.length) {
      throw new Error('No fully visible post tile or verified end of the grid.');
    }
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      const viewport = instagramProfileTileViewport(await profileSource(signal), page.surface, page.scrolls > 0);
      const tile = viewport.tiles.find(candidate => tileKey(candidate) === page.positions[page.index]);
      if (!tile) throw new Error('The profile tile changed before capturing its navigation anchor.');
      const png = Buffer.from(await bounded(driver.takeScreenshot(), 'profile navigation screenshot', signal, 30_000), 'base64');
      page.lastTileAnchor = { png, viewport, tile };
    }
    // On the exact one-post case, Reels already supplied the content sample.
    // Re-open the unique grid tile and bind its canonical link to a fresh
    // visual anchor, but do not spend another full playback cycle sampling it.
    const reusedSinglePostId = captureEvidence && page.surface === 'profile-video-grid'
      && expectedPostCount === 1 && captured.size === 1 ? [...captured.keys()][0]! : null;
    const captureFrames = captureEvidence && reusedSinglePostId === null;
    const priorEvidence = (reusedSinglePostId ? captured.get(reusedSinglePostId) : undefined) ?? [...captured.values()][0];
    const input = {
      tilePosition: page.positions[page.index]!,
      expectedHandle,
      runnerBundleId,
      signal,
      frameProvider,
      priorEvidence,
      knownCaptured: captured,
    };
    let postId: string;
    let kind: InstagramInventoryPage['items'][number]['kind'];
    if (page.surface === 'profile-reels-tab') {
      const evidence = await captureInstagramProfileReelTile(driver, input, captureFrames);
      postId = evidence.postId;
      if ('frames' in evidence && evidence.frames.length > 0) captured.set(postId, evidence);
      kind = 'video';
    } else {
      try {
        const gridPost = await readInstagramProfileGridTile(driver, input, captureFrames);
        postId = gridPost.postId;
        kind = gridPost.kind;
        if (gridPost.reelEvidence) captured.set(postId, gridPost.reelEvidence);
      } catch (error) {
        // An independently captured Reel already has content and a canonical
        // ID. On an exact one-post profile, its sole owner-labelled grid video
        // is that same publication even if the grid viewer's pause overlay
        // prevents a second visual anchor from binding. Other capture failures
        // remain partial; the association never applies to multi-post grids.
        const associatedId = resolveUniqueGridReelAssociationAfterFailure(error, {
          exactProfilePostCount: expectedPostCount,
          gridTileKind: 'video',
          gridAccountHandle: expectedHandle,
          targetHandle: expectedHandle,
          reels: [...captured.values()].map(evidence => ({ postId: evidence.postId, accountHandle: evidence.accountHandle })),
        });
        if (!associatedId) throw error;
        postId = associatedId;
        kind = 'video';
      }
    }
    if (reusedSinglePostId !== null && (postId !== reusedSinglePostId || kind !== 'video')) {
      throw new Error('The one-post grid tile did not re-verify the exact previously sampled Reel ID.');
    }
    if (!page.seen.has(postId)) {
      page.seen.add(postId);
      page.newOnViewport += 1;
    }
    page.currentIds.add(postId);
    if (page.lastTileAnchor) page.lastTileAnchor.postId = postId;
    page.index += 1;
    // The tile viewport can be re-anchored when Instagram restores a profile
    // after closing a post. That may reset `index` to zero and re-read the
    // same tile; a cursor based on (scrolls, index) would then repeat and stop
    // pagination even though the adapter still has a valid next step.
    page.emittedPages += 1;
    page.cursor = `${page.surface}:${page.emittedPages}`;
    return { items: [{ postId, kind }], nextCursor: page.cursor, terminalObserved: false };
  }
}
