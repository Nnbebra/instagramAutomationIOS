import type { remote } from 'webdriverio';
import type { EnduranceRuntimeConfig, ExecutionStage, LogEntry, MediaPreflightStatus, RunConfig, SessionState, TrackedAction } from '../../shared/types.js';
import { randomInteger } from '../random.js';
import { overnightFlightRecorder } from '../overnight-flight-recorder.js';
import { isRecoverableAutomationError } from '../network-recovery.js';
import { activateAppBundle, ensureTargetApp } from '../target-app-activator.js';
import type { IndexedXmlNode } from '../dom/fast-xml-index.js';
export type { IndexedXmlNode };

export type Driver = Awaited<ReturnType<typeof remote>>;

export interface ScenarioContext {
  driver: Driver;
  config: RunConfig;
  runId: string;
  screenshotsDirectory: string;
  signal: AbortSignal;
  random: () => number;
  log: (level: LogEntry['level'], message: string) => void;
  profileId?: string;
  targetProfileId?: string;
  sessionDeadlineMs?: number;
  dailyQaVisitTurn?: number;
  videoVault?: import('../video-vault.js').VideoVault;
  /** Performs a complete account-bound Instagram inventory and returns its persisted generation. */
  refreshInstagramProfileInventory?: (profileId: string) => Promise<{ profileId: string; inventoryRunId: string }>;
  /** Waits until all selected publication-capable devices finish their startup inventory. */
  preWarmupBarrier?: () => Promise<void>;
  photosInventory?: import('../device-media-inventory.js').PhotoLibraryInventoryManifest;
  photosInventoryError?: string;
  pickerInventory?: import('../instagram-picker-inventory.js').InstagramPickerCoverage;
  pickerInventoryEvidence?: { inventoryRunId: string; generationSha256: string };
  mediaHistory?: {
    isLastPublished(profileId: string, filePath: string): boolean;
    matchesLastPublished?(profileId: string, filePath: string, hash?: string): boolean;
    pickNextEligibleVideo(profileId: string, availablePaths: string[], candidateHashes?: Record<string, string>): string | null;
    hasBeenPublished(profileId: string, filePath: string, hash?: string): boolean;
    getUnpublishedCandidates?(profileId: string, availablePaths: string[], candidateHashes?: Record<string, string>): string[];
    publishedPaths(profileId: string): string[];
    reserveVideo?(filePath: string, profileId: string, ttlMs?: number): boolean;
    releaseReservation?(filePath: string): void;
    isReservedByOther?(filePath: string, currentProfileId: string): boolean;
    markPublished(
      profileId: string,
      filePath: string,
      meta?: { hash?: string; fileSizeBytes?: number; verifiedOnProfile?: boolean }
    ): Promise<void>;
    markPublishedProjection?(profileId: string, filePath: string, meta: { hash?: string; fileSizeBytes?: number; verifiedOnProfile?: boolean }, eventId: string, publishedAt: string): Promise<void>;
  };
  sessionStateStore?: {
    list?(): SessionState[];
    getActive(): SessionState | null;
    get(profileId: string): SessionState | null;
    setActiveProfileId(profileId: string): void;
    setAssignedVpnServer(profileId: string, server: string): Promise<SessionState>;
    getPrioritizedProfileIds(profileIds: string[], date?: string, operationMode?: import('../../shared/types.js').OperationMode): string[];
    ensure(
      profileId: string,
      date: string,
      schedule: { warmupTargetSeconds: number; plannedPublishMinute: number | null },
    ): Promise<SessionState>;
    update(profileId: string, patch: Partial<SessionState>): Promise<SessionState>;
    recordAction(profileId: string, action: TrackedAction, targetId?: string | null, options?: { eventId?: string; timestamp?: string }): Promise<SessionState>;
    recordContentTier?(profileId: string, tier: string): Promise<SessionState>;
    setQuarantine?(profileId: string, quarantined: boolean, reason?: string, durationHours?: number): Promise<SessionState>;
    recordSafeLanding?(profileId: string): Promise<SessionState>;
    recordVisit?(profileId: string, visit: import('../../shared/types.js').VisitRecord, nextEligibleAt?: string | null, localWarmupBreak?: SessionState['localWarmupBreak']): Promise<SessionState>;
    recordAccountSessionMemory?(profileId: string, input: import('../account-memory.js').AccountSessionCommitInput): Promise<SessionState>;
    compactMemory?(currentDate?: string): Promise<{ compactedProfiles: number; prunedActionEntries: number; prunedEventIds: number }>;
  };
  setStage?: (stage: ExecutionStage) => void;
  setCurrentAction?: (action: string, totalSeconds?: number | null) => void;
  setPlannedAction?: (action: string | null) => void;
  setActionPipeline?: (current: string, planned: string | null, queue?: string[]) => void;
  onMediaPreflightProgress?: (progress: MediaPreflightStatus) => void;
  onSessionState?: (state: SessionState) => void;
  checkpointStore?: any;
  enduranceConfig?: EnduranceRuntimeConfig;
  networkCheckpoint?: () => Promise<void>;
  adaptiveWarmupPlan?: import('../adaptive-warmup.js').AdaptiveWarmupPlan;
  consecutiveP1Streak?: number;
  onWarmupDwell?: (durationMs: number) => Promise<void>;
  onWarmupCycleProgress?: (cycleIndex: number, totalCycles: number, active?: boolean) => Promise<boolean | void>;
  validationEventState?: {
    searchDone: boolean;
    commentsDone: boolean;
    likesCount: number;
    repostsCount: number;
    commentsCount: number;
    sharesCount?: number;
    followsCount?: number;
    likesDone?: boolean;
    repostsDone?: boolean;
    adSkipped?: boolean;
  };
  videosSinceLastPriority1?: number;
  /**
   * Shadow-ban guard for the niche search probe. Set by the feed scenario
   * after the first failed search attempt: further attempts are suppressed
   * for the rest of the session on this account.
   */
  nicheSearchBlocked?: boolean;
  storiesWatchedThisSession?: boolean;
  profilesInspectedCount?: number;
  /**
   * Consecutive UI-watchdog timeouts counter (2026-09-07 final run: after a
   * transport death the publish flow kept timing out silently for 30+ min —
   * every timeout was swallowed by best-effort catch blocks). Two consecutive
   * timeouts mean the Appium session is dead; the flow must abort fast so
   * the engine can re-create the driver instead of burning caps.
   */
  uiWatchdogTimeouts?: number;
  /**
   * Video count on the publisher's profile Reels grid captured BEFORE the
   * publish flow starts. The post-publish verification compares against it:
   * a grown count confirms the reel actually landed.
   */
  profileGridVideoCountBeforePublish?: number | null;
  profileHeaderPostsBeforePublish?: number | null;
  profileHeaderPostsCurrent?: number | null;
  profileFirstVideoSignatureBeforePublish?: string | null;
  profileFirstVideoSignatureCurrent?: string | null;
}

export async function recordScenarioAction(
  context: ScenarioContext,
  action: TrackedAction,
  targetId: string | null = null,
): Promise<void> {
  if (!context.sessionStateStore) return;
  const profileId = context.profileId
    ?? context.sessionStateStore.getActive()?.profileId
    ?? context.config.activeProfileId;
  if (!profileId || !context.sessionStateStore.get(profileId)) return;
  const state = await context.sessionStateStore.recordAction(profileId, action, targetId);
  if (action === 'SAVE') {
    overnightFlightRecorder.recordFeedInteraction({ runId: context.runId, profileId, action, targetId });
  }
  context.onSessionState?.(state);
}

export async function waitForWarmupDwell(
  context: ScenarioContext,
  durationMs: number,
  deadlineMs = Infinity,
  reel = false,
  confirmedAtMs = Date.now(),
): Promise<boolean> {
  throwIfAborted(context.signal);
  const startedAt = Date.now();
  // Only work on the already verified frame can overlap viewing. Never credit a
  // pending WDA read, a navigation or an unbounded stall.
  const processingMs = Math.max(0, startedAt - confirmedAtMs);
  if (processingMs > 5_000 || startedAt >= deadlineMs) return false;
  const plannedMs = Math.min(durationMs, deadlineMs - confirmedAtMs);
  if (plannedMs <= 0) return false;
  const remainingMs = Math.max(0, plannedMs - processingMs);
  if (remainingMs) await delay(remainingMs, context.signal);
  throwIfAborted(context.signal);
  const elapsedMs = Date.now() - confirmedAtMs;
  // A resumed timer cannot prove the screen was being viewed during a long suspension.
  if (elapsedMs > plannedMs + 5_000 || elapsedMs < 0) return false;
  await context.onWarmupDwell?.(Math.min(elapsedMs, plannedMs));
  if (reel) {
    const profileId = context.profileId ?? context.config.activeProfileId;
    if (profileId) overnightFlightRecorder.recordFeedInteraction({ runId: context.runId, profileId, action: 'REEL_VIEW' });
  }
  return true;
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Run stopped by user');
}

const windowSizeCache = new WeakMap<object, { width: number; height: number }>();

/** Returns cached plausible device dimensions or null; never invents iPhone geometry. */
export async function getValidatedWindowSize(
  driver: { getWindowSize: () => Promise<{ width: number; height: number }> },
): Promise<{ width: number; height: number } | null> {
  if (driver && typeof driver === 'object') {
    const cached = windowSizeCache.get(driver as object);
    if (cached) return cached;
  }
  try {
    const size = await driver.getWindowSize();
    if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
    if (size.width < 300 || size.height < 300 || size.width > 3000 || size.height > 3000) return null;
    const valid = { width: size.width, height: size.height };
    if (driver && typeof driver === 'object') {
      windowSizeCache.set(driver as object, valid);
    }
    return valid;
  } catch {
    return null;
  }
}

export function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  const effectiveMs = process.env.VITEST === 'true' ? Math.min(milliseconds, 10) : milliseconds;
  return new Promise((resolve, reject) => {
    if (!signal) {
      setTimeout(resolve, effectiveMs);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('Run stopped by user'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, effectiveMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function randomDelay(context: ScenarioContext, multiplier = 1): Promise<void> {
  const milliseconds = randomInteger(
    context.config.delayMinMs,
    context.config.delayMaxMs,
    context.random,
  );
  await delay(Math.round(milliseconds * multiplier), context.signal);
}

export async function activateTargetApp(context: ScenarioContext): Promise<void> {
  throwIfAborted(context.signal);
  await ensureTargetApp(context.driver, context.config.bundleId);
}

interface PageSourceCacheEntry {
  xml: string;
  timestampMs: number;
}
const pageSourceCache = new WeakMap<object, PageSourceCacheEntry>();

/**
 * Attaches transparent performance optimizations to the driver instance:
 * 1. Caches getWindowSize() so hundreds of redundant RPC calls are eliminated.
 */
export function attachDriverOptimizations(driver: Driver): void {
  if (!driver || typeof driver !== 'object') return;
  const d = driver as any;
  if (d.__optimizationsAttached) return;
  d.__optimizationsAttached = true;

  const originalGetWindowSize = d.getWindowSize?.bind(driver);
  if (originalGetWindowSize) {
    try {
      Object.defineProperty(driver, 'getWindowSize', {
        value: async () => {
          const cached = windowSizeCache.get(driver as object);
          if (cached) return cached;
          const size = await originalGetWindowSize();
          if (size && size.width > 0 && size.height > 0) {
            windowSizeCache.set(driver as object, size);
          }
          return size;
        },
        writable: true,
        configurable: true,
      });
    } catch {
      // Driver properties may be non-configurable on some WebdriverIO versions
    }
  }
}

/**
 * Returns cached screen dimensions or fetches once and stores in cache.
 */
export async function getCachedWindowSize(driver: Driver): Promise<{ width: number; height: number }> {
  if (!driver || typeof driver !== 'object') {
    return { width: 414, height: 736 };
  }
  const cached = windowSizeCache.get(driver as object);
  if (cached) return cached;
  try {
    if (typeof driver.getWindowSize === 'function') {
      const size = await driver.getWindowSize();
      if (size && size.width > 0 && size.height > 0) {
        windowSizeCache.set(driver as object, size);
        return size;
      }
    }
  } catch {
    // fallback
  }
  return { width: 414, height: 736 };
}

/**
 * Returns short-lived cached pageSource XML (default TTL 450ms) to avoid duplicate
 * round-trips when checking overlays, screen classification, and button states in rapid succession.
 */
export async function getCachedPageSource(driver: Driver, maxAgeMs = 450): Promise<string> {
  if (!driver || typeof driver !== 'object') return '';
  const entry = pageSourceCache.get(driver as object);
  const now = Date.now();
  if (entry && now >= entry.timestampMs && now - entry.timestampMs <= maxAgeMs) {
    return entry.xml;
  }
  if (typeof driver.getPageSource !== 'function') return '';
  const xml = await driver.getPageSource().catch(error => {
    if (isRecoverableAutomationError(error)) throw error;
    return '';
  });
  if (xml) {
    pageSourceCache.set(driver as object, { xml, timestampMs: Date.now() });
  }
  return xml;
}

/**
 * Manually populates the pageSource XML cache (e.g. from transition.afterSource).
 */
export function setCachedPageSource(driver: Driver, xml: string): void {
  if (!driver || typeof driver !== 'object' || !xml) return;
  pageSourceCache.set(driver as object, { xml, timestampMs: Date.now() });
}

/**
 * Invalidates the pageSource cache immediately after screen mutations (tap, drag, type).
 */
export function invalidatePageSourceCache(driver: Driver): void {
  if (!driver || typeof driver !== 'object') return;
  pageSourceCache.delete(driver as object);
}

export async function clickDisplayed(
  driver: Driver,
  selector: string,
  timeout = 8_000,
): Promise<void> {
  invalidatePageSourceCache(driver);
  const element = await driver.$(selector);
  const isTabBarSelector = selector.includes('-tab');
  try {
    const isAlreadyVisible = await element.isDisplayed().catch(() => false);
    if (!isAlreadyVisible && !isTabBarSelector) {
      await element.waitForDisplayed({ timeout: Math.min(timeout, 3_000) });
    }
  } catch {
    // Element never became visible; fall through to the direct click attempt.
  }

  // W3C pointer tap on the element center is the ONLY reliable press on this
  // WDA/iOS 15.8 combo: element.click() and /wda/tap silently no-op on sheet
  // rows, gallery cells and editor toolbars. Verified on-device.
  try {
    const [location, size] = await Promise.all([
      typeof (element as any)?.getLocation === 'function' ? (element as any).getLocation().catch(() => null) : null,
      typeof (element as any)?.getSize === 'function' ? (element as any).getSize().catch(() => null) : null,
    ]);
    if (location && size && size.width > 0 && size.height > 0) {
      const x = Math.round(location.x + size.width / 2);
      const y = Math.round(location.y + size.height / 2);
      await tapPoint(driver, x, y);
      return;
    }
  } catch { /* fall back to element click */ }

  try {
    await element.click();
  } catch {
    try {
      const [loc, size] = await Promise.all([
        typeof (element as any)?.getLocation === 'function' ? (element as any).getLocation().catch(() => null) : null,
        typeof (element as any)?.getSize === 'function' ? (element as any).getSize().catch(() => null) : null,
      ]);
      if (loc && size && size.width > 0 && size.height > 0) {
        await tapPoint(driver, Math.round(loc.x + size.width / 2), Math.round(loc.y + size.height / 2));
        return;
      }
    } catch { /* nothing worked */ }
    await element.click();
  }
}

/**
 * Taps directly on an indexed node's center coordinates in 1 single W3C RPC.
 */
export async function tapIndexedNode(
  driver: Driver,
  node: { centerX: number; centerY: number },
  holdMs = 80,
): Promise<void> {
  invalidatePageSourceCache(driver);
  await tapPoint(driver, node.centerX, node.centerY, holdMs);
}

/**
 * Physical touch tap at absolute screen points via W3C performActions.
 * Coordinates are in points (414x736 on iPhone 7 Plus), matching
 * driver.getWindowSize().
 */
export async function tapPoint(
  driver: Driver,
  x: number,
  y: number,
  holdMs = 80,
): Promise<void> {
  invalidatePageSourceCache(driver);
  if (typeof driver?.performActions !== 'function') {
    return;
  }
  await driver.performActions([{
    type: 'pointer',
    id: 'tap-point',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: holdMs },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  if (typeof driver?.releaseActions === 'function') {
    await driver.releaseActions();
  }
}

/**
 * Long-press drag (sticker relocation). A plain swipe does not move text
 * stickers in the Reels editor; the touch must be held before moving.
 */
export async function dragPoint(
  driver: Driver,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): Promise<void> {
  invalidatePageSourceCache(driver);
  await driver.performActions([{
    type: 'pointer',
    id: 'drag-point',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 500 },
      { type: 'pointerMove', duration: 200, x: Math.round(fromX + (toX - fromX) * 0.3), y: Math.round(fromY + (toY - fromY) * 0.3) },
      { type: 'pointerMove', duration: 200, x: Math.round(fromX + (toX - fromX) * 0.6), y: Math.round(fromY + (toY - fromY) * 0.6) },
      { type: 'pointerMove', duration: 250, x: toX, y: toY },
      { type: 'pause', duration: 300 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

export async function firstDisplayedSelector(
  driver: Driver,
  selectors: string[],
): Promise<string | null> {
  const existingButHiddenSelectors: string[] = [];
  // First pass: strictly displayed elements
  for (const selector of selectors) {
    try {
      const element = await driver.$(selector);
      if (!element) continue;
      // Real WebdriverIO returns an element with `error` and no `elementId` when
      // nothing matched: skip it without spending extra RPCs.
      const elementId = (element as any)?.elementId;
      if (!elementId && (element as any)?.error) continue;
      if (await element.isDisplayed().catch(() => false)) return selector;
      if (elementId || (await element.isExisting().catch(() => false))) {
        existingButHiddenSelectors.push(selector);
      }
    } catch {
      // transient XCUITest hierarchy rebuild
    }
  }
  // Second pass: only check elements that actually existed in DOM in pass 1
  for (const selector of existingButHiddenSelectors) {
    try {
      const element = await driver.$(selector);
      if (await element.isExisting().catch(() => false)) {
        if (await element.isEnabled().catch(() => false)) return selector;
      }
    } catch {
      // transient XCUITest hierarchy rebuild
    }
  }
  return null;
}

/**
 * Strict variant: ONLY visibly displayed elements match. Use this for screen
 * detection ("are we on X screen?") — the lenient second pass of
 * firstDisplayedSelector returns existing-but-invisible elements and causes
 * false positives.
 */
export async function firstVisibleSelector(
  driver: Driver,
  selectors: string[],
): Promise<string | null> {
  for (const selector of selectors) {
    try {
      const element = await driver.$(selector);
      if (await element.isDisplayed().catch(() => false)) return selector;
    } catch {
      // transient XCUITest hierarchy rebuild
    }
  }
  return null;
}

