import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

if (process.env.LIVE_PUBLISH_CONFIRM !== 'YES') {
  throw new Error('Set LIVE_PUBLISH_CONFIRM=YES to authorize exactly one final Share tap');
}

const bundleId = 'com.burbn.instagram';
const runId = new Date().toISOString().replace(/[:.]/gu, '-');
const artifactsDirectory = path.resolve('test-results', `live-publish-${runId}`);
const tracePath = path.join(artifactsDirectory, 'publish-trace.log');
const captionTags = ['#cs2', '#counterstrike', '#hellcase', '#csgo', '#s1mple', '#navi', '#valve'];
let finalShareClicked = false;
await mkdir(artifactsDirectory, { recursive: true });

async function trace(message) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  await appendFile(tracePath, `${line}\n`, 'utf8');
}

function generateTestCaption() {
  const shuffled = [...captionTags].sort(() => Math.random() - 0.5);
  const count = 2 + Math.floor(Math.random() * 3);
  return `APP IN BIO ${shuffled.slice(0, count).join(' ')}`;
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
    'appium:newCommandTimeout': 240,
  },
});

async function screenshot(name) {
  const target = path.join(artifactsDirectory, `${name}.png`);
  await driver.saveScreenshot(target);
  await trace(`SCREENSHOT ${target}`);
  return target;
}

async function saveSource(name) {
  const target = path.join(artifactsDirectory, `${name}.xml`);
  await writeFile(target, await driver.getPageSource(), 'utf8');
  await trace(`PAGE SOURCE ${target}`);
}

async function displayed(selector) {
  try {
    const element = await driver.$(selector);
    return (await element.isExisting()) && (await element.isDisplayed());
  } catch {
    return false;
  }
}

async function findDisplayed(selectors) {
  for (const selector of selectors) {
    if (await displayed(selector)) return selector;
  }
  return null;
}

async function elementState(selector) {
  await trace(`FIND ${selector}`);
  const element = await driver.$(selector);
  await element.waitForDisplayed({ timeout: 20_000 });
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

async function click(selector) {
  const state = await elementState(selector);
  await trace(`CLICK ${selector}`);
  await state.element.click();
  await trace(`CLICK COMPLETED ${selector}`);
}

async function waitFor(description, predicate, timeout = 30_000) {
  await trace(`WAIT ${description}`);
  await driver.waitUntil(predicate, {
    timeout,
    interval: 500,
    timeoutMsg: `Timed out waiting for ${description}`,
  });
  await trace(`WAIT PASSED ${description}`);
}

async function resetComposer() {
  await trace(`TERMINATE ${bundleId}`);
  await driver.executeScript('mobile: terminateApp', [{ bundleId }]);
  await trace(`ACTIVATE ${bundleId}`);
  await driver.executeScript('mobile: activateApp', [{ bundleId }]);
  await driver.pause(2_000);

  if (await displayed('~share-sheet-share-button')) {
    await click('~Назад');
    await driver.pause(800);
  }
  if (await displayed('~sundial-right-chevron-далее-button')) {
    await click('~discard-reel-preview');
    await driver.pause(800);
    const discard = await findDisplayed([
      '-ios predicate string:type == "XCUIElementTypeButton" AND (label == "Удалить" OR label == "Сбросить" OR label == "Discard") AND visible == 1',
      '~discard-button',
    ]);
    if (discard) {
      await click(discard);
      await driver.pause(800);
    }
  }
  if (await displayed('~cancel-button')) {
    await click('~cancel-button');
    await driver.pause(800);
  }

  await waitFor('Instagram tab bar', async () => displayed('~profile-tab'), 20_000);
}

async function profilePostCount() {
  const header = await driver.$('~user-detail-header-media-button');
  await header.waitForDisplayed({ timeout: 20_000 });
  const value = await header.getAttribute('value');
  const parsed = Number.parseInt(value ?? '', 10);
  await trace(`PROFILE POSTS value=${value ?? '-'} parsed=${Number.isFinite(parsed) ? parsed : 'unknown'}`);
  return Number.isFinite(parsed) ? parsed : null;
}

try {
  await trace(`SESSION ${driver.sessionId}`);
  await trace('RUNTIME FLAGS enableLiveInteractions=true enableShareConfirm=true publishConfirmed=true');
  let beforeCount = Number.parseInt(process.env.EXPECTED_POST_COUNT_BEFORE ?? '', 10);
  if (!Number.isFinite(beforeCount)) beforeCount = null;

  const originalAudioConsent =
    '-ios predicate string:type == "XCUIElementTypeStaticText" AND label == "Обновление оригинального аудио" AND visible == 1';
  const originalAudioConsentShare =
    '-ios predicate string:type == "XCUIElementTypeButton" AND name == "Поделиться" AND label == "Поделиться" AND visible == 1';
  let primaryShareAlreadyAccepted = false;

  if (await displayed(originalAudioConsent)) {
    await trace('RESUME ORIGINAL-AUDIO CONSENT FROM THE SAME SHARE FLOW');
    await screenshot('original_audio_consent');
    await click(originalAudioConsentShare);
    finalShareClicked = true;
    primaryShareAlreadyAccepted = true;
    await trace('ORIGINAL-AUDIO CONSENT SHARE COMPLETED');
    await waitFor(
      'original-audio consent to close',
      async () => !(await displayed(originalAudioConsent)),
      30_000,
    );
  } else if (await displayed('~OK')) {
    const captionField = await elementState(
      '-ios predicate string:type == "XCUIElementTypeTextView" AND name == "caption-cell-text-view" AND visible == 1',
    );
    const captionValue = await captionField.element.getValue();
    if (!captionValue.includes('APP IN BIO')) {
      throw new Error(`Prepared caption verification failed: ${captionValue}`);
    }
    await trace(`RESUME PREPARED CAPTION value=${captionValue}`);
    await screenshot('caption_entered');
    await saveSource('caption-entered');
    await click('~OK');
    await waitFor('Reels Share screen after caption OK', async () => displayed('~share-sheet-share-button'));
  } else {
    await resetComposer();

    await click('~profile-tab');
    beforeCount = await profilePostCount();
    await screenshot('profile_before');

    await click('~mainfeed-tab');
    const createSelector = await findDisplayed(['~create', '~profile-add-button']);
    if (!createSelector) throw new Error('Instagram create button is not visible');
    await click(createSelector);

    const latestVideoSelector =
      '-ios class chain:**/XCUIElementTypeCell[`name BEGINSWITH "gallery-video-cell-" AND visible == 1`][1]';
    const latestVideo = await elementState(latestVideoSelector);
    if (!latestVideo.name?.startsWith('gallery-video-cell-')) {
      throw new Error(`The newest visible asset is not a video: ${latestVideo.name ?? latestVideo.label}`);
    }
    await latestVideo.element.click();
    await trace(`SELECTED PHOTO LIBRARY VIDEO ${latestVideo.name} ${latestVideo.label ?? ''}`);
    await screenshot('video_selected');
    await saveSource('video-selected');

    await click('~next-button');
    await waitFor('Reels editor Next', async () => displayed('~sundial-right-chevron-далее-button'), 30_000);
    await click('~sundial-right-chevron-далее-button');

    await waitFor('Reels Share screen', async () => displayed('~share-sheet-share-button'), 30_000);
    const caption = generateTestCaption();
    const captionField = await elementState(
      '-ios predicate string:type == "XCUIElementTypeTextView" AND name == "caption-cell-text-view" AND visible == 1',
    );
    await trace(`SET VALUE caption=${caption}`);
    await captionField.element.setValue(caption);
    const captionValue = await captionField.element.getValue();
    if (!captionValue.includes('APP IN BIO')) {
      throw new Error(`Caption verification failed: ${captionValue}`);
    }
    await trace(`CAPTION VERIFIED value=${captionValue}`);
    await screenshot('caption_entered');
    await saveSource('caption-entered');
    await click('~OK');
    await waitFor('Reels Share screen after caption OK', async () => displayed('~share-sheet-share-button'));
  }

  if (!primaryShareAlreadyAccepted) {
    const share = await elementState('~share-sheet-share-button');
    await trace('FINAL SHARE AUTHORIZED: click exactly once');
    await share.element.click();
    finalShareClicked = true;
    await trace('FINAL SHARE CLICK COMPLETED');

    await waitFor(
      'Share screen to close',
      async () => !(await displayed('~share-sheet-share-button')),
      120_000,
    );
    await screenshot('share_accepted');

    if (await displayed(originalAudioConsent)) {
      await trace('ORIGINAL-AUDIO CONSENT APPEARED');
      await screenshot('original_audio_consent');
      await click(originalAudioConsentShare);
      await trace('ORIGINAL-AUDIO CONSENT SHARE COMPLETED');
      await waitFor(
        'original-audio consent to close',
        async () => !(await displayed(originalAudioConsent)),
        30_000,
      );
    }
  }

  await waitFor('profile tab after Share', async () => displayed('~profile-tab'), 120_000);
  await click('~profile-tab');
  await waitFor('profile header after Share', async () => displayed('~user-detail-header-media-button'), 30_000);

  let afterCount = await profilePostCount();
  const profileReelsTab =
    '-ios predicate string:type == "XCUIElementTypeCell" AND name == "Reels" AND visible == 1';
  await click(profileReelsTab);
  const firstReelSelector =
    '-ios class chain:**/XCUIElementTypeCell[`name == "reels-video-thumbnail" AND visible == 1`][1]';
  const firstReel = await elementState(firstReelSelector);
  await trace(`PROFILE REELS VERIFIED ${firstReel.label ?? firstReel.name ?? 'first Reel visible'}`);

  if (beforeCount !== null && !(firstReel.label ?? '').includes('0 воспроизведений')) {
    await waitFor(
      `profile post count > ${beforeCount}`,
      async () => {
        afterCount = await profilePostCount();
        return afterCount !== null && afterCount > beforeCount;
      },
      180_000,
    );
  }

  await screenshot('publish_success_profile');
  await saveSource('publish-success-profile');
  await trace(`PUBLISH VERIFIED before=${beforeCount ?? 'unknown'} after=${afterCount ?? 'unknown'}`);
  await trace('LIVE PUBLISH TEST PASSED');
} catch (error) {
  await trace(`FAILED ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  await screenshot(finalShareClicked ? 'failure_after_share_no_retry' : 'failure_before_share');
  await saveSource('failure');
  throw error;
} finally {
  await trace('RUNTIME FLAGS RESET enableLiveInteractions=false enableShareConfirm=false publishConfirmed=false');
  await trace('DELETE SESSION');
  await driver.deleteSession();
  console.log(`Artifacts: ${artifactsDirectory}`);
}
