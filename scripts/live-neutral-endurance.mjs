import { createHash } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

if (process.env.LIVE_NEUTRAL_TEST !== 'YES') {
  throw new Error('Set LIVE_NEUTRAL_TEST=YES to authorize the neutral physical UI run');
}

const startedAt = Date.now();
const timestamp = new Date().toISOString().replace(/[:.]/gu, '-');
const artifactsDirectory = path.resolve('test-results', `live-run-${timestamp}`);
const tracePath = path.join(artifactsDirectory, 'wda-actions.log');
await mkdir(artifactsDirectory, { recursive: true });

async function trace(message) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  await appendFile(tracePath, `${line}\n`, 'utf8');
}

const driver = await remote({
  hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'warn', connectionRetryTimeout: 120_000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus',
    'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:wdaRemotePort': 8100,
    'appium:noReset': true,
    'appium:newCommandTimeout': 240,
  },
});

async function screenshot(fileName) {
  const target = path.join(artifactsDirectory, fileName);
  await writeFile(target, Buffer.from(await driver.takeScreenshot(), 'base64'));
  await trace(`SCREENSHOT ${target}`);
}

async function visible(selectors, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  do {
    for (const selector of selectors) {
      try {
        const element = await driver.$(selector);
        if (await element.isExisting() && await element.isDisplayed()) return { selector, element };
      } catch { /* Accessibility tree may be rebuilding. */ }
    }
    await driver.pause(250);
  } while (Date.now() < deadline);
  return null;
}

async function tap(selectors, description) {
  const match = await visible(selectors);
  if (!match) throw new Error(`${description} was not visible: ${selectors.join(' | ')}`);
  const [location, size] = await Promise.all([match.element.getLocation(), match.element.getSize()]);
  await trace(`TAP ${description} selector=${match.selector} rect=${location.x},${location.y},${size.width}x${size.height}`);
  await match.element.click();
  await trace(`TAP COMPLETED ${description}`);
  return match;
}

async function swipeUp(description) {
  const { width, height } = await driver.getWindowSize();
  const fromX = Math.round(width * 0.51);
  const toX = Math.round(width * 0.48);
  const fromY = Math.round(height * 0.85);
  const toY = Math.round(height * 0.15);
  const duration = 320;
  const before = fingerprint(await driver.getPageSource());
  await trace(`PERFORM_ACTIONS ${description} from=(${fromX},${fromY}) to=(${toX},${toY}) duration=${duration}ms`);
  await driver.performActions([{
    type: 'pointer', id: 'neutral-finger', parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 80 },
      { type: 'pointerMove', duration, x: toX, y: toY },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await driver.pause(1_200);
  const after = fingerprint(await driver.getPageSource());
  await trace(`PERFORM_ACTIONS COMPLETED ${description} xmlChanged=${after !== before}`);
  if (after === before) throw new Error(`${description}: XML fingerprint did not change`);
}

async function enterReels() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await visible(['~reels-tab'], 1_000)) break;
    const back = await visible([
      '~back-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Назад" AND visible == 1',
    ], 1_000);
    if (!back) break;
    await trace(`TAP nested back selector=${back.selector}`);
    await back.element.click();
    await driver.pause(750);
  }
  await tap(['~reels-tab'], 'Reels tab');
  const player = await visible([
    '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "like-button" OR name == "comment-button") AND visible == 1',
  ], 12_000);
  if (!player) throw new Error('Reels player did not become visible');
}

async function searchCs2() {
  await tap(['~explore-tab'], 'Search/Explore tab');
  const entry = await visible([
    '~explore-search-input',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "search" OR label == "Поиск") AND visible == 1',
    '-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1',
  ]);
  if (!entry) throw new Error('Search entry was not visible');
  await trace(`TAP search entry selector=${entry.selector}`);
  await entry.element.click();
  await driver.pause(1_500);
  // The search screen rebuilds after focus, so element references go stale.
  // Tap the field by coordinates (proven pattern from do-live-cs2-search-now.mjs),
  // then re-query fresh and type with a trailing newline to submit.
  const { width: screenW } = await driver.getWindowSize();
  await trace('PERFORM_ACTIONS tap search field by coordinates (top area)');
  await driver.performActions([{
    type: 'pointer', id: 'search-field-tap', parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(screenW * 0.4), y: 60 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await driver.pause(1_500);
  let typed = false;
  for (let attempt = 0; attempt < 4 && !typed; attempt += 1) {
    try {
      const activeField = await driver.$('-ios predicate string:type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField"');
      if (await activeField.isDisplayed()) {
        await trace(`KEYS setValue attempt ${attempt + 1} text="CS2\\n"`);
        await activeField.setValue('CS2\n');
        typed = true;
      }
    } catch (error) {
      await trace(`WARN setValue attempt ${attempt + 1} failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      await driver.pause(1_000);
    }
  }
  if (!typed) {
    await trace('KEYS fallback driver.keys sequence');
    await driver.keys(['C', 'S', '2', '\n']);
  }
  await trace('KEYS COMPLETED text="CS2"');
  await driver.pause(1_500);
  await screenshot('01_search_query.png');
  const firstResult = await visible([
    '-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]',
    '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][1]',
  ], 5_000);
  if (firstResult) {
    await trace(`TAP first search result selector=${firstResult.selector}`);
    await firstResult.element.click();
    await trace('TAP COMPLETED first search result');
    await driver.pause(2_000);
    await tap([
      '~back-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Назад" AND visible == 1',
    ], 'Back from search result');
    await driver.pause(1_000);
  } else {
    await trace('SEARCH RESULT no safe visible result cell; selection skipped');
  }
}

async function exerciseComments() {
  await tap([
    '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`(name == "comment-button" OR name == "ufi-comment-button") AND visible == 1`]',
    '~comment-button',
    '~ufi-comment-button',
  ], 'Comments');
  await driver.pause(1_000);
  await screenshot('04_comments_opened.png');
  await trace('WAIT comments open 4000ms');
  await driver.pause(4_000);
  const close = await visible([
    '-ios predicate string:type == "XCUIElementTypeButton" AND (label == "Закрыть" OR label == "Назад" OR name == "close-button") AND visible == 1',
    '~bottom_sheet_background',
  ], 3_000);
  if (close) {
    await trace(`TAP comments close selector=${close.selector}`);
    await close.element.click();
  } else {
    const { width, height } = await driver.getWindowSize();
    await trace('PERFORM_ACTIONS comments dismiss swipe-down');
    await driver.performActions([{
      type: 'pointer', id: 'comments-finger', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.28) },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 350, x: Math.round(width * 0.5), y: Math.round(height * 0.86) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
  }
  await driver.pause(1_200);
  await screenshot('05_comments_closed.png');
}

try {
  await trace(`SESSION ${driver.sessionId}`);
  await trace('ACTIVATE com.burbn.instagram');
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await enterReels();
  await swipeUp('reels swipe 1');
  await screenshot('02_reels_swipe_1.png');
  await driver.pause(25_000);
  await swipeUp('reels swipe 2');
  await screenshot('03_reels_swipe_2.png');
  await driver.pause(25_000);
  await searchCs2();
  await driver.pause(20_000);
  await enterReels();
  await exerciseComments();
  await driver.pause(20_000);
  await swipeUp('reels swipe 3');
  await screenshot('06_reels_swipe_3.png');
  const remaining = Math.max(0, 180_000 - (Date.now() - startedAt));
  await trace(`SOAK HOLD remaining=${remaining}ms`);
  if (remaining > 0) await driver.pause(remaining);
  await trace(`RUN COMPLETED durationMs=${Date.now() - startedAt}`);
} catch (error) {
  await trace(`FAILED ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  try {
    await screenshot('failure.png');
    await writeFile(path.join(artifactsDirectory, 'failure.xml'), await driver.getPageSource(), 'utf8');
  } catch { /* Preserve the original failure. */ }
  throw error;
} finally {
  await trace('DELETE SESSION');
  await driver.deleteSession();
  console.log(`Artifacts: ${artifactsDirectory}`);
}

function fingerprint(source) {
  const relevant = source.replace(/\s+(?:x|y|width|height|index)="[^"]*"/gu, '');
  return createHash('sha256').update(relevant).digest('hex');
}
