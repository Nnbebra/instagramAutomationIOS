import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

if (process.env.LIVE_CONTROLLED_TEST !== 'YES') {
  throw new Error('Set LIVE_CONTROLLED_TEST=YES to authorize the one-account live test');
}

const bundleId = 'com.burbn.instagram';
const mediaSeederBundleId = 'com.himaksim.MediaSeeder';
const runId = new Date().toISOString().replace(/[:.]/gu, '-');
const artifactsDirectory = path.resolve('test-results', `live-controlled-${runId}`);
const tracePath = path.join(artifactsDirectory, 'interaction-trace.log');
await mkdir(artifactsDirectory, { recursive: true });

async function trace(message) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  await appendFile(tracePath, `${line}\n`, 'utf8');
}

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
    'appium:newCommandTimeout': 180,
  },
});

async function screenshot(name) {
  const target = path.join(artifactsDirectory, `${name}.png`);
  await driver.saveScreenshot(target);
  await trace(`SCREENSHOT ${target}`);
}

async function elementState(selector) {
  await trace(`FIND ${selector}`);
  const element = await driver.$(selector);
  await element.waitForDisplayed({ timeout: 10_000 });
  const [name, label, value, location, size, enabled] = await Promise.all([
    element.getAttribute('name'),
    element.getAttribute('label'),
    element.getAttribute('value'),
    element.getLocation(),
    element.getSize(),
    element.isEnabled(),
  ]);
  await trace(
    `FOUND ${selector} name=${name ?? '-'} label=${label ?? '-'} value=${value ?? '-'} enabled=${enabled} rect=${location.x},${location.y},${size.width}x${size.height}`,
  );
  if (!enabled) throw new Error(`Element is disabled: ${selector}`);
  return { element, name, label, value };
}

async function waitForState(description, predicate) {
  await trace(`WAIT ${description}`);
  await driver.waitUntil(predicate, {
    timeout: 8_000,
    interval: 250,
    timeoutMsg: `Timed out waiting for ${description}`,
  });
  await trace(`WAIT PASSED ${description}`);
}

async function closeComposerIfVisible() {
  const cancel = await driver.$('~cancel-button');
  if ((await cancel.isExisting()) && (await cancel.isDisplayed())) {
    await trace('CLEANUP click ~cancel-button');
    await cancel.click();
    await driver.pause(800);
  }
}

async function clickAndVerifyLike() {
  const before = await elementState('~like-button');
  if (before.value === '1') {
    await trace('SKIP ~like-button already active from the controlled click');
    await screenshot('like_after');
    await writeFile(
      path.join(artifactsDirectory, 'like-after.xml'),
      await driver.getPageSource(),
      'utf8',
    );
    return;
  }
  if (before.label !== 'Нравится') {
    throw new Error(`Expected an inactive like button, received: ${before.label ?? before.name}`);
  }
  await screenshot('like_before');
  await trace('CLICK ~like-button');
  await before.element.click();
  await trace('CLICK COMPLETED ~like-button');
  await waitForState('active like accessibility state', async () => {
    const active = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeButton" AND ((name == "like-button" AND value == "1") OR name == "unlike-button" OR label CONTAINS[c] "Не нравится") AND visible == 1',
    );
    return (await active.isExisting()) && (await active.isDisplayed());
  });
  await screenshot('like_after');
  await writeFile(
    path.join(artifactsDirectory, 'like-after.xml'),
    await driver.getPageSource(),
    'utf8',
  );
}

async function clickAndVerifyRepost() {
  const before = await elementState('~repost-button');
  if (before.label !== 'Сделать репост') {
    throw new Error(`Expected an inactive repost button, received: ${before.label ?? before.name}`);
  }
  await screenshot('repost_before');
  await trace('CLICK ~repost-button');
  await before.element.click();
  await trace('CLICK COMPLETED ~repost-button');
  await waitForState('active repost accessibility state or confirmation overlay', async () => {
    const active = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "repost-button" AND (value == "1" OR label CONTAINS[c] "Удалить репост") AND visible == 1',
    );
    const overlay = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeCell" AND name == "supershare-v3-cell" AND visible == 1',
    );
    return (
      ((await active.isExisting()) && (await active.isDisplayed()))
      || ((await overlay.isExisting()) && (await overlay.isDisplayed()))
    );
  });
  await screenshot('repost_after');
  await writeFile(
    path.join(artifactsDirectory, 'repost-after.xml'),
    await driver.getPageSource(),
    'utf8',
  );
}

try {
  await trace(`SESSION ${driver.sessionId}`);
  await trace(`ACTIVATE ${bundleId}`);
  await driver.executeScript('mobile: activateApp', [{ bundleId }]);
  await closeComposerIfVisible();

  const reelsTab = await elementState('~reels-tab');
  await trace('CLICK ~reels-tab');
  await reelsTab.element.click();
  await waitForState('Reels player', async () => {
    const player = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
    );
    return (await player.isExisting()) && (await player.isDisplayed());
  });

  await clickAndVerifyLike();
  await clickAndVerifyRepost();

  await trace(`EXECUTE mobile: isAppInstalled ${mediaSeederBundleId}`);
  const mediaSeederInstalled = await driver.executeScript(
    'mobile: isAppInstalled',
    [{ bundleId: mediaSeederBundleId }],
  );
  await trace(`RESULT MediaSeeder installed=${String(mediaSeederInstalled)}`);
  if (!mediaSeederInstalled) {
    await screenshot('publish_blocked_media_seeder_missing');
    await trace(
      'PUBLISH BLOCKED MediaSeeder is not installed; no queue video can be imported into Photo Library',
    );
  }

  await trace('LIVE CONTROLLED TEST COMPLETED');
} catch (error) {
  await trace(`FAILED ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  await screenshot('failure');
  await writeFile(path.join(artifactsDirectory, 'failure.xml'), await driver.getPageSource(), 'utf8');
  throw error;
} finally {
  await trace('DELETE SESSION');
  await driver.deleteSession();
  console.log(`Artifacts: ${artifactsDirectory}`);
}
