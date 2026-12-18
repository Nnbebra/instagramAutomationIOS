import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  collectInstagramPickerInventory,
  hasUnresolvedInstagramDraftPrompt,
  requireCompleteVideoPicker,
  selectInstagramVideoPicker,
} from '../src/main/instagram-picker-inventory.js';

const udid = process.env.IPAD_UDID?.trim();
const expectedProfile = process.env.IPAD_INSTAGRAM_PROFILE?.trim();
const recentCount = process.env.IPAD_PHOTOS_RECENT_COUNT?.trim();
if (recentCount && !/^(?:1[5-9]|20)$/u.test(recentCount)) throw new Error('IPAD_PHOTOS_RECENT_COUNT must be 15–20.');
const expectedScope = recentCount ? { kind: 'recent-videos' as const, count: Number(recentCount) } : undefined;
const sourceTotalCount = process.env.IPAD_PHOTOS_SOURCE_TOTAL_COUNT
  ? Number(process.env.IPAD_PHOTOS_SOURCE_TOTAL_COUNT) : undefined;
if (!udid || !expectedProfile) {
  throw new Error('Set IPAD_UDID and IPAD_INSTAGRAM_PROFILE to bind this read-only picker check to the intended device and account.');
}

const driver = await remote({
  hostname: process.env.APPIUM_HOST?.trim() || '127.0.0.1',
  port: Number(process.env.APPIUM_PORT ?? 4723),
  path: process.env.APPIUM_PATH?.trim() || process.env.IPAD_APPIUM_PATH?.trim() || '/',
  logLevel: 'error',
  connectionRetryTimeout: 120_000,
  connectionRetryCount: 0,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPad',
    'appium:udid': udid,
    'appium:platformVersion': process.env.IPAD_IOS_VERSION?.trim() || '16.7.12',
    'appium:webDriverAgentUrl': process.env.APPIUM_WDA_URL?.trim() || process.env.IPAD_WDA_URL?.trim() || 'http://127.0.0.1:8101',
    'appium:useNewWDA': false,
    'appium:noReset': true,
    'appium:autoLaunch': false,
    'appium:newCommandTimeout': 900,
  },
});

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(new Error('Read-only picker inventory exceeded 15 minutes.')), 15 * 60_000);
let profile = '';
let lastProgress: {
  pages: number;
  tiles: number;
  videos: number;
  percent: number | null;
  notFullyVisible: number;
  recentVideosUnsafeOrdinals?: number[];
  recentBoundaryOverlapsLatestPages?: boolean;
  recentBoundarySelectable?: boolean;
  unsafeTileOrdinals?: number[];
  unsafeVideoOrdinals?: number[];
  unsafePhotoOrdinals?: number[];
} | undefined;
const evidenceDirectory = path.resolve(process.env.IPAD_PICKER_EVIDENCE_DIR ?? path.join('test-results', 'codex-ipad-picker-evidence'));

try {
  await driver.activateApp('com.burbn.instagram');
  await driver.pause(1_500);
  const active = await driver.executeScript('mobile: activeAppInfo', []) as { bundleId?: string };
  if (active?.bundleId !== 'com.burbn.instagram') {
    throw new Error(`Instagram is not foregrounded (${active?.bundleId ?? 'unknown'}); no device gesture was sent.`);
  }
  const assertNoUnresolvedDraftPrompt = async (): Promise<void> => {
    const source = await driver.getPageSource();
    if (hasUnresolvedInstagramDraftPrompt(source)) {
      throw new Error('Instagram has an unresolved unsaved-draft prompt; picker inventory stopped before any UI gesture.');
    }
  };
  await assertNoUnresolvedDraftPrompt();

  const videoFilter = await driver.$('~Видео');
  const recentsFilter = await driver.$('~Недавние');
  const pickerAlreadyOpen = await videoFilter.isDisplayed().catch(() => false)
    || await recentsFilter.isDisplayed().catch(() => false);

  if (!pickerAlreadyOpen) {
    const currentSource = await driver.getPageSource();
    const reelsOption = await driver.$('~creation-reel');
    const createMenuAlreadyOpen = await reelsOption.isDisplayed().catch(() => false);
    if (createMenuAlreadyOpen) {
      if (!currentSource.includes(expectedProfile)) {
        throw new Error(`The open creation menu is not bound to expected profile ${expectedProfile}; no picker action was sent.`);
      }
      profile = expectedProfile;
    } else {
      const profileTab = await driver.$('~profile-tab');
      if (await profileTab.isDisplayed().catch(() => false)) {
        await assertNoUnresolvedDraftPrompt();
        await profileTab.click();
      }
      const profileTitle = await driver.$('~user-switch-title-button');
      await profileTitle.waitForDisplayed({ timeout: 10_000 });
      profile = String(await profileTitle.getText()).trim();
      if (profile !== expectedProfile) {
        throw new Error(`Active Instagram profile is ${profile || 'unknown'}, expected ${expectedProfile}; no picker scan was started.`);
      }

      const createMenu = await driver.$('~profile-add-button');
      await createMenu.waitForDisplayed({ timeout: 10_000 });
      await assertNoUnresolvedDraftPrompt();
      await createMenu.click();
      await reelsOption.waitForDisplayed({ timeout: 10_000 });
    }
    await assertNoUnresolvedDraftPrompt();
    await reelsOption.click();
  } else {
    const currentSource = await driver.getPageSource();
    if (!currentSource.includes(expectedProfile)) {
      throw new Error(`The open picker is not bound to expected profile ${expectedProfile}; no inventory gesture was sent.`);
    }
    profile = expectedProfile;
  }

  try {
    await selectInstagramVideoPicker(driver, expectedScope);
  } catch (error) {
    await mkdir(evidenceDirectory, { recursive: true });
    const pageSource = await driver.getPageSource().catch(() => '');
    await writeFile(path.join(evidenceDirectory, 'picker-entry-block.xml'), pageSource, 'utf8').catch(() => {});
    await driver.saveScreenshot(path.join(evidenceDirectory, 'picker-entry-block.png')).catch(() => {});
    throw error;
  }
  const inventory = await collectInstagramPickerInventory(
    driver,
    controller.signal,
    500,
    progress => { lastProgress = progress; },
    expectedScope,
  );
  if (sourceTotalCount !== undefined) requireCompleteVideoPicker(inventory, Math.min(expectedScope?.kind === 'recent-videos' ? expectedScope.count : sourceTotalCount, sourceTotalCount), expectedScope, sourceTotalCount);

  const summary = {
    device: udid,
    profile,
    scope: expectedScope ?? { kind: 'full-library' },
    coverage: inventory.coverage,
    reason: inventory.reason,
    tileCount: inventory.tiles.length,
    videos: inventory.tiles.filter(tile => tile.kind === 'video').length,
    photos: inventory.tiles.filter(tile => tile.kind === 'photo').length,
    pages: lastProgress?.pages ?? null,
    lastPercent: lastProgress?.percent ?? null,
    notFullyVisible: lastProgress?.notFullyVisible ?? null,
    unsafeTiles: {
      ordinals: lastProgress?.unsafeTileOrdinals ?? null,
      videoOrdinals: lastProgress?.unsafeVideoOrdinals ?? null,
      photoOrdinals: lastProgress?.unsafePhotoOrdinals ?? null,
    },
    recentScopeVideoSafety: expectedScope?.kind === 'recent-videos' ? {
      videoCountObserved: lastProgress?.videos ?? null,
      unsafeVideoOrdinals: lastProgress?.recentVideosUnsafeOrdinals ?? null,
      boundaryOverlapsLatestPages: lastProgress?.recentBoundaryOverlapsLatestPages ?? null,
      boundarySelectable: lastProgress?.recentBoundarySelectable ?? null,
    } : null,
    selectedTile: false,
    shareTapped: false,
    capturedAt: new Date().toISOString(),
  };
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(path.join(evidenceDirectory, 'picker-inventory-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(summary));
} catch (error) {
  await mkdir(evidenceDirectory, { recursive: true });
  const pageSource = await driver.getPageSource().catch(() => '');
  await writeFile(path.join(evidenceDirectory, 'picker-inventory-failure.xml'), pageSource, 'utf8').catch(() => {});
  await driver.saveScreenshot(path.join(evidenceDirectory, 'picker-inventory-failure.png')).catch(() => {});
  await writeFile(path.join(evidenceDirectory, 'picker-inventory-failure.txt'),
    `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`, 'utf8').catch(() => {});
  await writeFile(path.join(evidenceDirectory, 'picker-inventory-progress.json'), `${JSON.stringify({
    device: udid,
    profile,
    scope: expectedScope ?? { kind: 'full-library' },
    sourceTotalCount: sourceTotalCount ?? null,
    lastProgress: lastProgress ?? null,
    selectedTile: false,
    shareTapped: false,
    capturedAt: new Date().toISOString(),
  }, null, 2)}\n`, 'utf8').catch(() => {});
  throw error;
} finally {
  clearTimeout(timeout);
  await driver.deleteSession().catch(() => {});
}
