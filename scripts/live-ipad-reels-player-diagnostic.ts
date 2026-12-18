import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { parseXmlNodes } from '../src/main/dom/fast-xml-index.js';
import {
  clickInstagramProfileSurfaceTab,
  clickInstagramProfileTile,
  instagramProfileTileViewport,
  tapInstagramPostBack,
  visibleInstagramProfileTiles,
} from '../src/main/instagram-wda-inventory.js';
import { readInstagramReelPlayer } from '../src/main/instagram-reel-player.js';
import { captureOpenedInstagramReelEvidence } from '../src/main/instagram-wda-reel-link.js';
import { parseInstagramProfileHeader } from '../src/main/instagram-profile-header.js';

const udid = process.env.IPAD_UDID?.trim();
const handle = process.env.IPAD_INSTAGRAM_PROFILE?.trim().replace(/^@+/u, '').toLowerCase();
if (!udid || !handle) throw new Error('IPAD_UDID and IPAD_INSTAGRAM_PROFILE are required.');
const outputDirectory = path.resolve(process.env.IPAD_REELS_DIAGNOSTIC_DIR ?? 'test-results/codex-ipad-reels-player-diagnostic');
await mkdir(outputDirectory, { recursive: true });

const driver = await remote({
  hostname: process.env.APPIUM_HOST?.trim() || '127.0.0.1',
  port: Number(process.env.APPIUM_PORT ?? 4723),
  path: process.env.APPIUM_PATH ?? '/',
  logLevel: 'error',
  connectionRetryTimeout: 60_000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPad',
    'appium:udid': udid,
    'appium:webDriverAgentUrl': process.env.IPAD_WDA_URL ?? 'http://127.0.0.1:8101',
    'appium:useNewWDA': false,
    'appium:noReset': true,
    'appium:autoLaunch': false,
    'appium:newCommandTimeout': 300,
  },
});

const summary: Array<{ second: number; parsed: ReturnType<typeof readInstagramReelPlayer>; visiblePlayerNodes: string[] }> = [];
let opened = false;
try {
  await driver.activateApp('com.burbn.instagram');
  await driver.pause(1_000);
  let xml = await driver.getPageSource();
  let profile = parseInstagramProfileHeader(xml);
  if (profile?.handle !== handle) {
    const profileTab = await driver.$('~profile-tab');
    if (!(await profileTab.isDisplayed().catch(() => false))) throw new Error(`Expected @${handle}, observed ${profile?.handle ?? 'unknown'}; profile navigation is unavailable.`);
    await profileTab.click();
    await driver.waitUntil(async () => parseInstagramProfileHeader(await driver.getPageSource())?.handle === handle,
      { timeout: 15_000, timeoutMsg: `Could not open the already-authenticated @${handle} profile.` });
    xml = await driver.getPageSource();
    profile = parseInstagramProfileHeader(xml);
  }
  if (profile?.handle !== handle) throw new Error(`Expected @${handle}, observed ${profile?.handle ?? 'unknown'}.`);

  await clickInstagramProfileSurfaceTab(driver as never, 'profile-reels-tab');
  xml = await driver.getPageSource();
  let viewport = instagramProfileTileViewport(xml, 'profile-reels-tab');
  for (let attempt = 0; !viewport.tiles.length && attempt < 5; attempt += 1) {
    const { screen } = viewport;
    const x = screen.x + Math.floor(screen.width / 2);
    await driver.performActions([{ type: 'pointer', id: 'reels-diagnostic-scroll', parameters: { pointerType: 'touch' }, actions: [
      { type: 'pointerMove', duration: 0, x, y: screen.y + Math.floor(screen.height * 0.78) },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 450, x, y: screen.y + Math.floor(screen.height * 0.58) },
      { type: 'pointerUp', button: 0 },
    ] }]);
    await driver.releaseActions();
    await driver.pause(700);
    xml = await driver.getPageSource();
    viewport = instagramProfileTileViewport(xml, 'profile-reels-tab');
  }
  await writeFile(path.join(outputDirectory, 'reels-profile.xml'), xml, 'utf8');
  await driver.saveScreenshot(path.join(outputDirectory, 'reels-profile.png'));
  if (!viewport.tiles.length) {
    const nodes = parseXmlNodes(xml).filter(node => node.visible);
    const summaryFile = { profile, coverage: 'partial', reason: 'No visible Reel tiles in the selected Reels surface.', nodes: nodes.map(node => ({ type: node.type, name: node.name, label: node.label, value: node.value })) };
    await writeFile(path.join(outputDirectory, 'result.json'), `${JSON.stringify(summaryFile, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(summaryFile));
  } else {
    await clickInstagramProfileTile(driver as never, viewport.tiles[0]!);
    opened = true;
    await driver.waitUntil(async () => {
      const source = await driver.getPageSource();
      return !!readInstagramReelPlayer(source) || parseXmlNodes(source).some(node => node.visible && node.name === 'back-button');
    }, { timeout: 10_000, timeoutMsg: 'The selected profile Reel did not open a recognized player surface.' });
    const runCapture = process.env.IPAD_REELS_CAPTURE_EVIDENCE === '1';
    const diagnosticEndSecond = runCapture ? 0 : 20;
    for (let second = 0; second <= diagnosticEndSecond; second += 1) {
      xml = await driver.getPageSource();
      const visiblePlayerNodes = parseXmlNodes(xml).filter(node => node.visible
        && /(?:sundial|video|progress|playback|процент|видео|media-cell)/iu.test(`${node.name} ${node.label} ${node.value}`))
        .map(node => `${node.type}|${node.name}|${node.label}|${node.value}|${node.x},${node.y},${node.width},${node.height}`);
      summary.push({ second, parsed: readInstagramReelPlayer(xml), visiblePlayerNodes });
      await writeFile(path.join(outputDirectory, `player-${String(second).padStart(2, '0')}.xml`), xml, 'utf8');
      if (second % 5 === 0) await driver.saveScreenshot(path.join(outputDirectory, `player-${String(second).padStart(2, '0')}.png`));
      if (second < diagnosticEndSecond) await driver.pause(1_000);
    }
    let evidence: unknown = null;
    let evidenceError: string | null = null;
    if (runCapture) {
      try {
        const captured = await captureOpenedInstagramReelEvidence(driver as never,
          'com.himaksim.WebDriverAgentRunner.xctrunner', new AbortController().signal, 30_000);
        evidence = { ...captured, frames: captured.frames.map(frame => ({ ...frame })) };
      } catch (error) {
        evidenceError = error instanceof Error ? error.message : String(error);
      }
    }
    const result = { profile, surfaceTiles: viewport.tiles, samples: summary, evidence, evidenceError, capturedAt: new Date().toISOString() };
    await writeFile(path.join(outputDirectory, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ profile, tileCount: viewport.tiles.length, parsedFrames: summary.filter(sample => sample.parsed).length, resultPath: path.join(outputDirectory, 'result.json') }));
  }
} catch (error) {
  const xml = await driver.getPageSource().catch(() => '');
  await writeFile(path.join(outputDirectory, 'failure.xml'), xml, 'utf8').catch(() => {});
  await driver.saveScreenshot(path.join(outputDirectory, 'failure.png')).catch(() => {});
  throw error;
} finally {
  if (opened) {
    const xml = await driver.getPageSource().catch(() => '');
    if (parseXmlNodes(xml).some(node => node.visible && node.type === 'XCUIElementTypeButton' && ['back-button', 'Back', 'Назад'].includes(node.name))) {
      await tapInstagramPostBack(driver as never, xml, 'profile-reels-tab').catch(() => {});
      await driver.waitUntil(async () => parseInstagramProfileHeader(await driver.getPageSource())?.handle === handle,
        { timeout: 8_000, timeoutMsg: 'Could not restore the verified Instagram profile after the diagnostic.' }).catch(() => {});
    }
  }
  await driver.deleteSession().catch(() => {});
}
