import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const targetBundleId = 'com.burbn.instagram';
const screenshotsDirectory = path.resolve('test-results', 'screenshots');
const runId = `physical_${new Date().toISOString().replace(/[^0-9]/gu, '').slice(0, 14)}`;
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
    'appium:newCommandTimeout': 120,
  },
});

try {
  await driver.executeScript('mobile: activateApp', [{ bundleId: targetBundleId }]);
  await dismissShareSheet(driver);

  const reelsTab = await driver.$('~reels-tab');
  await reelsTab.waitForDisplayed({ timeout: 10_000 });
  await reelsTab.click();
  const player = await driver.$(
    '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
  );
  await player.waitForDisplayed({ timeout: 12_000 });

  const { width, height } = await driver.getWindowSize();
  const beforePath = path.join(screenshotsDirectory, `before_swipe_${runId}.png`);
  const afterPath = path.join(screenshotsDirectory, `after_swipe_${runId}.png`);
  await driver.saveScreenshot(beforePath);
  const beforeFingerprint = fingerprint(await driver.getPageSource());

  let result = await swipeAndVerify(driver, width, height, beforeFingerprint, 0.7, 0.32);
  await driver.saveScreenshot(afterPath);
  const artifacts = [beforePath, afterPath];

  if (!result.changed) {
    const retryId = `${runId}_retry`;
    const retryBefore = path.join(screenshotsDirectory, `before_swipe_${retryId}.png`);
    const retryAfter = path.join(screenshotsDirectory, `after_swipe_${retryId}.png`);
    await driver.saveScreenshot(retryBefore);
    result = await swipeAndVerify(driver, width, height, beforeFingerprint, 0.77, 0.3);
    await driver.saveScreenshot(retryAfter);
    artifacts.push(retryBefore, retryAfter);
  }

  console.log(JSON.stringify({
    changed: result.changed,
    attempts: result.attempts,
    vector: result.vector,
    beforeFingerprint,
    afterFingerprint: result.fingerprint,
    artifacts,
  }, null, 2));

  if (!result.changed) throw new Error('Physical Reels transition was not confirmed');
} finally {
  await driver.deleteSession();
}

async function swipeAndVerify(driver, width, height, beforeFingerprint, amplitude, duration) {
  const fromY = Math.round(height * (0.5 + amplitude / 2));
  const toY = Math.round(height * (0.5 - amplitude / 2));
  const x = Math.round(width * 0.5);
  await driver.executeScript('mobile: dragFromToForDuration', [{
    duration,
    fromX: x,
    fromY,
    toX: x,
    toY,
  }]);

  let current = beforeFingerprint;
  try {
    await driver.waitUntil(async () => {
      current = fingerprint(await driver.getPageSource());
      return current !== beforeFingerprint;
    }, {
      timeout: 4_000,
      interval: 300,
      timeoutMsg: 'Reels fingerprint did not change',
    });
  } catch {
    current = fingerprint(await driver.getPageSource());
  }

  return {
    changed: current !== beforeFingerprint,
    attempts: amplitude > 0.7 ? 2 : 1,
    fingerprint: current,
    vector: { fromX: x, fromY, toX: x, toY, duration, amplitude },
  };
}

async function dismissShareSheet(driver) {
  const close = await driver.$(
    '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1',
  );
  if (await close.isExisting() && await close.isDisplayed()) {
    await close.click();
    await driver.pause(750);
  }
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
