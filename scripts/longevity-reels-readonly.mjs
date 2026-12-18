import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const targetBundleId = 'com.burbn.instagram';
const segmentMs = Number(process.env.LONGEVITY_SEGMENT_MS ?? 120_000);
const screenshotsDirectory = path.resolve('test-results', 'screenshots');
const runId = `longevity_${new Date().toISOString().replace(/[^0-9]/gu, '').slice(0, 14)}`;
const artifacts = [];
const events = [];
let eventSequence = 0;

const selectors = {
  reelsTab: '~reels-tab',
  profileTab: '~profile-tab',
  player: '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
  like: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]',
  repost: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "repost-button" AND visible == 1`]',
  overlayClose: '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1',
  accountSwitcher: '~user-switch-title-button',
  accountCandidates: '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM)," AND visible == 1',
};

await mkdir(screenshotsDirectory, { recursive: true });
const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  path: '/',
  logLevel: 'warn',
  connectionRetryTimeout: 120_000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus',
    'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:wdaRemotePort': 8100,
    'appium:noReset': true,
    'appium:newCommandTimeout': 360,
  },
});

try {
  await ensureReels(driver);
  await runSegment(driver, 1, Date.now() + segmentMs);
  await switchToNextAccount(driver);
  await ensureReels(driver);
  await runSegment(driver, 2, Date.now() + segmentMs);

  console.log(JSON.stringify({
    status: 'passed',
    mode: 'read-only',
    runId,
    events,
    artifacts,
  }, null, 2));
} finally {
  await driver.deleteSession();
}

async function runSegment(driver, accountIndex, deadline) {
  let likeVerified = false;
  let repostVerified = false;
  let swipes = 0;
  emit(`Account ${accountIndex}: read-only segment started`);

  while (Date.now() < deadline) {
    const source = await driver.getPageSource();
    const adMarkers = detectAd(source);
    if (adMarkers.length > 0) {
      emit(`Ad detected -> Skip (${adMarkers.join(', ')})`);
      await screenshot(driver, 'ad_skipped', `account_${accountIndex}`);
    } else {
      if (!likeVerified) {
        likeVerified = await verifyRightPanelSelector(
          driver,
          selectors.like,
          'like_selector_verified',
          `account_${accountIndex}`,
        );
      }
      if (!repostVerified) {
        repostVerified = await verifyRightPanelSelector(
          driver,
          selectors.repost,
          'repost_selector_verified',
          `account_${accountIndex}`,
        );
      }
    }

    const changed = await swipeWithRetry(driver, source);
    swipes += 1;
    emit(`Account ${accountIndex}: swipe ${swipes} ${changed ? 'confirmed' : 'not confirmed'}`);
    await driver.pause(adMarkers.length > 0 ? 350 : 3_000);
  }

  emit(`Account ${accountIndex}: segment completed with ${swipes} swipe(s)`);
}

async function ensureReels(driver) {
  await driver.executeScript('mobile: activateApp', [{ bundleId: targetBundleId }]);
  const close = await driver.$(selectors.overlayClose);
  if (await close.isExisting() && await close.isDisplayed()) {
    await close.click();
    await driver.pause(500);
  }
  const reelsTab = await driver.$(selectors.reelsTab);
  await reelsTab.waitForDisplayed({ timeout: 10_000 });
  await reelsTab.click();
  const player = await driver.$(selectors.player);
  await player.waitForDisplayed({ timeout: 12_000 });
}

async function switchToNextAccount(driver) {
  await (await driver.$(selectors.profileTab)).click();
  const title = await driver.$(selectors.accountSwitcher);
  await title.waitForDisplayed({ timeout: 10_000 });
  const previous = (await title.getAttribute('label')) ?? '';
  await title.click();
  await driver.pause(750);

  const candidates = await driver.$$(selectors.accountCandidates);
  let target = null;
  for (const candidate of candidates) {
    if (!(await candidate.isDisplayed())) continue;
    const label = (await candidate.getAttribute('label')) ?? '';
    const value = await candidate.getAttribute('value');
    if (value !== '1' && !label.includes(previous)) {
      target = candidate;
      break;
    }
  }
  if (!target) throw new Error('No non-selected account is visible in Account Switcher');

  await target.click();
  await driver.waitUntil(async () => {
    const current = await driver.$(selectors.accountSwitcher);
    if (!(await current.isExisting()) || !(await current.isDisplayed())) return false;
    return ((await current.getAttribute('label')) ?? '') !== previous;
  }, {
    timeout: 20_000,
    interval: 400,
    timeoutMsg: 'Account title did not change',
  });
  await screenshot(driver, 'account_switched', 'account_2');
  emit('AccountSwitcherFlow: account switch verified');
}

async function verifyRightPanelSelector(driver, selector, step, id) {
  const element = await driver.$(selector);
  if (!(await element.isExisting()) || !(await element.isDisplayed())) return false;
  const [x, y] = await Promise.all([
    element.getLocation('x'),
    element.getLocation('y'),
  ]);
  const { width } = await driver.getWindowSize();
  if (x < width * 0.75) {
    throw new Error(`${step} resolved outside the Reels right panel`);
  }
  await screenshot(driver, step, id);
  emit(`${step}: visible at x=${x}, y=${y}`);
  return true;
}

async function swipeWithRetry(driver, beforeSource) {
  const before = fingerprint(beforeSource);
  const { width, height } = await driver.getWindowSize();
  for (const [amplitude, duration] of [[0.7, 0.32], [0.77, 0.3]]) {
    const x = Math.round(width * 0.5);
    await driver.executeScript('mobile: dragFromToForDuration', [{
      duration,
      fromX: x,
      fromY: Math.round(height * (0.5 + amplitude / 2)),
      toX: x,
      toY: Math.round(height * (0.5 - amplitude / 2)),
    }]);
    try {
      await driver.waitUntil(
        async () => fingerprint(await driver.getPageSource()) !== before,
        {
          timeout: 4_000,
          interval: 300,
          timeoutMsg: 'Reels fingerprint did not change',
        },
      );
      return true;
    } catch {
      // Retry once with the larger vector.
    }
  }
  return false;
}

async function screenshot(driver, step, id) {
  eventSequence += 1;
  const filePath = path.join(
    screenshotsDirectory,
    `${step}_${runId}_${id}_${String(eventSequence).padStart(3, '0')}.png`,
  );
  await driver.saveScreenshot(filePath);
  artifacts.push(filePath);
  return filePath;
}

function detectAd(source) {
  const text = [...source.matchAll(
    /<(?:XCUIElementTypeStaticText|XCUIElementTypeButton)[^>]*(?:name|label|value)="([^"]+)"[^>]*>/gu,
  )]
    .map(match => (match[1] ?? '').toLocaleLowerCase())
    .join('\n');
  return ['sponsored', 'реклама', 'shop now', 'подробнее']
    .filter(marker => text.includes(marker));
}

function fingerprint(source) {
  const marker = 'name="sundial-viewer-video-cell"';
  const markerIndex = source.indexOf(marker);
  const start = source.lastIndexOf('<XCUIElementTypeCell', markerIndex);
  const end = source.indexOf('</XCUIElementTypeCell>', markerIndex);
  const relevant = start >= 0 && end > start
    ? source.slice(start, end + '</XCUIElementTypeCell>'.length)
    : source;
  return createHash('sha256')
    .update(relevant.replace(/\s+(?:x|y|width|height|index)="[^"]*"/gu, ''))
    .digest('hex');
}

function emit(message) {
  const event = { timestamp: new Date().toISOString(), message };
  events.push(event);
  console.log(`[longevity] ${event.timestamp} ${message}`);
}
