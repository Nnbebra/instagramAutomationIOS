import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { parseInstagramProfileHeader } from '../src/main/instagram-profile-header.js';
import { captureInstagramProfileReelTile, clickInstagramProfileSurfaceTab, instagramProfileTileViewport } from '../src/main/instagram-wda-inventory.js';
import type { InstagramInventorySurface } from '../src/main/instagram-profile-inventory.js';

const udid = process.env.IPAD_UDID?.trim();
const handle = process.env.IPAD_INSTAGRAM_PROFILE?.trim().replace(/^@+/u, '').toLowerCase();
const outputDirectory = path.resolve(process.env.IPAD_PROFILE_AUDIT_DIR ?? 'test-results/ipad-repeat-reel-capture');
if (!udid || !handle) throw new Error('IPAD_UDID and IPAD_INSTAGRAM_PROFILE are required.');
await mkdir(outputDirectory, { recursive: true });
const driver = await remote({
  hostname: process.env.APPIUM_HOST?.trim() || '127.0.0.1', port: Number(process.env.APPIUM_PORT ?? 4723),
  path: process.env.APPIUM_PATH ?? '/', logLevel: 'error', connectionRetryTimeout: 60_000,
  capabilities: { platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:deviceName': 'iPad',
    'appium:udid': udid, 'appium:webDriverAgentUrl': process.env.IPAD_WDA_URL ?? 'http://127.0.0.1:8101',
    'appium:useNewWDA': false, 'appium:noReset': true, 'appium:autoLaunch': false, 'appium:newCommandTimeout': 300 },
});
try {
  await driver.activateApp('com.burbn.instagram');
  let xml = await driver.getPageSource();
  if (parseInstagramProfileHeader(xml)?.handle !== handle) {
    const profileTab = await driver.$('~profile-tab');
    if (!(await profileTab.isDisplayed().catch(() => false))) throw new Error('The exact Instagram profile tab is not visible.');
    await profileTab.click();
    await driver.waitUntil(async () => {
      xml = await driver.getPageSource();
      return parseInstagramProfileHeader(xml)?.handle === handle;
    }, { timeout: 15_000, timeoutMsg: `Could not confirm @${handle} profile.` });
  }
  const surface: InstagramInventorySurface = 'profile-reels-tab';
  if (!xml.includes('ig_icon_reels_pano_prism_filled_24')) await clickInstagramProfileSurfaceTab(driver as never, surface);
  xml = await driver.getPageSource();
  if (parseInstagramProfileHeader(xml)?.handle !== handle) throw new Error('The verified account changed before Reel capture.');
  const viewport = instagramProfileTileViewport(xml, surface);
  if (viewport.tiles.length !== 1) throw new Error(`Expected one visible Reel tile, found ${viewport.tiles.length}.`);
  const input = { tilePosition: [viewport.tiles[0]!.x, viewport.tiles[0]!.y, viewport.tiles[0]!.width, viewport.tiles[0]!.height].join(':'),
    expectedHandle: handle, runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner', signal: new AbortController().signal };
  const first = await captureInstagramProfileReelTile(driver as never, input);
  const afterFirst = await driver.getPageSource();
  const nextViewport = instagramProfileTileViewport(afterFirst, surface);
  if (nextViewport.tiles.length !== 1) {
    throw new Error('The verified Reel surface did not return with its sole tile after the first capture.');
  }
  const secondInput = { ...input, tilePosition: [nextViewport.tiles[0]!.x, nextViewport.tiles[0]!.y,
    nextViewport.tiles[0]!.width, nextViewport.tiles[0]!.height].join(':') };
  const second = await captureInstagramProfileReelTile(driver as never, secondInput);
  const result = { device: udid, profile: handle, capturedAt: new Date().toISOString(), first, second };
  await writeFile(path.join(outputDirectory, 'repeated-reel-captures.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify({ postId: first.postId, accountHandle: first.accountHandle,
    firstDuration: first.durationSeconds, secondDuration: second.durationSeconds,
    firstFrames: first.frames.length, secondFrames: second.frames.length }));
} finally {
  await driver.deleteSession().catch(() => {});
}
