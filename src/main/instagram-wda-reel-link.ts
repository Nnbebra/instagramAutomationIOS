import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { TrustedIpadFrameProvider } from './ipad-fast-frame-provider.js';
import { parseXmlNodes } from './dom/fast-xml-index.js';
import { instagramPostIdFromLink, resolveInstagramPostId } from './instagram-post-link.js';
import { fingerprintInstagramReelFrame, readInstagramReelPlayer, type InstagramReelPlayer } from './instagram-reel-player.js';
import { readInstagramGridPost, readInstagramOpenedPostContext } from './instagram-post-context.js';
import type { TimedFrameFingerprint } from './media-identity.js';
import type { Driver } from './scenarios/context.js';
import { activeAppInfo } from './target-app-activator.js';
import { computeHammingDistance, computeImagePHash, type CropRect } from './video-visual-fingerprint.js';

const INSTAGRAM = 'com.burbn.instagram';
const COPY_LABELS = ['Копировать ссылку', 'Copy link', 'Copy Link', 'Скопировать ссылку'];
const DISMISS_LABELS = ['Dismiss', 'Закрыть'];
export type PostVisualAnchor = {
  pHash: string;
  squarePHash: string;
  cycleFrames?: Array<{ pHash: string; squarePHash: string }>;
};

/** Permit only a one-point WDA rounding shift while freezing local media. */
export function sameLocalInstagramMediaGeometry(a: { viewport: CropRect; rect: CropRect | null }, b: { viewport: CropRect; rect: CropRect | null }): boolean {
  if (!a.rect || !b.rect) return false;
  return (['x', 'y', 'width', 'height'] as const).every(key => a.viewport[key] === b.viewport[key]
    && Math.abs(a.rect![key] - b.rect![key]) <= 1);
}
class InstagramReplayOpenedReelPlayer extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstagramReplayOpenedReelPlayer';
  }
}
/** The player and repeated visual cycle were verified, but its paused frame
 * could not be bound to that cycle; no canonical link was read. */
export class InstagramReelCycleAnchorMismatchError extends Error {}

export interface PreparedInstagramClipboardMarker {
  previous: string;
  marker: string;
  copiedValue?: string;
  restored: boolean;
}

async function activateForeground(driver: Driver, bundleId: string): Promise<void> {
  if ((await activeAppInfo(driver)).bundleId === bundleId) return;
  const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
  const isRunner = localEdition && bundleId.endsWith('.xctrunner');
  const confirmsForeground = async (): Promise<boolean> => {
    const active = (await activeAppInfo(driver)).bundleId;
    if (active === bundleId) return true;
    // On the USB iPhone the runner's detection point can report SpringBoard
    // while Core Animation is switching windows. Require XCTest to identify
    // this exact runner as runningForeground and require an unlocked screen.
    if (!isRunner || (active && active !== 'com.apple.springboard')) return false;
    const state = await driver.executeScript('mobile: queryAppState', [{ bundleId }]).catch(() => undefined);
    return state === 4 && (await driver.executeScript('mobile: isLocked', []).catch(() => undefined)) === false;
  };
  const unlockIfLocked = async (): Promise<void> => {
    if (!localEdition) return;
    const locked = await driver.executeScript('mobile: isLocked', []).catch(() => false);
    if (locked === true) {
      await driver.executeScript('mobile: unlock', []);
      await driver.waitUntil(async () => (await driver.executeScript('mobile: isLocked', [])) === false,
        { timeout: 3000, timeoutMsg: 'Device remained locked before foreground activation.' });
    }
  };
  await unlockIfLocked();
  await driver.executeScript('mobile: activateApp', [{ bundleId }]);
  const timeout = localEdition ? 8000 : 5000;
  try {
    await driver.waitUntil(confirmsForeground,
      { timeout, timeoutMsg: `Could not confirm foreground application ${bundleId}.` });
  } catch (error) {
    if (!localEdition) throw error;
    await unlockIfLocked();
    await driver.executeScript('mobile: activateApp', [{ bundleId }]);
    try {
      await driver.waitUntil(confirmsForeground, { timeout, timeoutMsg: `Could not confirm foreground application ${bundleId}.` });
    } catch (retryError) {
      const active = (await activeAppInfo(driver)).bundleId ?? 'unknown';
      const state = await driver.executeScript('mobile: queryAppState', [{ bundleId }]).catch(() => undefined);
      const locked = await driver.executeScript('mobile: isLocked', []).catch(() => undefined);
      throw new Error(`Could not confirm foreground application ${bundleId}. Active ${active}; target state ${String(state)}; locked ${String(locked)}.`,
        { cause: retryError });
    }
  }
}

async function readClipboard(driver: Driver): Promise<string> {
  const raw = await driver.executeScript('mobile: getClipboard', [{ contentType: 'plaintext' }]);
  if (typeof raw !== 'string' || raw.length > 64_000
      || Buffer.from(raw, 'base64').toString('base64') !== raw) {
    throw new Error('WDA did not return a valid plaintext clipboard value.');
  }
  return raw;
}

async function writeClipboard(driver: Driver, content: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await driver.executeScript('mobile: setClipboard', [{ contentType: 'plaintext', content }]);
    if (await readClipboard(driver) === content) return;
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('WDA could not verify the clipboard write.');
}

/** Prepare the clipboard while the verified profile shell is open, before a
 * post is selected. Returning from WDA can reset Instagram's opened viewer. */
export async function prepareInstagramClipboardMarker(
  driver: Driver,
  runnerBundleId: string,
): Promise<PreparedInstagramClipboardMarker> {
  if ((await activeAppInfo(driver)).bundleId !== INSTAGRAM) throw new Error('Instagram is not foregrounded.');
  let previous: string | undefined;
  let marker: string | undefined;
  try {
    await activateForeground(driver, runnerBundleId);
    previous = await readClipboard(driver);
    marker = Buffer.from(`instagram-post-copy-${randomUUID()}`).toString('base64');
    await writeClipboard(driver, marker);
    const prepared: PreparedInstagramClipboardMarker = { previous, marker, restored: false };
    await activateForeground(driver, INSTAGRAM);
    return prepared;
  } catch (error) {
    if (previous !== undefined && marker !== undefined) {
      try {
        await activateForeground(driver, runnerBundleId);
        const current = await readClipboard(driver);
        if (current === marker) await writeClipboard(driver, previous);
      } finally {
        await activateForeground(driver, INSTAGRAM).catch(() => {});
      }
    }
    throw error;
  }
}

/** Restore only clipboard contents owned by this inventory attempt. */
export async function restoreInstagramClipboardMarker(
  driver: Driver,
  runnerBundleId: string,
  prepared: PreparedInstagramClipboardMarker,
  returnBundleId = INSTAGRAM,
): Promise<void> {
  if (prepared.restored) return;
  try {
    await activateForeground(driver, runnerBundleId);
    const current = await readClipboard(driver);
    if (current === prepared.marker || (prepared.copiedValue !== undefined && current === prepared.copiedValue)) {
      await writeClipboard(driver, prepared.previous);
    }
    prepared.restored = true;
  } finally {
    await activateForeground(driver, returnBundleId);
  }
}

function hasVisiblePastePermissionPrompt(xml: string): boolean {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  if (!nodes.some(node => node.type === 'XCUIElementTypeAlert')) return false;
  return nodes.some(node => /would like to paste|paste from|allow paste|разрешить вставку|вставить из/iu.test(`${node.name} ${node.label} ${node.value}`));
}

function buttonNames(xml: string, names: string[]): string[] {
  return [...new Set(parseXmlNodes(xml).filter(node => node.visible && node.enabled && node.type === 'XCUIElementTypeButton'
    && (names.includes(node.name) || names.includes(node.label)))
    .map(node => names.includes(node.name) ? node.name : node.label))];
}

/**
 * Copy the current Reel link with a verified fresh marker. Reading the clipboard
 * requires WDA to be foregrounded on a physical device.
 */
export async function readOpenedInstagramReelId(
  driver: Driver,
  runnerBundleId: string,
  signal: AbortSignal,
  visualAnchor?: PostVisualAnchor,
  clipboardMarker?: PreparedInstagramClipboardMarker,
): Promise<{ postId: string; accountHandle: string }> {
  // On iOS, returning from WDA's clipboard process can make Instagram switch
  // from the Reels canvas into its contextual-feed viewer for the same post.
  return readOpenedInstagramPostId(driver, runnerBundleId, signal,
    xml => readInstagramReelPlayer(xml) ?? readInstagramGridPost(xml) ?? readInstagramOpenedPostContext(xml),
    visualAnchor, clipboardMarker);
}

type OpenedPost = { accountHandle: string; viewport: CropRect; video?: CropRect; contentRect?: CropRect };

/** Never tap a playback surface through an end card, alert or another control. */
export function assertSafeInstagramMediaPause(xml: string, x: number, y: number): void {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  if (nodes.some(node => node.type === 'XCUIElementTypeAlert'
      || /больше видео reels|смотреть снова|more reels|watch again/iu.test(`${node.name} ${node.label}`))) {
    throw new Error('Instagram video has an end card or alert; media pause was not tapped.');
  }
  const overlapping = nodes.filter(node => node.enabled && node.type === 'XCUIElementTypeButton'
      && node.width > 0 && node.height > 0 && x >= node.x && x < node.x + node.width
      && y >= node.y && y < node.y + node.height);
  if (overlapping.length) {
    throw new Error(`An Instagram control overlaps the media pause point; no tap was sent (${overlapping.map(node => `${node.name || '<unnamed>'}@${node.x},${node.y},${node.width},${node.height}`).join(', ')}).`);
  }
}

export function instagramEndCardReplayPoint(xml: string, media: CropRect): { x: number; y: number } | null {
  const nodes = parseXmlNodes(xml).filter(node => node.visible && node.enabled);
  if (nodes.some(node => node.type === 'XCUIElementTypeAlert')) throw new Error('Cannot replay through an Instagram alert.');
  const replay = nodes.filter(node => node.type === 'XCUIElementTypeButton'
    && [node.name, node.label].some(value => ['Смотреть снова', 'Watch again', 'Replay'].includes(value)));
  if (!replay.length) return null;
  if (replay.length !== 1) throw new Error('Instagram replay control is ambiguous.');
  const button = replay[0]!;
  const x = button.x + Math.floor(button.width / 2);
  const y = button.y + Math.floor(button.height / 2);
  if (button.width <= 0 || button.height <= 0 || x < media.x || x >= media.x + media.width
      || y < media.y || y >= media.y + media.height) throw new Error('Instagram replay control is outside the selected media.');
  const overlapping = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node !== button
    && node.width > 0 && node.height > 0 && x >= node.x && x < node.x + node.width && y >= node.y && y < node.y + node.height);
  if (overlapping.length) throw new Error('Instagram replay control is overlapped.');
  return { x, y };
}

/** Instagram's landscape contextual viewer lays a portrait Reel into a wider cell. */
function selectedMediaRect(post: OpenedPost): CropRect | null {
  const rect = post.video ?? post.contentRect;
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  if (!post.video && rect.width / rect.height > 9 / 16) {
    const width = rect.height * 9 / 16;
    // The contextual landscape feed reserves a 20 point top navigation strip;
    // the Reels viewer removes it when the same post is restored after WDA.
    const topOffset = post.viewport.width > post.viewport.height ? 20 : 0;
    return { x: rect.x + (rect.width - width) / 2, y: rect.y - topOffset, width, height: rect.height };
  }
  return rect;
}

/** The same iPad post can change its reported bounds slightly after replay. */
export function compatibleInstagramReplayGeometry(before: CropRect, after: CropRect): boolean {
  if ([before.width, before.height, after.width, after.height].some(value => value <= 0)) return false;
  const toleranceX = before.width * 0.02;
  const toleranceY = before.height * 0.02;
  return Math.abs(before.x - after.x) <= toleranceX && Math.abs(before.y - after.y) <= toleranceY
    && Math.abs(before.width - after.width) <= toleranceX && Math.abs(before.height - after.height) <= toleranceY;
}

/** Contextual iPad posts reserve a 20-point top bar that the Reel player
 * removes; on iPhone, contextual-feed reserves a ~98pt nav bar and bottom tab
 * bar that expand to full-screen Reel bounds. Accept these observed
 * transitions only with the same viewport and exact author, checked by caller. */
export function compatibleInstagramReelHandoffGeometry(before: CropRect, after: CropRect): boolean {
  if (compatibleInstagramReplayGeometry(before, after)) return true;
  const removedTopBar = before.y - after.y;
  if (removedTopBar >= 18 && removedTopBar <= 22
      && compatibleInstagramReplayGeometry({ ...before, y: before.y - 20 }, after)) {
    return true;
  }
  const beforeCenterX = before.x + before.width / 2;
  const afterCenterX = after.x + after.width / 2;
  return process.env.LOCAL_IPHONE_EDITION === '1'
    && Math.abs(beforeCenterX - afterCenterX) <= 12
    && before.width >= after.width * 0.78 && before.width <= after.width + 16
    && before.y >= 56 && after.y <= 2
    && after.height >= before.height + 80 && after.height <= before.height + before.y + 120;
}

/** Capture a screenshot identity anchor for a profile tile before WDA app switching. */
export async function captureOpenedInstagramPostVisualAnchor(
  driver: Driver,
  readPost: (xml: string) => OpenedPost | null,
  pauseVideo = false,
): Promise<PostVisualAnchor> {
  let post = readPost(await driver.getPageSource());
  let rect = post ? selectedMediaRect(post) : null;
  if (!post || !rect) {
    throw new Error('Cannot capture a visual identity anchor for the opened Instagram post.');
  }
  if (pauseVideo) {
    // Landscape iPad contextual-feed videos keep playing while WDA is brought
    // forward. Freeze the opened media before anchoring; if it was already
    // paused, the first tap resumes it and the second attempt pauses it again.
    let stableAnchor: PostVisualAnchor | null = null;
    const viewportBounds = ({ x, y, width, height }: CropRect) => ({ x, y, width, height });
    let geometry = JSON.stringify({ viewport: viewportBounds(post.viewport), rect });
    for (let attempt = 0; attempt < 2 && !stableAnchor; attempt += 1) {
      let beforeTap = await driver.getPageSource();
      let currentPost = readPost(beforeTap);
      if (!currentPost || currentPost.accountHandle !== post.accountHandle
          || (process.env.LOCAL_IPHONE_EDITION === '1'
            ? !sameLocalInstagramMediaGeometry({ viewport: post.viewport, rect }, { viewport: currentPost.viewport, rect: selectedMediaRect(currentPost) })
            : JSON.stringify({ viewport: viewportBounds(currentPost.viewport), rect: selectedMediaRect(currentPost) }) !== geometry)) {
        throw new Error('Instagram post identity or geometry changed before the media pause.');
      }
      const replay = instagramEndCardReplayPoint(beforeTap, rect);
      if (replay) {
        await driver.execute('mobile: tap', { ...replay, duration: 0.15 });
        let replayOpenedVerifiedReel = false;
        await driver.waitUntil(async () => {
          beforeTap = await driver.getPageSource();
          const reelPlayer = readInstagramReelPlayer(beforeTap);
          if (reelPlayer) {
            if (reelPlayer.accountHandle !== post!.accountHandle
                || JSON.stringify(viewportBounds(reelPlayer.viewport)) !== JSON.stringify(viewportBounds(post!.viewport))
                || !compatibleInstagramReelHandoffGeometry(rect!, reelPlayer.video)) {
              throw new Error('Instagram Reel author, viewport or media geometry changed after replay.');
            }
            replayOpenedVerifiedReel = true;
            return true;
          }
          currentPost = readPost(beforeTap);
          if (!currentPost) return false;
          const replayRect = selectedMediaRect(currentPost);
          if (!replayRect) return false;
          if (currentPost.accountHandle !== post!.accountHandle
              || JSON.stringify(viewportBounds(currentPost.viewport)) !== JSON.stringify(viewportBounds(post!.viewport))
              || !compatibleInstagramReplayGeometry(rect!, replayRect)) {
            throw new Error(`Instagram post identity or geometry changed after replay (expected @${post!.accountHandle} ${geometry}; observed @${currentPost.accountHandle} ${JSON.stringify({ viewport: viewportBounds(currentPost.viewport), rect: replayRect })}).`);
          }
          return instagramEndCardReplayPoint(beforeTap, rect!) === null;
        }, { timeout: 5000, timeoutMsg: 'Instagram end card did not close after replay.' });
        if (replayOpenedVerifiedReel) throw new InstagramReplayOpenedReelPlayer('Replay opened the verified Reel player.');
        if (!currentPost) throw new Error('Instagram post is unavailable after replay.');
        post = currentPost;
        rect = selectedMediaRect(currentPost)!;
        geometry = JSON.stringify({ viewport: viewportBounds(post.viewport), rect });
      }
      const points = (process.env.LOCAL_IPHONE_EDITION === '1'
        ? [[0.5, 0.5], [0.3, 0.4], [0.7, 0.4], [0.3, 0.6], [0.7, 0.6]] : [[0.5, 0.5]])
        .map(([x, y]) => ({ x: rect!.x + Math.floor(rect!.width * x!), y: rect!.y + Math.floor(rect!.height * y!) }));
      let pausePoint: { x: number; y: number } | undefined;
      let pauseError: unknown;
      for (const point of points) {
        try { assertSafeInstagramMediaPause(beforeTap, point.x, point.y); pausePoint = point; break; }
        catch (error) { pauseError = error; }
      }
      if (!pausePoint) throw pauseError;
      await driver.execute('mobile: tap', {
        ...pausePoint, duration: 0.15,
      });
      await new Promise(resolve => setTimeout(resolve, 500));
      const first = Buffer.from(await driver.takeScreenshot(), 'base64');
      await new Promise(resolve => setTimeout(resolve, 700));
      const second = Buffer.from(await driver.takeScreenshot(), 'base64');
      const currentXml = await driver.getPageSource();
      // A tap on an inline iPhone post can open Reels instead of pausing it.
      // Discard the inline samples and let the existing Reel sampler verify the full cycle.
      if (process.env.LOCAL_IPHONE_EDITION === '1' && !readInstagramReelPlayer(beforeTap)) {
        const player = readInstagramReelPlayer(currentXml);
        if (player && player.accountHandle === post.accountHandle
          && JSON.stringify(viewportBounds(player.viewport)) === JSON.stringify(viewportBounds(post.viewport))
          && compatibleInstagramReelHandoffGeometry(rect, player.video)) {
          throw new InstagramReplayOpenedReelPlayer('Inline video opened the verified Reel player.');
        }
      }
      const firstAnchor = anchorFromScreenshot(post, first);
      const secondAnchor = anchorFromScreenshot(post, second);
      const current = readPost(currentXml);
      if (!current || current.accountHandle !== post.accountHandle
          || (process.env.LOCAL_IPHONE_EDITION === '1'
            ? !sameLocalInstagramMediaGeometry({ viewport: post.viewport, rect }, { viewport: current.viewport, rect: selectedMediaRect(current) })
            : JSON.stringify({ viewport: viewportBounds(current.viewport), rect: selectedMediaRect(current) }) !== geometry)) {
        if (process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS) await Promise.all([
          writeFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'freeze-before.xml'), beforeTap),
          writeFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'freeze-after.xml'), currentXml),
          writeFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'freeze-after.png'), second),
          writeFile(path.join(process.env.LOCAL_IPHONE_ANCHOR_DIAGNOSTICS, 'freeze-geometry.json'), JSON.stringify({ expected: { viewport: viewportBounds(post.viewport), rect }, current })),
        ]);
        throw new Error('Instagram post identity or geometry changed while freezing the video.');
      }
      if (computeHammingDistance(firstAnchor.pHash, secondAnchor.pHash) <= 2
          && computeHammingDistance(firstAnchor.squarePHash, secondAnchor.squarePHash) <= 2) stableAnchor = secondAnchor;
    }
    if (!stableAnchor) throw new Error('Could not freeze the selected Instagram video before binding its canonical ID.');
    return stableAnchor;
  }
  const screenshot = Buffer.from(await driver.takeScreenshot(), 'base64');
  return anchorFromScreenshot(post, screenshot);
}

function anchorFromScreenshot(post: OpenedPost, screenshot: Buffer): PostVisualAnchor {
  const rect = selectedMediaRect(post);
  if (!rect) throw new Error('Opened Instagram post has no media rectangle.');
  const dims = PNG.sync.read(screenshot);
  const scaleX = dims.width / post.viewport.width;
  const scaleY = dims.height / post.viewport.height;
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || Math.abs(scaleX / scaleY - 1) > 0.04) {
    throw new Error('Instagram screenshot dimensions do not match the opened post viewport.');
  }
  const crop = {
    x: Math.round((rect.x - post.viewport.x + rect.width * 0.12) * scaleX),
    y: Math.round((rect.y - post.viewport.y + rect.height * 0.10) * scaleY),
    width: Math.floor(rect.width * 0.76 * scaleX),
    height: Math.floor(rect.height * 0.66 * scaleY),
  };
  const size = Math.min(crop.width, crop.height);
  if (size < 32) throw new Error('Instagram post is too small for a reliable visual identity anchor.');
  const square = { x: crop.x + Math.floor((crop.width - size) / 2), y: crop.y + Math.floor((crop.height - size) / 2), width: size, height: size };
  const anchor = {
    pHash: computeImagePHash(screenshot, crop),
    squarePHash: computeImagePHash(screenshot, square),
  };
  if (anchor.pHash === '0000000000000000' || anchor.pHash === 'ffffffffffffffff'
      || anchor.squarePHash === '0000000000000000' || anchor.squarePHash === 'ffffffffffffffff') {
    throw new Error('Selected Instagram media produced a blank visual identity anchor.');
  }
  return anchor;
}

/** Copy a post ID only when the caller can verify the currently opened viewer. */
export async function readOpenedInstagramPostId(
  driver: Driver,
  runnerBundleId: string,
  signal: AbortSignal,
  readPost: (xml: string) => OpenedPost | null,
  visualAnchor?: PostVisualAnchor,
  clipboardMarker?: PreparedInstagramClipboardMarker,
): Promise<{ postId: string; accountHandle: string }> {
  const foreground = async (bundleId: string) => {
    if (process.env.LOCAL_IPHONE_EDITION === '1') return activateForeground(driver, bundleId);
    if ((await activeAppInfo(driver)).bundleId === bundleId) return;
    await driver.executeScript('mobile: activateApp', [{ bundleId }]);
    await driver.waitUntil(async () => (await activeAppInfo(driver)).bundleId === bundleId,
      { timeout: 5000, timeoutMsg: `Could not confirm foreground application ${bundleId}.` });
  };
  const readClipboard = async () => {
    const raw = await driver.executeScript('mobile: getClipboard', [{ contentType: 'plaintext' }]);
    if (typeof raw !== 'string' || raw.length > 64_000
        || Buffer.from(raw, 'base64').toString('base64') !== raw) {
      throw new Error('WDA did not return a valid plaintext clipboard value.');
    }
    return raw;
  };
  const writeClipboard = async (content: string) => {
    await driver.executeScript('mobile: setClipboard', [{ contentType: 'plaintext', content }]);
    if (await readClipboard() !== content) throw new Error('WDA could not verify the clipboard write.');
  };
  const clickExact = async (xml: string, names: string[]) => {
    signal.throwIfAborted();
    const buttons = buttonNames(xml, names);
    if (buttons.length !== 1) throw new Error('Could not identify one visible Instagram link control.');
    if (COPY_LABELS.includes(buttons[0]!) || process.env.LOCAL_IPHONE_EDITION === '1') {
      const copyButton = parseXmlNodes(xml).filter(node => node.visible && node.enabled
        && node.type === 'XCUIElementTypeButton' && (node.name === buttons[0] || node.label === buttons[0]));
      if (copyButton.length !== 1 || copyButton[0]!.width <= 0 || copyButton[0]!.height <= 0) {
        throw new Error('Could not identify one tappable Instagram link control.');
      }
      const target = copyButton[0]!;
      signal.throwIfAborted();
      await driver.execute('mobile: tap', {
        x: target.x + Math.floor(target.width / 2),
        y: target.y + Math.floor(target.height / 2),
        duration: 0.15,
      });
      return;
    }
    const button = await driver.$(`-ios predicate string:type == "XCUIElementTypeButton" AND visible == 1 AND name == ${JSON.stringify(buttons[0])}`);
    if (!await button.isDisplayed()) throw new Error('Instagram link control is no longer visible.');
    signal.throwIfAborted();
    await button.click();
  };
  let postSwitchVerification = 'not checked';
  let visualMismatchDetail = 'media screenshot did not match the selected-post visual anchor';
  const visualMatches = (post: OpenedPost, screenshotBase64: string): boolean => {
    if (!visualAnchor) return true;
    const rect = selectedMediaRect(post);
    if (!rect) {
      visualMismatchDetail = 'the restored accessibility surface has no selected-media bounds';
      return false;
    }
    const screenshot = Buffer.from(screenshotBase64, 'base64');
    // Use the same central content area on both the full-screen Reel and its
    // contextual feed surface, excluding most controls and letterboxing.
    const { viewport } = post;
    const dims = PNG.sync.read(screenshot);
    if (!dims || Math.abs((dims.width / viewport.width) / (dims.height / viewport.height) - 1) > 0.04) {
      visualMismatchDetail = 'the restored screenshot and accessibility viewport have different geometry';
      return false;
    }
    const scaleX = dims.width / viewport.width;
    const scaleY = dims.height / viewport.height;
    const crop = {
      x: Math.round((rect.x - viewport.x + rect.width * 0.12) * scaleX),
      y: Math.round((rect.y - viewport.y + rect.height * 0.10) * scaleY),
      width: Math.floor(rect.width * 0.76 * scaleX),
      height: Math.floor(rect.height * 0.66 * scaleY),
    };
    const size = Math.min(crop.width, crop.height);
    if (size < 32) {
      visualMismatchDetail = 'the restored selected-media crop is too small';
      return false;
    }
    const square = { x: crop.x + Math.floor((crop.width - size) / 2), y: crop.y + Math.floor((crop.height - size) / 2), width: size, height: size };
    const full = computeImagePHash(screenshot, crop);
    const sq = computeImagePHash(screenshot, square);
    if (visualAnchor.cycleFrames && visualAnchor.cycleFrames.length > 0) {
      const cycleMatch = visualAnchor.cycleFrames.some(frame =>
        computeHammingDistance(frame.pHash, full) <= 24 && computeHammingDistance(frame.squarePHash, sq) <= 28);
      if (cycleMatch) return true;
    }
    const fullDistance = computeHammingDistance(visualAnchor.pHash, full);
    const squareDistance = computeHammingDistance(visualAnchor.squarePHash, sq);
    visualMismatchDetail = `media screenshot did not match the selected-post visual anchor (full=${fullDistance}/10, square=${squareDistance}/10)`;
    return fullDistance <= 10 && squareDistance <= 10;
  };
  const assertSamePost = async (xml: string): Promise<OpenedPost | null> => {
    const post = readPost(xml);
    if (!post) { postSwitchVerification = 'post accessibility parser did not recognize the restored screen'; return null; }
    if (post.accountHandle !== expectedAccountHandle) {
      postSwitchVerification = `author changed to ${post.accountHandle}`;
      return null;
    }
    if (visualAnchor && !visualMatches(post, await driver.takeScreenshot())) {
      postSwitchVerification = visualMismatchDetail;
      return null;
    }
    postSwitchVerification = 'exact author and media anchor matched';
    return post;
  };

  signal.throwIfAborted();
  if ((await activeAppInfo(driver)).bundleId !== INSTAGRAM) throw new Error('Instagram is not foregrounded.');
  const before = readPost(await driver.getPageSource());
  if (!before) throw new Error('Could not verify the opened Instagram post.');
  const expectedAccountHandle = before.accountHandle;

  let previous: string | undefined = clipboardMarker?.previous;
  let marker: string | undefined = clipboardMarker?.marker;
  let wroteMarker = !!clipboardMarker;
  let postId: string | null = null;
  let copiedLinkBoundToPost = false;
  try {
    let returnedAccount: string | null = null;
    let post = await driver.getPageSource();
    if (clipboardMarker) {
      let verifiedPost = await assertSamePost(post);
      // On the local phone the player may resume while the pre-armed marker
      // remains valid. Observe a bounded portion of the verified cycle and
      // accept only a frame that actually matches its existing evidence.
      if (!verifiedPost && process.env.LOCAL_IPHONE_EDITION === '1' && visualAnchor?.cycleFrames?.length) {
        const until = performance.now() + 30_000;
        while (!verifiedPost && performance.now() < until) {
          signal.throwIfAborted();
          await new Promise(resolve => setTimeout(resolve, 500));
          post = await driver.getPageSource();
          verifiedPost = await assertSamePost(post);
        }
      }
      if (!verifiedPost) {
        throw new Error(`The pre-armed marker returned to a different Instagram post (${postSwitchVerification}).`);
      }
    } else {
      await foreground(runnerBundleId);
      previous = await readClipboard();
      marker = Buffer.from(`instagram-post-copy-${randomUUID()}`).toString('base64');
      signal.throwIfAborted();
      wroteMarker = true;
      await writeClipboard(marker);

      await foreground(INSTAGRAM);
      await driver.waitUntil(async () => {
        signal.throwIfAborted();
        try {
          post = await driver.getPageSource();
        } catch (error) {
          const detail = error instanceof Error ? error.message.slice(0, 180) : String(error).slice(0, 180);
          postSwitchVerification = `WDA could not read the restored screen: ${detail}`;
          return false;
        }
        returnedAccount = (await assertSamePost(post))?.accountHandle ?? null;
        return returnedAccount === before.accountHandle;
      }, { timeout: 7000, timeoutMsg: `Instagram post changed during app switch (expected ${expectedAccountHandle}, observed ${returnedAccount ?? 'unreadable'}; ${postSwitchVerification}).` });
    }
    const sendControls = buttonNames(post, ['send-button']);
    const postOptions = buttonNames(post, ['more_options']);
    if (sendControls.length === 1) {
      await clickExact(post, ['send-button']);
    } else if (sendControls.length === 0 && postOptions.length === 1) {
      // iPad landscape profile-grid posts expose Copy link from this post's
      // options menu instead of the share action row.
      await clickExact(post, ['more_options']);
    } else {
      throw new Error('Could not identify one visible Instagram post link control.');
    }
    let sheet = '';
    let copyFound = false;
    let scrolledShareActions = false;
    const sheetDeadline = performance.now() + (process.env.LOCAL_IPHONE_EDITION === '1' ? 30_000 : 6000);
    while (performance.now() < sheetDeadline) {
      signal.throwIfAborted();
      sheet = await driver.getPageSource();
      if (buttonNames(sheet, COPY_LABELS).length >= 1) {
        copyFound = true;
        break;
      }
      if (process.env.LOCAL_IPHONE_EDITION === '1' && !scrolledShareActions) {
        const nodes = parseXmlNodes(sheet).filter(node => node.visible);
        const modal = nodes.filter(node => node.name === 'ig-partial-modal-sheet-view-controller-content');
        const rows = nodes.filter(node => node.type === 'XCUIElementTypeScrollView'
          && node.width >= before.viewport.width * 0.8 && node.height >= 60 && node.height <= 200
          && node.y >= before.viewport.y + before.viewport.height * 0.6);
        const share = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'Share to…');
        if (modal.length === 1 && rows.length === 1 && share.length === 1) {
          const row = rows[0]!;
          const y = Math.min(before.viewport.y + before.viewport.height - 40, row.y + Math.floor(row.height * 0.52));
          await driver.performActions([{ type: 'pointer', id: 'share-action-row', parameters: { pointerType: 'touch' }, actions: [
            { type: 'pointerMove', duration: 0, x: row.x + Math.floor(row.width * 0.82), y },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerMove', duration: 600, x: row.x + Math.floor(row.width * 0.17), y },
            { type: 'pointerUp', button: 0 },
          ] }]);
          await driver.releaseActions();
          scrolledShareActions = true;
          continue;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!copyFound) {
      if (postOptions.length === 1 && sendControls.length === 0) {
        await driver.execute('mobile: tap', { x: 100, y: 100, duration: 0.15 });
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      throw new Error('Instagram copy-link action is not visible.');
    }
    await clickExact(sheet, COPY_LABELS);
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      await new Promise(resolve => setTimeout(resolve, 900));
    }

    // The iPad can keep the copy sheet open. Dismiss only the observed copy
    // sheet by touching its background, then confirm the player has returned.
    const afterCopy = await driver.getPageSource();
    if (buttonNames(afterCopy, COPY_LABELS).length === 1) {
      const dismissRegions = parseXmlNodes(afterCopy).filter(node => node.visible && node.name === 'PopoverDismissRegion');
      const { viewport } = before;
      if (dismissRegions.length === 1) {
        await driver.performActions([{ type: 'pointer', id: 'dismiss-copy-sheet',
          parameters: { pointerType: 'touch' }, actions: [
            { type: 'pointerMove', duration: 0, x: viewport.x + Math.floor(viewport.width / 2), y: viewport.y + Math.floor(viewport.height / 12) },
            { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 },
          ] }]);
        await driver.releaseActions();
      } else if (dismissRegions.length === 0) {
        // iPhone's native share sheet has no PopoverDismissRegion. The Copy
        // action is already verified, so tap only the dimmed video backdrop
        // above the sheet; never touch a suggested contact or share target.
        await driver.execute('mobile: tap', {
          x: viewport.x + Math.floor(viewport.width / 2),
          y: viewport.y + Math.floor(viewport.height * 0.20),
          duration: 0.15,
        });
      } else {
        throw new Error('Cannot dismiss an ambiguous Instagram copy sheet safely.');
      }
      await driver.waitUntil(async () => buttonNames(await driver.getPageSource(), COPY_LABELS).length === 0,
        { timeout: 5000, timeoutMsg: 'Instagram copy sheet remained open after its safe dismissal gesture.' });
    }
    const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
    const copyVerificationMessage = 'Could not confirm the Instagram post after copying its link.';
    try {
      await driver.waitUntil(async () => {
        signal.throwIfAborted();
        const xml = await driver.getPageSource();
        signal.throwIfAborted();
        if (localEdition && buttonNames(xml, COPY_LABELS).length !== 0) return false;
        return !!(await assertSamePost(xml));
      }, {
        // On this iPhone, a source read plus a native frame can exceed 12s.
        // Leave time for a second verified observation through the transition.
        timeout: localEdition ? 35_000 : 5000,
        timeoutMsg: copyVerificationMessage,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!localEdition) throw error;
      throw new Error(`${copyVerificationMessage} Last observation: ${postSwitchVerification}.`, { cause: error });
    }
    // This is the decisive identity check: the Copy link action was invoked
    // from the exact selected post, and Instagram still showed that author and
    // visual anchor after the sheet closed. Switching to WDA to read the
    // clipboard can make Instagram restore the profile shell, so a later
    // failure to keep the viewer open must not discard this already-bound ID.
    copiedLinkBoundToPost = true;

    await foreground(runnerBundleId);
    const readUrlClipboard = async () => {
      const urlValue = await driver.executeScript('mobile: getClipboard', [{ contentType: 'url' }]);
      if (typeof urlValue !== 'string' || urlValue.length > 64_000
          || Buffer.from(urlValue, 'base64').toString('base64') !== urlValue) {
        throw new Error('WDA did not return a valid URL clipboard value.');
      }
      return urlValue;
    };
    let copied = await readClipboard();
    if (!copied && process.env.LOCAL_IPHONE_EDITION === '1') {
      // Instagram can put a URL object on the pasteboard without a plaintext
      // representation. WDA exposes those as separate content types.
      copied = await readUrlClipboard();
    }
    if (!copied && process.env.LOCAL_IPHONE_EDITION === '1') {
      await driver.waitUntil(async () => {
        signal.throwIfAborted();
        return (await activeAppInfo(driver)).bundleId === runnerBundleId;
      }, { timeout: 2000, interval: 200 }).catch(() => {});
      signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, 300));
      signal.throwIfAborted();
      copied = await readClipboard();
      if (!copied) copied = await readUrlClipboard();
    }
    if (clipboardMarker) clipboardMarker.copiedValue = copied;
    if (!marker) throw new Error('The canonical Instagram link marker was not prepared.');
    postId = copied === marker ? null : instagramPostIdFromLink(Buffer.from(copied, 'base64').toString('utf8'));
    if (!postId && copied !== marker && process.env.LOCAL_IPHONE_EDITION === '1') {
      try {
        postId = await resolveInstagramPostId(Buffer.from(copied, 'base64').toString('utf8'),
          AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
      } catch { signal.throwIfAborted(); }
    }
    if (!postId) {
      const text = Buffer.from(copied, 'base64').toString('utf8');
      let kind = copied === marker ? 'marker retained' : text.length === 0 ? 'empty clipboard' : 'unrecognized clipboard content';
      if (text.length === 0 && copied !== marker && process.env.LOCAL_IPHONE_EDITION === '1') {
        const promptXml = await driver.getPageSource().catch(() => '');
        if (hasVisiblePastePermissionPrompt(promptXml)) {
          kind = 'WDA Paste from Other Apps permission prompt is blocking clipboard read';
        }
      }
      try { const url = new URL(text); kind = `URL host ${url.hostname}, path prefix ${url.pathname.split('/')[1] ?? ''}`; } catch { /* Do not log clipboard contents. */ }
      throw new Error(`Instagram did not replace the fresh marker with a canonical post link (${kind}).`);
    }
  } finally {
    try {
      if (clipboardMarker) {
        await restoreInstagramClipboardMarker(driver, runnerBundleId, clipboardMarker);
      } else if (wroteMarker && previous !== undefined) {
        await foreground(runnerBundleId);
        await writeClipboard(previous);
      }
    } finally {
      await foreground(INSTAGRAM);
    }
  }
  signal.throwIfAborted();
  let dismissedRestoredSheet = false;
  try {
    await driver.waitUntil(async () => {
      signal.throwIfAborted();
      const returned = await driver.getPageSource();
      // Some iOS Instagram builds restore the in-app Copy link sheet after
      // foregrounding Instagram from WDA. Dismiss only the uniquely observed
      // sheet handle after the canonical link has already been copied. The
      // underlying post can remain in the accessibility tree, so check for the
      // overlay before accepting the post as restored.
      const nodes = parseXmlNodes(returned).filter(node => node.visible && node.enabled
        && node.type === 'XCUIElementTypeButton');
      const copy = nodes.filter(node => COPY_LABELS.includes(node.name) || COPY_LABELS.includes(node.label));
      const dismiss = nodes.filter(node => DISMISS_LABELS.includes(node.name) || DISMISS_LABELS.includes(node.label));
      if (copy.length > 1 || dismiss.length > 1) throw new Error('Could not safely dismiss Instagram Copy link overlay.');
      if (copy.length === 1) {
        if (!dismissedRestoredSheet) {
          if (dismiss.length === 1) {
            const button = dismiss[0]!;
            await driver.execute('mobile: tap', {
              x: button.x + Math.floor(button.width / 2),
              y: button.y + Math.floor(button.height / 2),
              duration: 0.15,
            });
          } else {
            const regions = parseXmlNodes(returned).filter(node => node.visible && node.name === 'PopoverDismissRegion');
            if (regions.length > 1) throw new Error('Instagram Copy link overlay has ambiguous dismissal regions.');
            const { viewport } = before;
            await driver.execute('mobile: tap', {
              x: viewport.x + Math.floor(viewport.width / 2),
              y: viewport.y + Math.floor(viewport.height * (regions.length === 1 ? 1 / 12 : 0.2)),
              duration: 0.15,
            });
          }
          dismissedRestoredSheet = true;
        }
        return false;
      }
      return !!(await assertSamePost(returned));
    }, { timeout: 5000, timeoutMsg: 'Could not verify the post after restoring Instagram.' });
  } catch (error) {
    signal.throwIfAborted();
    // Clipboard contents are accepted only after a fresh canonical ID was
    // copied from a post that was re-confirmed by author and frame anchor.
    // The caller still has to restore and verify its exact profile surface.
    if (!postId || !copiedLinkBoundToPost) throw error;
  }
  if (!postId) throw new Error('Could not verify the copied post ID.');
  return { postId, accountHandle: before.accountHandle };
}

export interface OpenedInstagramReelEvidence {
  postId: string;
  accountHandle: string;
  durationSeconds?: number;
  frames: TimedFrameFingerprint[];
}

export function hasSufficientGridVideoFrames(frames: TimedFrameFingerprint[]): boolean {
  const valid = frames.filter(frame => frame.informative && /^[a-f0-9]{16}$/iu.test(frame.pHash ?? '')
    && /^[a-f0-9]{16}$/iu.test(frame.squarePHash ?? '') && Number.isFinite(frame.atSeconds));
  return valid.length >= 3 && new Set(valid.map(frame => `${frame.pHash}:${frame.squarePHash}`)).size >= 3
    && valid.at(-1)!.atSeconds - valid[0]!.atSeconds >= 2
    && valid.every((frame, index) => index === 0 || frame.atSeconds > valid[index - 1]!.atSeconds);
}

/** Sample an explicitly labeled grid video whose contextual viewer lacks the
 * Reels playback-percent control. A canonical post ID is accepted only after
 * distinct ordered media frames and the same author/media geometry are bound. */
export async function captureOpenedInstagramGridVideoEvidence(
  driver: Driver,
  runnerBundleId: string,
  signal: AbortSignal,
  expectedHandle: string,
  readPost: (xml: string) => { accountHandle: string; viewport: CropRect; video?: CropRect; contentRect?: CropRect } | null,
  clipboardMarker?: PreparedInstagramClipboardMarker,
  frameProvider?: TrustedIpadFrameProvider,
): Promise<OpenedInstagramReelEvidence> {
  const first = readPost(await driver.getPageSource());
  if (!first || first.accountHandle !== expectedHandle) throw new Error('The opened grid video is not bound to the expected author.');
  const videoRect = selectedMediaRect(first);
  if (!videoRect) throw new Error('The opened grid video has no verifiable media bounds.');
  const geometry = JSON.stringify({ viewport: first.viewport, videoRect });
  const restartEndedVideo = async (): Promise<OpenedInstagramReelEvidence> => {
    try {
      await captureOpenedInstagramPostVisualAnchor(driver, readPost, true);
    } catch (error) {
      if (!(error instanceof InstagramReplayOpenedReelPlayer)) throw error;
      const evidence = await captureOpenedInstagramReelEvidence(driver, runnerBundleId, signal, undefined, clipboardMarker, frameProvider);
      if (evidence.accountHandle !== expectedHandle) throw new Error('The replayed Reel belongs to a different profile.');
      return evidence;
    }
    throw new Error('The ended grid video did not reopen in a verified Reel player.');
  };
  const player: InstagramReelPlayer = {
    accountHandle: first.accountHandle, playbackPercent: 0, viewport: first.viewport, video: videoRect,
  };
  const started = performance.now();
  const frames: TimedFrameFingerprint[] = [];
  for (let index = 0; index < 8; index += 1) {
    signal.throwIfAborted();
    const source = await driver.getPageSource();
    const current = readPost(source);
    if (!current || current.accountHandle !== expectedHandle
        || JSON.stringify({ viewport: current.viewport, videoRect: selectedMediaRect(current) }) !== geometry) {
      throw new Error('Grid video author or media bounds changed while sampling.');
    }
    // Short grid videos can end between two WDA reads. The end card is static,
    // so sampling it eight times cannot establish video identity. Replay only
    // its unique in-media control, then require the same-author Reel player.
    if (instagramEndCardReplayPoint(source, videoRect)) return restartEndedVideo();
    const screenshot = Buffer.from(await driver.takeScreenshot(), 'base64');
    const frame = fingerprintInstagramReelFrame(player, screenshot, (performance.now() - started) / 1000);
    if (frame.informative && !frames.some(prior => prior.pHash === frame.pHash
        && prior.squarePHash === frame.squarePHash)) frames.push(frame);
    if (frames.length >= 5) break;
    await new Promise(resolve => setTimeout(resolve, 650));
  }
  if (!hasSufficientGridVideoFrames(frames)) {
    throw new Error('The opened grid video did not provide three distinct informative frames over time.');
  }
  let anchor: PostVisualAnchor;
  try {
    anchor = await captureOpenedInstagramPostVisualAnchor(driver, readPost, true);
  } catch (error) {
    if (!(error instanceof InstagramReplayOpenedReelPlayer)) throw error;
    const evidence = await captureOpenedInstagramReelEvidence(driver, runnerBundleId, signal, undefined, clipboardMarker, frameProvider);
    if (evidence.accountHandle !== expectedHandle) throw new Error('The replayed Reel belongs to a different profile.');
    return evidence;
  }
  const identity = await readOpenedInstagramPostId(driver, runnerBundleId, signal, readPost, {
    ...anchor,
    cycleFrames: frames.filter(f => f.informative && f.pHash && f.squarePHash).map(f => ({ pHash: f.pHash!, squarePHash: f.squarePHash! })),
  }, clipboardMarker);
  if (identity.accountHandle !== expectedHandle) throw new Error('The grid video canonical ID belongs to a different author.');
  return { ...identity, frames };
}

// Appium snapshots can take a sizable fraction of a short Reel's playback
// time. Allow a single observed jump up to 40% while still requiring at least
// five distinct frames spanning 85% of a cycle and a time/progress fit.
const MAX_REEL_SAMPLE_ADVANCE_PERCENT = 40;
const MAX_REEL_SAMPLE_GAP_PERCENT = 40;
const MAX_FIRST_REEL_SAMPLE_PERCENT = 30;
export const INSTAGRAM_REEL_SAMPLING_BOUNDS = {
  standard: { playbackBudgetMs: 120_000, maxBurstFrames: 144 },
  trustedFrameProvider: { playbackBudgetMs: 240_000, maxBurstFrames: 640 },
} as const;

/** Resolve a complete playback cycle from two repeated ordered visual sequences
 * when Instagram's accessibility progress value jumps or resets inaccurately. */
export function findRepeatedInstagramReelCycle(input: Array<{ time: number; frame: TimedFrameFingerprint }>): {
  durationSeconds: number;
  frames: TimedFrameFingerprint[];
} | null {
  const samples = input.filter(sample => Number.isFinite(sample.time) && sample.frame.informative
    && /^[a-f0-9]{16}$/iu.test(sample.frame.pHash ?? '')
    && /^[a-f0-9]{16}$/iu.test(sample.frame.squarePHash ?? ''))
    .sort((a, b) => a.time - b.time);
  const intervals: number[] = [];
  for (let i = 1; i < samples.length; i += 1) {
    const dt = samples[i]!.time - samples[i - 1]!.time;
    if (dt > 0.05) intervals.push(dt);
  }
  const medianInterval = intervals.length > 0
    ? [...intervals].sort((a, b) => a - b)[Math.floor(intervals.length / 2)]!
    : 0.5;
  // Keep the absolute floor small for short clips, but adapt to the observed
  // sampling interval on slower WDA transports to bridge roundtrip jitter.
  const toleranceFor = (period: number) => Math.max(0.35, period * 0.06, medianInterval * 0.65);
  const minRequiredFrames = medianInterval > 1.2 ? 4 : 8;
  const minRequiredLength = minRequiredFrames * 2;
  for (let startIndex = 0; startIndex < samples.length - minRequiredLength; startIndex += 1) {
    const start = samples[startIndex]!;
    for (let repeatIndex = startIndex + minRequiredFrames; repeatIndex < samples.length - minRequiredFrames; repeatIndex += 1) {
      const period = samples[repeatIndex]!.time - start.time;
      if (period < 2 || period > 180) continue;
      const minCycleFrames = Math.min(8, Math.max(minRequiredFrames, Math.floor(period / Math.max(0.5, medianInterval * 1.1))));
      const firstCycle = samples.slice(startIndex, repeatIndex);
      if (firstCycle.length < minCycleFrames || new Set(firstCycle.map(sample => sample.frame.pHash)).size < minCycleFrames
          || firstCycle.at(-1)!.time - firstCycle[0]!.time < period * 0.65) continue;
      const secondCycleEnd = start.time + period * 2;
      const secondCycle = samples.slice(repeatIndex).filter(sample => sample.time < secondCycleEnd);
      if (secondCycle.length < minCycleFrames) continue;
      const used = new Set<number>();
      let lastMatch = -1;
      let matches = 0;
      for (const first of firstCycle) {
        const targetTime = first.time + period;
        let candidateIndex = -1;
        let bestScore = Number.POSITIVE_INFINITY;
        secondCycle.forEach((candidate, index) => {
          if (index <= lastMatch || used.has(index)) return;
          const timeDistance = Math.abs(candidate.time - targetTime);
          if (timeDistance > toleranceFor(period)) return;
          const pHashDistance = computeHammingDistance(first.frame.pHash!, candidate.frame.pHash!);
          const squareDistance = computeHammingDistance(first.frame.squarePHash!, candidate.frame.squarePHash!);
          if (pHashDistance > 4 || squareDistance > 6) return;
          const score = pHashDistance + squareDistance + timeDistance / toleranceFor(period);
          if (score < bestScore) { bestScore = score; candidateIndex = index; }
        });
        if (candidateIndex >= 0) {
          used.add(candidateIndex);
          lastMatch = candidateIndex;
          matches += 1;
        }
      }
      if (matches < Math.max(minCycleFrames, Math.ceil(firstCycle.length * 0.70))) continue;
      const frames = firstCycle.map(sample => ({ ...sample.frame, atSeconds: sample.time - start.time }));
      // The independently verified repeat can expose phases that WDA missed
      // during its first cycle. Keep those distinct frames as evidence too:
      // the paused frame may be from one of these otherwise unsampled phases.
      // A frame at an already represented phase adds no new coverage.
      for (const sample of secondCycle) {
        const atSeconds = sample.time - start.time - period;
        if (atSeconds < 0 || atSeconds >= period) continue;
        if (frames.some(frame => Math.abs(frame.atSeconds - atSeconds) <= toleranceFor(period))) continue;
        frames.push({ ...sample.frame, atSeconds });
      }
      frames.sort((a, b) => a.atSeconds - b.atSeconds);
      return { durationSeconds: period, frames };
    }
  }
  return null;
}

/** Convert performance.now() timestamps to the seconds expected by cycle detection. */
export function findRepeatedInstagramReelCycleFromMilliseconds(input: Array<{ time: number; frame: TimedFrameFingerprint }>) {
  return findRepeatedInstagramReelCycle(input.map(sample => ({ ...sample, time: sample.time / 1000 })));
}

/** Discard every frame when Instagram moves playback back to an earlier point.
 * In the Reels surface that can mean the player advanced to another post; do
 * not let observations from opposite sides of that boundary form one cycle. */
export function resetInstagramReelSamplesOnProgressRegression<TSample, TVisual>(
  previousPercent: number,
  currentPercent: number,
  progressSamples: TSample[],
  visualSamples?: TVisual[],
): boolean {
  if (!Number.isFinite(previousPercent) || !Number.isFinite(currentPercent) || currentPercent >= previousPercent) return false;
  progressSamples.length = 0;
  if (visualSamples) visualSamples.length = 0;
  return true;
}

/** Read both sides of a frame sequence to bind the samples to the opened post. */
export async function captureOpenedInstagramReelEvidence(
  driver: Driver,
  runnerBundleId: string,
  signal: AbortSignal,
  playbackBudgetMs: number | undefined = undefined,
  clipboardMarker?: PreparedInstagramClipboardMarker,
  frameProvider?: TrustedIpadFrameProvider,
): Promise<OpenedInstagramReelEvidence> {
  const samplingBounds = frameProvider
    ? INSTAGRAM_REEL_SAMPLING_BOUNDS.trustedFrameProvider
    : INSTAGRAM_REEL_SAMPLING_BOUNDS.standard;
  const effectivePlaybackBudgetMs = playbackBudgetMs ?? samplingBounds.playbackBudgetMs;
  if (!Number.isFinite(effectivePlaybackBudgetMs) || effectivePlaybackBudgetMs <= 0
      || effectivePlaybackBudgetMs > INSTAGRAM_REEL_SAMPLING_BOUNDS.trustedFrameProvider.playbackBudgetMs) {
    throw new Error('Invalid Reel playback budget.');
  }
  const firstPlayer = readInstagramReelPlayer(await driver.getPageSource());
  if (!firstPlayer) throw new Error('Could not verify the opened Reel before sampling.');
  const accountHandle = firstPlayer.accountHandle;
  const deadline = performance.now() + effectivePlaybackBudgetMs;
  const player = async () => {
    signal.throwIfAborted();
    const result = readInstagramReelPlayer(await driver.getPageSource());
    if (!result || result.accountHandle !== accountHandle) throw new Error('Reel player or author changed during sampling.');
    return result;
  };
  const sameGeometry = (left: InstagramReelPlayer, right: InstagramReelPlayer) =>
    JSON.stringify(left.viewport) === JSON.stringify(right.viewport) && JSON.stringify(left.video) === JSON.stringify(right.video);
  const samples: { percent: number; time: number; frame: TimedFrameFingerprint }[] = [];
  const visualSamples: Array<{ time: number; frame: TimedFrameFingerprint }> = [];
  let visualCycleChecks = 0;
  const progressTrace: string[] = [];
  let previous = firstPlayer;
  let previousReadTime = performance.now();
  const screenshot = async () => frameProvider
    ? frameProvider.nextFrame(signal)
    : Buffer.from(await driver.takeScreenshot(), 'base64');

  const finish = async (frames: TimedFrameFingerprint[], durationSeconds: number, selectedPlayer: InstagramReelPlayer) => {
    const pauseX = selectedPlayer.video.x + Math.floor(selectedPlayer.video.width / 2);
    const pauseY = selectedPlayer.video.y + Math.floor(selectedPlayer.video.height / 2);
    const pauseAndVerify = async (beforePause: InstagramReelPlayer) => {
      await driver.execute('mobile: tap', { x: pauseX, y: pauseY, duration: 0.15 });
      await new Promise(resolve => setTimeout(resolve, 900));
      const pausedFirst = readInstagramReelPlayer(await driver.getPageSource());
      const pausedFirstScreenshot = await screenshot();
      await new Promise(resolve => setTimeout(resolve, 900));
      const pausedSecond = readInstagramReelPlayer(await driver.getPageSource());
      const pausedSecondScreenshot = await screenshot();
      if (!pausedFirst || !pausedSecond || pausedFirst.accountHandle !== accountHandle
          || pausedSecond.accountHandle !== accountHandle || !sameGeometry(beforePause, pausedFirst)
          || !sameGeometry(pausedFirst, pausedSecond)) {
        throw new Error('Could not confirm the selected Reel paused before reading its canonical link.');
      }
      const firstPausedFrame = fingerprintInstagramReelFrame(pausedFirst, pausedFirstScreenshot, 0);
      const anchor = fingerprintInstagramReelFrame(pausedSecond, pausedSecondScreenshot, 0);
      const stablePixels = computeHammingDistance(firstPausedFrame.pHash!, anchor.pHash!) <= 2
        && computeHammingDistance(firstPausedFrame.squarePHash!, anchor.squarePHash!) <= 2;
      const frameProviderVerifiedCycle = Boolean(frameProvider
        && anchor.informative && anchor.pHash && anchor.squarePHash
        && firstPausedFrame.informative && firstPausedFrame.pHash && firstPausedFrame.squarePHash
        && belongsToCycle(anchor) && belongsToCycle(firstPausedFrame));
      // A stale accessibility progress label cannot prove that pixels stopped.
      if (!anchor.informative || !anchor.pHash || !anchor.squarePHash || (!stablePixels && !frameProviderVerifiedCycle)) {
        throw new Error('Could not confirm the selected Reel paused before reading its canonical link.');
      }
      return { anchor, pausedPlayer: pausedSecond };
    };
    const belongsToCycle = (
      anchor: TimedFrameFingerprint,
      maxFullDistance = (frameProvider ? 18 : 14),
      maxSquareDistance = (frameProvider ? 20 : 14),
    ) => frames.some(frame => frame.informative && frame.pHash && frame.squarePHash
      && computeHammingDistance(frame.pHash, anchor.pHash!) <= maxFullDistance
      && computeHammingDistance(frame.squarePHash, anchor.squarePHash!) <= maxSquareDistance);
    let anchor: TimedFrameFingerprint;
    let pausedPlayer = selectedPlayer;
    if (frames.length > 0 && process.env.LOCAL_IPHONE_EDITION === '1') {
      // On iPhone Instagram Reels (both 7 Plus and 11 Pro Max), tapping the center
      // toggles mute and draws a speaker overlay over the middle crop; select from the verified cycle.
      anchor = frames[Math.floor(frames.length / 2)] ?? frames[0]!;
    } else if (frameProvider && frames.length > 0) {
      try {
        const result = await pauseAndVerify(selectedPlayer);
        if (belongsToCycle(result.anchor)) {
          anchor = result.anchor;
        } else {
          // The paused frame may have an in-player pause/play icon overlay in the center crop (affecting squarePHash).
          // Fall back to a clean frame from the verified cycle.
          anchor = frames[Math.floor(frames.length / 2)] ?? frames[0]!;
        }
        pausedPlayer = result.pausedPlayer;
      } catch {
        // Playback is continuous on physical iPad Reels; select anchor directly from the verified cycle.
        anchor = frames[Math.floor(frames.length / 2)] ?? frames[0]!;
      }
    } else {
      ({ anchor, pausedPlayer } = await pauseAndVerify(selectedPlayer));
      // The playback deadline bounds frame collection. Allow one short,
      // separately bounded verification retry after a boundary pause: the
      // physical WDA may spend most of the sampling budget reading XML.
      if (!belongsToCycle(anchor) && pausedPlayer.playbackPercent <= 15 && performance.now() < deadline + 30_000) {
        // A cycle detector often finishes at 94–97%. On the physical iPad the
        // tap can land just after rollover, at an unsampled 3–6% phase. Resume
        // only this same player and try one pause in the middle of the cycle.
        await driver.execute('mobile: tap', { x: pauseX, y: pauseY, duration: 0.15 });
        let middle: InstagramReelPlayer | null = null;
        const retryDeadline = Math.min(deadline + 60_000, performance.now() + 30_000);
        while (performance.now() < retryDeadline) {
          signal.throwIfAborted();
          const checked = await player();
          if (!sameGeometry(selectedPlayer, checked)) throw new Error('Reel player geometry changed before pause retry.');
          if (checked.playbackPercent >= 25 && checked.playbackPercent <= 60) {
            middle = checked;
            break;
          }
          await screenshot();
        }
        if (!middle) throw new Error('Could not reach the same Reel mid-cycle before pause retry.');
        ({ anchor, pausedPlayer } = await pauseAndVerify(middle));
      }
    }
    const anchorBelongsToCycle = belongsToCycle(anchor);
    if (!anchorBelongsToCycle) {
      const nearest = frames.map(frame => frame.pHash && frame.squarePHash
        ? { full: computeHammingDistance(frame.pHash, anchor.pHash!), square: computeHammingDistance(frame.squarePHash, anchor.squarePHash!) }
        : null).filter((distance): distance is { full: number; square: number } => distance !== null)
        .sort((a, b) => a.full + a.square - b.full - b.square)[0];
      throw new InstagramReelCycleAnchorMismatchError(`The paused Reel frame is not represented in the captured playback cycle `
        + `(frames=${frames.length}, closestFull=${nearest?.full ?? 'none'}, closestSquare=${nearest?.square ?? 'none'}).`);
    }
    const identity = await readOpenedInstagramReelId(driver, runnerBundleId, signal, {
      pHash: anchor.pHash!,
      squarePHash: anchor.squarePHash!,
      cycleFrames: frames.filter(f => f.informative && f.pHash && f.squarePHash)
        .map(f => ({ pHash: f.pHash!, squarePHash: f.squarePHash! })),
    }, clipboardMarker);
    if (identity.accountHandle !== accountHandle) throw new Error('Reel author changed around the captured frame sequence.');
    if (process.env.IPAD_PROFILE_CAPTURE_FRAMES === '1') {
      console.log(JSON.stringify({ action: 'verified-reel-evidence', accountHandle, postId: identity.postId,
        frameCount: frames.length, durationSeconds }));
    }
    return { ...identity, durationSeconds, frames };
  };

  // On physical iPad WDA may spend 5–7 seconds producing one XML source. For
  // a ~25-second Reel that yields only three or four frames per cycle. A
  // bounded screenshot burst samples the actual pixels between exact-author
  // source checks; a full repeated ordered visual cycle is still required.
  const sourceProbeStarted = performance.now();
  const sourceProbe = await player();
  const sourceProbeLatency = performance.now() - sourceProbeStarted;
  if (!sameGeometry(firstPlayer, sourceProbe)) throw new Error('Reel player geometry changed before burst sampling.');
  previous = sourceProbe;
  previousReadTime = performance.now();
  if (frameProvider || sourceProbeLatency >= 1_500) {
    // On USB, longer Reels need more than 30 seconds for two complete
    // cycles. Keep the existing periodic author and geometry checks during
    // the burst, and keep the total playback deadline unchanged.
    const localUsbBurst = frameProvider && process.env.LOCAL_IPHONE_EDITION === '1';
    const burstBudgetMs = localUsbBurst
      ? Math.min(75_000, effectivePlaybackBudgetMs * 0.5)
      : Math.min(30_000, effectivePlaybackBudgetMs * 0.25);
    const burstDeadline = performance.now() + burstBudgetMs;
    for (let index = 0; index < samplingBounds.maxBurstFrames && performance.now() < burstDeadline; index += 1) {
      signal.throwIfAborted();
      if (index > 0 && (performance.now() - previousReadTime >= 20_000 || index % 60 === 0)) {
        const checked = await player();
        if (!sameGeometry(previous, checked)) throw new Error('Reel player geometry changed during burst sampling.');
        if (resetInstagramReelSamplesOnProgressRegression(previous.playbackPercent, checked.playbackPercent, samples)) {
          progressTrace.push('burst-loop');
        }
        previous = checked;
        previousReadTime = performance.now();
      }
      const started = performance.now();
      const frameBytes = await screenshot();
      const time = (started + performance.now()) / 2;
      const frame = fingerprintInstagramReelFrame(previous, frameBytes, 0);
      if (frame.informative && (!visualSamples.length
          || visualSamples.at(-1)!.frame.pHash !== frame.pHash
          || time - visualSamples.at(-1)!.time >= 800)) {
        visualSamples.push({ time, frame });
      }
      if (visualSamples.length >= 10 && visualSamples.length % 2 === 0) {
        visualCycleChecks += 1;
        const cycle = findRepeatedInstagramReelCycleFromMilliseconds(visualSamples);
        if (cycle) {
          const checked = await player();
          if (!sameGeometry(previous, checked)) throw new Error('Reel player geometry changed after burst sampling.');
          return finish(cycle.frames, cycle.durationSeconds, checked);
        }
      }
    }
    const checked = await player();
    if (!sameGeometry(previous, checked)) throw new Error('Reel player geometry changed after burst sampling.');
    previous = checked;
    previousReadTime = performance.now();
  }

  while (performance.now() < deadline) {
    signal.throwIfAborted();
    const started = performance.now();
    const frameBytes = await screenshot();
    const screenshotEnded = performance.now();
    const time = (started + screenshotEnded) / 2;
    const rawFrame = fingerprintInstagramReelFrame(previous, frameBytes, 0);
    if (rawFrame.informative && (!visualSamples.length
        || visualSamples.at(-1)!.frame.pHash !== rawFrame.pHash
        || time - visualSamples.at(-1)!.time >= 1200)) {
      visualSamples.push({ time, frame: rawFrame });
    }
    const next = await player();
    const nextReadTime = performance.now();
    if (!sameGeometry(previous, next)) throw new Error('Reel player geometry changed during sampling.');
    const advance = next.playbackPercent - previous.playbackPercent;
    const progressReadSpan = nextReadTime - previousReadTime;
    const percentAtScreenshot = progressReadSpan > 0
      ? previous.playbackPercent + advance * Math.max(0, Math.min(1, (time - previousReadTime) / progressReadSpan))
      : (previous.playbackPercent + next.playbackPercent) / 2;
    progressTrace.push(`${previous.playbackPercent}->${next.playbackPercent}`);
    if (progressTrace.length > 32) progressTrace.shift();
    if (resetInstagramReelSamplesOnProgressRegression(previous.playbackPercent, next.playbackPercent, samples)) {
      progressTrace.push('loop');
    }
    if (advance > 0 && advance <= MAX_REEL_SAMPLE_ADVANCE_PERCENT) {
      const percent = percentAtScreenshot;
      const last = samples.at(-1);
      const startsObservedCycle = !last && previous.playbackPercent <= 15 && percent <= MAX_FIRST_REEL_SAMPLE_PERCENT;
      if (startsObservedCycle || (last && percent - last.percent >= 4)) {
        if (last && percent - last.percent > MAX_REEL_SAMPLE_GAP_PERCENT) samples.length = 0;
        if (samples.length || startsObservedCycle) {
          const frame = fingerprintInstagramReelFrame(previous, frameBytes, 0);
          if (frame.informative && !samples.some(sample => sample.frame.pHash === frame.pHash)) {
            samples.push({ percent, time, frame });
            progressTrace.push(`frame@${percent.toFixed(1)}`);
          }
        }
      }
    }
    const lastSample = samples.at(-1);
    let latest = next;
    let latestReadTime = nextReadTime;
    // The screenshot taken before `player()` can show the previous frame even
    // when the following accessibility snapshot is near the end. Start the
    // terminal probe at 80%: a WDA source read can skip directly from 84% to
    // the next loop. The probe is accepted only if its own bounded progress
    // check confirms an actual frame at 85% or later.
    if (advance > 0 && advance <= MAX_REEL_SAMPLE_ADVANCE_PERCENT
        && next.playbackPercent >= 80 && lastSample && lastSample.percent < 85
        && next.playbackPercent - lastSample.percent >= 4) {
      await new Promise(resolve => setTimeout(resolve, 200));
      const terminalStarted = performance.now();
      const terminalScreenshot = await screenshot();
      const terminalScreenshotEnded = performance.now();
      const terminalTime = (terminalStarted + terminalScreenshotEnded) / 2;
      const terminalPlayer = await player();
      const terminalReadTime = performance.now();
      if (!sameGeometry(next, terminalPlayer)) throw new Error('Reel player geometry changed during terminal sampling.');
      const terminalAdvance = terminalPlayer.playbackPercent - next.playbackPercent;
      const terminalFrame = fingerprintInstagramReelFrame(next, terminalScreenshot, 0);
      if (resetInstagramReelSamplesOnProgressRegression(next.playbackPercent, terminalPlayer.playbackPercent, samples)) {
        progressTrace.push('terminal-loop');
      } else if (terminalAdvance <= MAX_REEL_SAMPLE_ADVANCE_PERCENT) {
        const terminalReadSpan = terminalReadTime - nextReadTime;
        const terminalPercent = terminalReadSpan > 0
          ? next.playbackPercent + terminalAdvance * Math.max(0, Math.min(1, (terminalTime - nextReadTime) / terminalReadSpan))
          : (next.playbackPercent + terminalPlayer.playbackPercent) / 2;
        if (terminalPercent >= 85 && terminalFrame.informative
            && !samples.some(sample => sample.frame.pHash === terminalFrame.pHash)) {
          samples.push({ percent: terminalPercent, time: terminalTime, frame: terminalFrame });
          progressTrace.push(`frame@end${terminalPercent.toFixed(1)}`);
        }
      }
      latest = terminalPlayer;
      latestReadTime = terminalReadTime;
    }
    previous = latest;
    previousReadTime = latestReadTime;
    const first = samples[0];
    const last = samples.at(-1);
    if (first && last && last.percent >= 85 && samples.length >= 5) {
      const durationMs = (last.time - first.time) * 100 / (last.percent - first.percent);
      if (Number.isFinite(durationMs) && durationMs >= 1000 && durationMs <= 180_000
          && samples.every(sample => Math.abs(sample.percent - (first.percent + (sample.time - first.time) * 100 / durationMs)) <= 7)) {
        return finish(samples.map(({ frame, percent }) => ({ ...frame, atSeconds: percent * durationMs / 100_000 })), durationMs / 1000, previous);
      }
      samples.length = 0;
    }
    if (visualSamples.length >= 10 && visualSamples.length % 2 === 0) {
      visualCycleChecks += 1;
      const cycle = findRepeatedInstagramReelCycleFromMilliseconds(visualSamples);
      if (cycle) return finish(cycle.frames, cycle.durationSeconds, latest);
    }
  }
  const firstSample = samples[0];
  const lastSample = samples.at(-1);
  const visualTrace = process.env.IPAD_PROFILE_CAPTURE_FRAMES === '1'
    ? visualSamples.map(sample => `${((sample.time - visualSamples[0]!.time) / 1000).toFixed(2)}:${sample.frame.pHash}:${sample.frame.squarePHash}`).join(';')
    : undefined;
  throw new Error(`Could not observe a continuous Reel playback span with enough distinct frames `
    + `(samples=${samples.length}, span=${firstSample && lastSample ? `${firstSample.percent.toFixed(1)}-${lastSample.percent.toFixed(1)}%` : 'none'}, `
    + `visualSamples=${visualSamples.length}, cycleChecks=${visualCycleChecks}, progress=${progressTrace.join(',')}`
    + `${visualTrace ? `, visualTrace=${visualTrace}` : ''}).`);
}
