import type { ScenarioContext } from './scenarios/context.js';
import { throwIfAborted } from './scenarios/context.js';
import { detectActiveInstagramProfile } from './scenarios/account-switcher.js';
import { activeAppInfo } from './target-app-activator.js';
import { collectAndSaveInstagramProfileInventory, requireCompleteInstagramProfileInventory } from './instagram-profile-inventory.js';
import {
  createInstagramWdaInventoryAdapter,
  isScrolledOwnProfileSurface,
  isVerifiedInstagramProfileSurface,
  tapInstagramPostBack,
} from './instagram-wda-inventory.js';
import { readInstagramGridPost, readInstagramOpenedPostContext } from './instagram-post-context.js';
import { readInstagramReelPlayer } from './instagram-reel-player.js';
import { resolvePreflightDeviceId } from './preflight-device-id.js';
import { withProjectIpadFrameProvider } from './ipad-fast-frame-scope.js';

/** Refresh the exact account before a standalone publication attempt. */
export async function prepareDirectInstagramHistory(context: ScenarioContext, profileId: string): Promise<void> {
  const profile = profileId.replace(/^@+/u, '').trim().toLowerCase();
  if (!profile || !context.videoVault) throw new Error('Instagram preflight requires an exact profile and VideoVault.');
  const runtime = context as unknown as Record<string, unknown>;
  const runs = (runtime._freshInstagramInventoryRuns ??= Object.create(null)) as Record<string, { runId: string; inventoryRunId: string }>;
  delete runs[profile];
  const deviceId = resolvePreflightDeviceId(context);
  const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
  // The USB phone may need several minutes per post across both passes.
  // Individual WDA commands still have their own shorter timeouts.
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(
    localEdition ? 3 * 60 * 60_000 : 20 * 60_000)]);
  const readWithForegroundRecovery = async <T>(read: () => Promise<T>, readSignal: AbortSignal): Promise<T> => {
    try {
      return await read();
    } catch (error) {
      readSignal.throwIfAborted();
      const message = String(error);
      const isForegroundError = /foreground changed to|requires Instagram foreground|Could not confirm foreground application|Instagram is not foregrounded/iu.test(message);
      const isFrameTimeout = localEdition && /Fast iPad frame streamer did not provide a fresh frame within the retry budget/iu.test(message);
      if (!isForegroundError && !isFrameTimeout) throw error;
      const { driver } = context;
      const locked = await driver.executeScript('mobile: isLocked', []).catch(() => undefined);
      readSignal.throwIfAborted();
      if (isFrameTimeout && locked !== true) throw error;
      const { bundleId } = await activeAppInfo(driver);
      readSignal.throwIfAborted();
      if (locked === true) {
        await driver.executeScript('mobile: unlock', []);
        await driver.waitUntil(async () => (await driver.executeScript('mobile: isLocked', []).catch(() => undefined)) === false,
          { timeout: 3_000, timeoutMsg: 'Device remained locked during inventory recovery.' });
      }
      readSignal.throwIfAborted();
      if (locked === true || bundleId !== 'com.burbn.instagram') {
        await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
      }
      await driver.waitUntil(async () => {
        readSignal.throwIfAborted();
        const currentLocked = await driver.executeScript('mobile: isLocked', []).catch(() => undefined);
        if (currentLocked === true) return false;
        return (await activeAppInfo(driver)).bundleId === 'com.burbn.instagram';
      }, { timeout: 8_000, timeoutMsg: 'Instagram did not return to foreground during inventory recovery.' });
      readSignal.throwIfAborted();
      const xml = await driver.getPageSource();
      const scrolled = isScrolledOwnProfileSurface(xml, 'profile-video-grid') || isScrolledOwnProfileSurface(xml, 'profile-reels-tab');
      let restored: string | null = null;
      if (scrolled) {
        restored = (await createInstagramWdaInventoryAdapter(driver).readProfile(readSignal)).handle;
      } else {
        const openedReel = readInstagramReelPlayer(xml);
        const openedPost = openedReel ?? readInstagramGridPost(xml) ?? readInstagramOpenedPostContext(xml);
        if (openedPost) {
          const postAuthor = openedPost.accountHandle.replace(/^@+/u, '').trim().toLowerCase();
          if (postAuthor !== profile) {
            throw new Error(`[Instagram Preflight] Expected @${profile} after inventory recovery, observed @${postAuthor || 'unknown'}.`, { cause: error });
          }
          if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
            throw new Error('Instagram left foreground before post-back recovery.', { cause: error });
          }
          const postSurface = openedReel ? 'profile-reels-tab' : 'profile-video-grid';
          await tapInstagramPostBack(driver, xml, postSurface);
          await driver.waitUntil(async () => {
            readSignal.throwIfAborted();
            const returnedXml = await driver.getPageSource();
            return isVerifiedInstagramProfileSurface(returnedXml, profile, postSurface, false)
              || isScrolledOwnProfileSurface(returnedXml, 'profile-video-grid')
              || isScrolledOwnProfileSurface(returnedXml, 'profile-reels-tab');
          }, { timeout: 8_000, timeoutMsg: 'Instagram did not return to the expected own profile after post back.' });
          restored = (await createInstagramWdaInventoryAdapter(driver).readProfile(readSignal)).handle;
        } else {
          restored = await detectActiveInstagramProfile(context, profile);
        }
      }
      readSignal.throwIfAborted();
      if (restored?.trim().replace(/^@+/u, '').toLowerCase() !== profile) {
        throw new Error(`[Instagram Preflight] Expected @${profile} after inventory recovery, observed @${restored || 'unknown'}.`, { cause: error });
      }
      context.log('warn', `[Instagram Preflight] Instagram вернулся на передний план. Повторяю текущую страницу @${profile}.`);
      return read();
    }
  };
  const runInventory = () => withProjectIpadFrameProvider(context.driver, signal, frameProvider => {
    const adapter = createInstagramWdaInventoryAdapter(context.driver, undefined, frameProvider);
    const monitored = localEdition ? {
      ...adapter,
      readProfile: (readSignal: AbortSignal) => readWithForegroundRecovery(() => adapter.readProfile(readSignal), readSignal),
      readPage: async (...args: Parameters<typeof adapter.readPage>) => {
        const page = await readWithForegroundRecovery(() => adapter.readPage(...args), args[2]);
        context.log('info', `[Instagram Preflight] Проверена страница ${args[0]}: ${page.items.length} элементов; идентификаторы: ${page.items.map(item => item.postId).join(', ') || 'нет'}.`);
        return page;
      },
    } : adapter;
    return collectAndSaveInstagramProfileInventory(context.videoVault!, monitored, { profileId: profile, deviceId, signal });
  });
  let result = await runInventory();
  let recoveredFromLock = false;
  for (let recoveryAttempt = 0; !localEdition && recoveryAttempt < 3
    && result.coverage !== 'complete'
    && (recoveredFromLock || /foreground changed to|requires Instagram foreground|Could not confirm foreground application/iu.test(result.reason));
    recoveryAttempt += 1) {
    throwIfAborted(context.signal);
    const unlockDeviceIfLocked = async (): Promise<boolean> => {
      const locked = await context.driver.executeScript('mobile: isLocked', []).catch(() => false);
      if (locked !== true) return false;
      context.log('warn', `[Instagram Preflight] Device locked (CoverSheet) during recovery; unlocking...`);
      await context.driver.executeScript('mobile: unlock', []);
      await context.driver.waitUntil(async () => (await context.driver.executeScript('mobile: isLocked', []).catch(() => false)) === false,
        { timeout: 3_000, timeoutMsg: 'Device remained locked during preflight recovery.' }).catch(() => {});
      return true;
    };
    if (await unlockDeviceIfLocked()) recoveredFromLock = true;
    const active = await activeAppInfo(context.driver);
    if (active.bundleId !== 'com.burbn.instagram' || recoveredFromLock) {
      recoveredFromLock = false;
      if (active.bundleId !== 'com.burbn.instagram') {
        context.log('warn', `[Instagram Preflight] Instagram покинул передний план (${active.bundleId ?? 'unknown'}) до Share; возврат и повторная сверка @${profile}...`);
      }
      await context.driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
      await context.driver.waitUntil(async () => (await activeAppInfo(context.driver)).bundleId === 'com.burbn.instagram',
        { timeout: 8_000, timeoutMsg: 'Instagram did not return to foreground during preflight recovery.' });
      const restoredXml = process.env.LOCAL_IPHONE_EDITION === '1' ? await context.driver.getPageSource() : '';
      const scrolledProfile = isScrolledOwnProfileSurface(restoredXml, 'profile-video-grid')
        || isScrolledOwnProfileSurface(restoredXml, 'profile-reels-tab');
      const restoredHandle = scrolledProfile
        ? (await createInstagramWdaInventoryAdapter(context.driver).readProfile(signal)).handle
        : await detectActiveInstagramProfile(context, profile);
      const recoveredHandle = restoredHandle?.replace(/^@+/u, '').trim().toLowerCase() ?? '';
      if (recoveredHandle !== profile) {
        if (!recoveredHandle && await unlockDeviceIfLocked()) {
          recoveredFromLock = true;
          continue;
        }
        throw new Error(`[Instagram Preflight] Account changed during foreground recovery: expected @${profile}, observed @${recoveredHandle || 'unknown'}.`);
      }
      result = await runInventory();
    } else {
      break;
    }
  }
  requireCompleteInstagramProfileInventory(result);
  throwIfAborted(context.signal);
  const unresolved = await context.videoVault.getUnresolvedPublicationAttempt(profile);
  if (unresolved && (unresolved.state === 'submitting' || unresolved.state === 'submitted_unknown')) {
    for (const observation of result.observations) {
      throwIfAborted(context.signal);
      const reconciliation = await context.videoVault.reconcileUnknownAttemptFromObservation({
        attemptId: unresolved.attemptId, ownerToken: unresolved.reservationOwnerToken,
        observationId: observation.observationId,
      });
      if (reconciliation.confirmed) break;
    }
  }
  throwIfAborted(context.signal);
  runs[profile] = { runId: context.runId, inventoryRunId: result.inventoryRunId };
  context.refreshInstagramProfileInventory = async requestedProfileId => {
    const requested = requestedProfileId.replace(/^@+/u, '').trim().toLowerCase();
    if (requested !== profile) throw new Error(`Direct Instagram refresh expected @${profile}, received @${requested || 'unknown'}.`);
    await prepareDirectInstagramHistory(context, requested);
    const refreshed = runs[requested];
    if (!refreshed || refreshed.runId !== context.runId || !refreshed.inventoryRunId.trim()) {
      throw new Error(`Direct Instagram refresh for @${requested} did not persist a current-run inventory.`);
    }
    return { profileId: requested, inventoryRunId: refreshed.inventoryRunId };
  };
}
