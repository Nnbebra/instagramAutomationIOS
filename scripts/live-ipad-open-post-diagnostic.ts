import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { parseXmlNodes } from '../src/main/dom/fast-xml-index.js';
import { clickInstagramProfileSurfaceTab, instagramProfileTileViewport, readInstagramProfileGridTile, tapInstagramOwnProfileTab } from '../src/main/instagram-wda-inventory.js';
import { parseInstagramProfileHeader } from '../src/main/instagram-profile-header.js';

const udid = process.env.IPAD_UDID?.trim();
const handle = process.env.IPAD_INSTAGRAM_PROFILE?.trim().replace(/^@+/u, '').toLowerCase();
const outputDirectory = path.resolve(process.env.IPAD_PROFILE_AUDIT_DIR ?? 'test-results/ipad-open-post-diagnostic');
if (!udid || !handle) throw new Error('IPAD_UDID and IPAD_INSTAGRAM_PROFILE are required.');
await mkdir(outputDirectory, { recursive: true });
const driver = await remote({
  hostname: process.env.APPIUM_HOST?.trim() || '127.0.0.1',
  port: Number(process.env.APPIUM_PORT ?? 4723),
  path: process.env.APPIUM_PATH ?? '/',
  logLevel: 'error',
  connectionRetryTimeout: 60_000,
  capabilities: {
    platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:deviceName': 'iPad',
    'appium:udid': udid, 'appium:webDriverAgentUrl': process.env.IPAD_WDA_URL ?? 'http://127.0.0.1:8101',
    'appium:useNewWDA': false, 'appium:noReset': true, 'appium:autoLaunch': false,
    'appium:newCommandTimeout': 300,
  },
});
let tapped = false;
let captured = false;
let expectedTap: { x: number; y: number } | null = null;
let optionsMenuOpened = false;
let optionsMenuCaptured = false;
const originalGetPageSource = driver.getPageSource.bind(driver);
const originalExecute = driver.execute.bind(driver);
const originalTakeScreenshot = driver.takeScreenshot.bind(driver);
let screenshotIndex = 0;
let pageSnapshotIndex = 0;
const instrumented = new Proxy(driver, {
  get(target, property, receiver) {
    if (property === 'takeScreenshot') return async (...args: never[]) => {
      const screenshot = await originalTakeScreenshot(...args);
      if (tapped && screenshotIndex < 10) {
        await writeFile(path.join(outputDirectory, `opened-post-frame-${++screenshotIndex}.png`), Buffer.from(screenshot, 'base64'));
      }
      return screenshot;
    };
    if (property === 'execute') return async (script: string, ...args: unknown[]) => {
      const result = await originalExecute(script as never, ...(args as never[]));
      const options = args[0] as { x?: number; y?: number } | undefined;
      if (script === 'mobile: tap' && expectedTap?.x === options?.x && expectedTap?.y === options?.y) tapped = true;
      return result;
    };
    if (property === 'getPageSource') return async (...args: never[]) => {
      const xml = await originalGetPageSource(...args);
      if (tapped && !captured && parseInstagramProfileHeader(xml)?.handle !== handle) {
        captured = true;
        await writeFile(path.join(outputDirectory, 'opened-post-before-cleanup.xml'), xml, 'utf8');
      }
      if (captured && pageSnapshotIndex < 12) {
        await writeFile(path.join(outputDirectory, `opened-post-state-${++pageSnapshotIndex}.xml`), xml, 'utf8');
      }
      if (optionsMenuOpened && !optionsMenuCaptured) {
        optionsMenuCaptured = true;
        await writeFile(path.join(outputDirectory, 'post-options-menu.xml'), xml, 'utf8');
      }
      return xml;
    };
    if (property === '$') return async (selector: string) => {
      const find = Reflect.get(target, property, target).bind(target) as (value: string) => Promise<unknown>;
      const element = await find(selector) as Record<string, unknown>;
      if (!selector.includes('more_options')) return element;
      return new Proxy(element, {
        get(elementTarget, member, elementReceiver) {
          if (member === 'click') return async (...args: unknown[]) => {
            const click = Reflect.get(elementTarget, member, elementReceiver) as (...values: unknown[]) => Promise<unknown>;
            const result = await click.apply(elementTarget, args);
            optionsMenuOpened = true;
            return result;
          };
          const value = Reflect.get(elementTarget, member, elementReceiver);
          return typeof value === 'function' ? value.bind(elementTarget) : value;
        },
      });
    };
    const value = Reflect.get(target, property, receiver);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
try {
  await instrumented.activateApp('com.burbn.instagram');
  await instrumented.pause(1_000);
  const initialXml = await instrumented.getPageSource();
  await writeFile(path.join(outputDirectory, 'state-before-profile-navigation.xml'), initialXml, 'utf8');
  await instrumented.saveScreenshot(path.join(outputDirectory, 'state-before-profile-navigation.png')).catch(() => {});
  const dismissRegions = parseXmlNodes(initialXml).filter(node => node.visible && node.name === 'PopoverDismissRegion');
  if (dismissRegions.length > 1) throw new Error('Initial Instagram popover has ambiguous dismissal regions.');
  if (dismissRegions.length === 1) {
    const app = parseXmlNodes(initialXml).filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
    if (app.length !== 1) throw new Error('Cannot safely dismiss Instagram popover without one app viewport.');
    await instrumented.execute('mobile: tap', {
      x: app[0]!.x + Math.floor(app[0]!.width / 2),
      y: app[0]!.y + Math.floor(app[0]!.height / 12),
      duration: 0.15,
    });
    await instrumented.waitUntil(async () => !parseXmlNodes(await instrumented.getPageSource())
      .some(node => node.visible && node.name === 'PopoverDismissRegion'),
    { timeout: 5_000, timeoutMsg: 'Instagram popover remained open after its observed dismissal gesture.' });
  }
  const drawerWasOpen = initialXml.includes(`Профиль (INSTAGRAM), ${handle}`);
  let initialProfile = parseInstagramProfileHeader(await instrumented.getPageSource());
  if (!initialProfile && !drawerWasOpen) {
    await tapInstagramOwnProfileTab(instrumented as never, initialXml);
    await instrumented.waitUntil(async () => {
      initialProfile = parseInstagramProfileHeader(await instrumented.getPageSource());
      return !!initialProfile;
    }, { timeout: 20_000, timeoutMsg: 'Instagram did not render an exact profile header after selecting its own-profile tab.' });
  }
  let activeHandle = initialProfile?.handle === handle
    ? handle : String(parseXmlNodes(await instrumented.getPageSource()).find(node => node.visible
      && node.type === 'XCUIElementTypeButton' && node.name === 'user-switch-title-button')?.label ?? '')
      .trim().replace(/^@+/u, '').toLowerCase();
  if (activeHandle !== handle) {
    const switchTitle = await instrumented.$('~user-switch-title-button');
    if (!drawerWasOpen) await switchTitle.click();
    const rows = await instrumented.$$(`-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND label CONTAINS[c] ${JSON.stringify(handle)}`);
    const exactLabels: string[] = [];
    for (const row of rows) {
      const label = String(await row.getAttribute('label').catch(() => '')).trim();
      if (label.toLowerCase().startsWith(`профиль (instagram), ${handle}`)) exactLabels.push(label);
    }
    if (exactLabels.length !== 1) throw new Error(`Expected one exact existing account row for @${handle}, found ${exactLabels.length}.`);
    const target = await instrumented.$(`-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND label == ${JSON.stringify(exactLabels[0])} AND visible == 1`);
    await target.waitForDisplayed({ timeout: 5_000 });
    await target.click();
    await instrumented.waitUntil(async () => {
      const title = await instrumented.$('~user-switch-title-button');
      if (!(await title.isDisplayed().catch(() => false))) return false;
      activeHandle = String(await title.getAttribute('label').catch(() => '')).trim().replace(/^@+/u, '').toLowerCase();
      return activeHandle === handle;
    }, { timeout: 20_000, timeoutMsg: `Instagram did not switch to @${handle}.` });
  }
  let xml = await instrumented.getPageSource();
  const profile = parseInstagramProfileHeader(xml);
  if (profile?.handle !== handle) throw new Error(`Expected @${handle}, observed ${profile?.handle ?? 'unknown'}.`);
  if (!xml.includes('ig_icon_photo_grid_tall_filled_24')) {
    await clickInstagramProfileSurfaceTab(instrumented as never, 'profile-video-grid');
    xml = await instrumented.getPageSource();
  }
  let viewport = instagramProfileTileViewport(xml, 'profile-video-grid');
  for (let attempt = 0; !viewport.tiles.length && profile.exactPostCount === 1 && attempt < 5; attempt += 1) {
    const screen = viewport.screen;
    await instrumented.performActions([{ type: 'pointer', id: 'profile-tile-reveal', parameters: { pointerType: 'touch' }, actions: [
      { type: 'pointerMove', duration: 0, x: screen.x + Math.floor(screen.width / 2), y: screen.y + Math.floor(screen.height * 0.60) },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 550, x: screen.x + Math.floor(screen.width / 2), y: screen.y + Math.floor(screen.height * 0.40) },
      { type: 'pointerUp', button: 0 },
    ] }]);
    await instrumented.releaseActions();
    await instrumented.pause(700);
    xml = await instrumented.getPageSource();
    if (parseInstagramProfileHeader(xml)?.handle !== handle) throw new Error('Profile identity could not be verified after revealing its only tile.');
    viewport = instagramProfileTileViewport(xml, 'profile-video-grid');
  }
  if (viewport.tiles.length !== 1) throw new Error(`Expected one visible tile, found ${viewport.tiles.length}.`);
  const tile = viewport.tiles[0]!;
  expectedTap = { x: tile.x + Math.floor(tile.width / 2), y: tile.y + Math.floor(tile.height / 2) };
  const signal = new AbortController().signal;
  const result = await readInstagramProfileGridTile(instrumented as never, {
    tilePosition: [tile.x, tile.y, tile.width, tile.height].join(':'),
    expectedHandle: handle,
    runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner',
    signal,
  });
  await writeFile(path.join(outputDirectory, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify({ result, diagnosticCaptured: captured }));
} catch (error) {
  await writeFile(path.join(outputDirectory, 'failure.json'), JSON.stringify({
    error: error instanceof Error ? error.message : String(error),
    diagnosticCaptured: captured,
    observedProfile: parseInstagramProfileHeader(await originalGetPageSource().catch(() => ''))?.handle ?? null,
    capturedAt: new Date().toISOString(),
  }, null, 2), 'utf8');
  throw error;
} finally {
  await driver.deleteSession().catch(() => {});
}
