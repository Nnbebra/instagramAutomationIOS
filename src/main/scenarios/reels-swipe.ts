import { delay, invalidatePageSourceCache, getValidatedWindowSize, throwIfAborted, setCachedPageSource, type ScenarioContext } from './context.js';
import {
  createReelsDragVector,
  fingerprintReelsSource,
  type ReelsDragVector,
} from '../reels-gesture.js';
import { detectReelsAd, type ReelsAdDetection } from '../reels-ad-detector.js';
import { saveLiveActionScreenshot, saveVisualQaScreenshot, traceLiveAction } from '../visual-qa.js';
import { evaluateScreenFromXml } from '../screen-assert.js';
import { dismissReelsOverlay } from './reels-state-machine.js';
import { isRecoverableAutomationError } from '../network-recovery.js';
import { UiWatchdogTimeoutError, withUiWatchdog } from '../ui-watchdog.js';
import {
  checkFeedFreeze,
  createInitialFreezeState,
  executeUnstickSequence,
} from './reels-freeze-guard.js';

export interface VerifiedSwipeResult {
  attempts: number;
  playerAvailable: boolean;
  firstFrameWaitMs?: number;
  beforeFingerprint: string;
  afterFingerprint: string;
  afterSource: string;
  ad: ReelsAdDetection;
  vector: ReelsDragVector;
}

const globalFeedFreezeState = createInitialFreezeState();

export async function performVerifiedReelsSwipe(
  context: ScenarioContext,
  cycleId: string,
  maxAttempts = 2,
  baselineSource?: string,
): Promise<VerifiedSwipeResult> {
  const size = await getValidatedWindowSize(context.driver) ?? await context.driver.getWindowSize();
  const { width, height } = size;
  // WATCHDOG (2026-09-07 audit): reuse baseline source if provided to eliminate redundant RPC
  const beforeSource = (baselineSource && baselineSource.length > 50)
    ? baselineSource
    : await withUiWatchdog(context, 'swipe baseline source', async () =>
        context.driver.getPageSource());
  const beforeFingerprint = fingerprintReelsSource(beforeSource, height);
  const isPlayer = (xml: string) => evaluateScreenFromXml(xml, 'reels-player')?.passed === true;
  const blocked = (source: string, attempts: number, vector: ReelsDragVector): VerifiedSwipeResult => {
    context.log('warn', 'Reels swipe stopped: fullscreen player could not be verified');
    return { attempts, playerAvailable: false, beforeFingerprint, afterFingerprint: beforeFingerprint,
      afterSource: source, ad: detectReelsAd(source), vector };
  };
  if (!isPlayer(beforeSource)) {
    return blocked(beforeSource, 0, createReelsDragVector(width, height, context.random));
  }

  // Per-swipe full-res PNG over USB adds ~1.5-2.5s to EVERY Reel on iPhone 7 Plus;
  // only capture when explicitly opted in (anomalies, account switches, and publish still capture PNGs).
  if (process.env.LIVE_TEST_SCREENSHOTS_DIR || process.env.ENABLE_PER_SWIPE_SCREENSHOT === 'true') {
    await saveLiveActionScreenshot(context, `reels_${cycleId}_before.png`);
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfAborted(context.signal);

    const amplitudeScale = attempt === 1 ? 1 : 1.1;
    const vector = createReelsDragVector(
      width,
      height,
      context.random,
      amplitudeScale,
    );

    // Constrain vector strictly within Safe Touch Zone corridors
    vector.fromX = Math.min(Math.max(vector.fromX, Math.round(width * 0.45)), Math.round(width * 0.62));
    vector.toX = Math.min(Math.max(vector.toX, Math.round(width * 0.45)), Math.round(width * 0.62));
    vector.fromY = Math.min(vector.fromY, Math.round(height * 0.74)); // Strictly above bottom tabbar
    vector.toY = Math.max(vector.toY, Math.round(height * 0.18));   // Strictly below header bar

    invalidatePageSourceCache(context.driver);
    const started = Date.now();
    await executePhysicalReelsSwipe(context, vector);
    const gestureDone = Date.now();

    const transition = await waitForTransition(context, beforeFingerprint, height);

    context.log('info', `[SwipeTiming] gesture=${gestureDone - started}ms verify=${Date.now() - gestureDone}ms attempt=${attempt}`);
    if (!isPlayer(transition.source)) return blocked(transition.source, attempt, vector);
    if (transition.fingerprint !== beforeFingerprint) {
      // Transition succeeded! Reset freeze detector
      checkFeedFreeze(globalFeedFreezeState, transition.fingerprint);
      setCachedPageSource(context.driver, transition.source);
      const ad = detectReelsAd(transition.source);
      context.log(
        'info',
        `Reels transition confirmed on attempt ${attempt}; amplitude ${Math.round(vector.amplitudeRatio * 100)}%`,
      );
      return {
        attempts: attempt,
        playerAvailable: true,
        firstFrameWaitMs: transition.reads === 1 ? Date.now() - gestureDone : 0,
        beforeFingerprint,
        afterFingerprint: transition.fingerprint,
        afterSource: transition.source,
        ad,
        vector,
      };
    }

    context.log(
      'warn',
      attempt === 1
        ? 'Reels transition was not detected; retrying with 10% greater amplitude'
        : 'Reels transition was not detected after retry; applying unstick protocol & force flick swipe',
    );
  }

  // Graceful fallback: Feed freeze protocol
  checkFeedFreeze(globalFeedFreezeState, beforeFingerprint);
  await executeUnstickSequence(context, globalFeedFreezeState).catch(() => {});
  await dismissReelsOverlay(context).catch(() => {});
  const afterUnstick = await withUiWatchdog(context, 'verify Reels after recovery', () => context.driver.getPageSource());
  const fallbackVector = {
    fromX: Math.round(width * 0.5), fromY: Math.round(height * 0.72),
    toX: Math.round(width * 0.5), toY: Math.round(height * 0.20),
    amplitudeRatio: 0.52, duration: 0.2,
  };
  if (!isPlayer(afterUnstick)) return blocked(afterUnstick, maxAttempts, fallbackVector);

  await context.driver.performActions([{
    type: 'pointer',
    id: 'reels-force-flick',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.72) },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 60 },
      { type: 'pointerMove', duration: 200, x: Math.round(width * 0.5), y: Math.round(height * 0.20) },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await context.driver.releaseActions();
  await delay(1_000, context.signal);

  const fallbackSource = await withUiWatchdog(context, 'swipe fallback source', async () =>
    context.driver.getPageSource().catch(() => ''));
  if (!isPlayer(fallbackSource)) return blocked(fallbackSource, maxAttempts, fallbackVector);
  return {
    attempts: maxAttempts,
    playerAvailable: true,
    beforeFingerprint,
    afterFingerprint: fingerprintReelsSource(fallbackSource, height),
    afterSource: fallbackSource,
    ad: detectReelsAd(fallbackSource),
    vector: fallbackVector,
  };
}

async function executePhysicalReelsSwipe(
  context: ScenarioContext,
  vector: ReelsDragVector,
): Promise<void> {
  const durationMs = Math.round(vector.duration * 1_000);
  await traceLiveAction(
    context,
    `performActions swipe from=(${vector.fromX},${vector.fromY}) to=(${vector.toX},${vector.toY}) duration=${durationMs}ms`,
  );
  try {
    await withUiWatchdog(context, 'Reels W3C swipe', async () => {
      await context.driver.performActions([{
      type: 'pointer',
      id: 'reels-finger',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: vector.fromX, y: vector.fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: durationMs, x: vector.toX, y: vector.toY },
        { type: 'pointerUp', button: 0 },
      ],
      }]);
      await context.driver.releaseActions();
    });
    await traceLiveAction(context, 'performActions swipe completed');
  } catch (error) {
    if (error instanceof UiWatchdogTimeoutError || isRecoverableAutomationError(error)) throw error;
    throwIfAborted(context.signal);
    await traceLiveAction(context, `performActions failed; retrying safe swipe gesture (${String(error)})`);
    await withUiWatchdog(context, 'Reels fallback swipe', async () => {
      await context.driver.performActions([{
        type: 'pointer',
        id: 'reels-finger-fallback',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: vector.fromX, y: vector.fromY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerMove', duration: durationMs, x: vector.toX, y: vector.toY },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await context.driver.releaseActions();
    });
    await traceLiveAction(context, 'fallback swipe completed');
  }
}

async function waitForTransition(
  context: ScenarioContext,
  beforeFingerprint: string,
  viewportHeight = 896,
): Promise<{ fingerprint: string; source: string; reads: number }> {
  let reads = 0;
  let latestSource = '';
  let latestFingerprint = beforeFingerprint;
  try {
    await context.driver.waitUntil(
      async () => {
        // WATCHDOG per iteration: waitUntil only checks its timeout BETWEEN
        // iterations — a hung body (dead relay) would otherwise never abort.
        throwIfAborted(context.signal);
        reads++;
        const source = await withUiWatchdog(context, 'swipe transition poll', async () =>
          context.driver.getPageSource());
        latestSource = source;
        latestFingerprint = fingerprintReelsSource(latestSource, viewportHeight);
        const screen = evaluateScreenFromXml(source, 'reels-player');
        // Positive evidence of an obstruction is final. No retries over a sheet or reply keyboard.
        if (screen?.detail === 'blocking modal sheet visible' || screen?.detail === 'story viewer or keyboard visible') return true;
        return latestFingerprint !== beforeFingerprint && screen?.passed === true;
      },
      {
        timeout: 3_000,
        interval: 200,
        timeoutMsg: 'Reels content fingerprint did not change',
      },
    );
  } catch (error) {
    if (error instanceof UiWatchdogTimeoutError || isRecoverableAutomationError(error)) throw error;
    throwIfAborted(context.signal);
    reads++;
    latestSource = await withUiWatchdog(context, 'swipe transition final source', async () =>
      context.driver.getPageSource());
    latestFingerprint = fingerprintReelsSource(latestSource, viewportHeight);
  }
  if (!latestSource) {
    reads++;
    latestSource = await withUiWatchdog(context, 'swipe transition extra source', async () =>
      context.driver.getPageSource());
  }
  return { fingerprint: latestFingerprint, source: latestSource, reads };
}
