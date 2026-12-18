import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const bundleId = 'com.burbn.instagram';
const mode = process.env.INSTAGRAM_INSPECT_MODE ?? 'home';
const artifactsDirectory = path.resolve('test-results', `instagram-inspection-${mode}`);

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
    'appium:bundleId': bundleId,
  },
});

try {
  await driver.pause(3_000);
  const dismiss = await driver.$('~Dismiss');
  if (await dismiss.isExisting()) {
    await dismiss.click();
    await driver.pause(1_000);
  }
  const shareClose = await driver.$(
    '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1',
  );
  if (await shareClose.isExisting() && await shareClose.isDisplayed()) {
    await shareClose.click();
    await driver.pause(1_000);
  }

  if (mode === 'reels' || mode === 'reels-share-overlay') {
    const reels = await driver.$('~reels-tab');
    await reels.waitForDisplayed({ timeout: 5_000 });
    await reels.click();
    await driver.pause(2_000);
    if (mode === 'reels-share-overlay') {
      const send = await driver.$('~send-button');
      await send.waitForDisplayed({ timeout: 5_000 });
      await send.click();
      await driver.pause(1_500);
    }
  } else if (mode === 'feed') {
    const { width, height } = await driver.getWindowSize();
    await driver.executeScript('mobile: dragFromToForDuration', [{
      duration: 0.55,
      fromX: Math.round(width * 0.53),
      fromY: Math.round(height * 0.78),
      toX: Math.round(width * 0.48),
      toY: Math.round(height * 0.28),
    }]);
    await driver.pause(1_500);
  } else if (
    mode === 'profile'
    || mode === 'profile-reels'
    || mode === 'profile-reels-open'
    || mode === 'account-switcher'
  ) {
    await (await driver.$('~profile-tab')).click();
    await driver.pause(1_500);
    if (mode === 'profile-reels' || mode === 'profile-reels-open') {
      const profileReels = await driver.$(
        '-ios predicate string:type == "XCUIElementTypeCell" AND name == "Reels" AND visible == 1',
      );
      await profileReels.waitForDisplayed({ timeout: 5_000 });
      await profileReels.click();
      await driver.pause(2_000);
      if (mode === 'profile-reels-open') {
        const firstReel = await driver.$(
          '-ios class chain:**/XCUIElementTypeCell[`name == "reels-video-thumbnail" AND visible == 1`][1]',
        );
        await firstReel.waitForDisplayed({ timeout: 5_000 });
        await firstReel.click();
        await driver.pause(2_000);
      }
    } else if (mode === 'account-switcher') {
      await (await driver.$('~user-switch-title-button')).click();
      await driver.pause(1_500);
    }
  } else if (mode === 'create' || mode === 'publish-preview') {
    const sheetBackground = await driver.$('~bottom_sheet_background');
    if (await sheetBackground.isExisting()) {
      await sheetBackground.click();
      await driver.pause(750);
    }
    const existingPicker = await driver.$('~cancel-button');
    const existingEditor = await driver.$('~sundial-right-chevron-далее-button');
    const isPickerVisible = (await existingPicker.isExisting()) && (await existingPicker.isDisplayed());
    const isEditorVisible = (await existingEditor.isExisting()) && (await existingEditor.isDisplayed());
    if (!isPickerVisible && !isEditorVisible) {
      const home = await driver.$('~mainfeed-tab');
      await home.waitForDisplayed({ timeout: 5_000 });
      await home.click();
      await driver.pause(750);
      await home.click();
      await driver.pause(1_000);
      let create = await driver.$('~create');
      if (!(await create.isDisplayed())) create = await driver.$('~profile-add-button');
      await create.waitForDisplayed({ timeout: 5_000 });
      await create.click();
      await driver.pause(1_500);
    }
    if (mode === 'publish-preview') {
      const latestVideo = await driver.$(
        '-ios class chain:**/XCUIElementTypeCell[`name BEGINSWITH "gallery-video-cell-" AND visible == 1`][1]',
      );
      if ((await latestVideo.isExisting()) && (await latestVideo.isDisplayed())) {
        await latestVideo.click();
        await driver.pause(1_000);
      }

      for (let transition = 0; transition < 3; transition += 1) {
        const share = await driver.$('~share-button');
        if ((await share.isExisting()) && (await share.isDisplayed())) break;
        let next = await driver.$('~next-button');
        if (!(await next.isExisting()) || !(await next.isDisplayed())) {
          next = await driver.$('~sundial-right-chevron-далее-button');
        }
        await next.waitForDisplayed({ timeout: 20_000 });
        await next.click();
        await driver.pause(2_000);
      }
    }
  } else if (mode === 'cleanup') {
    const cancel = await driver.$('~cancel-button');
    if (await cancel.isExisting() && await cancel.isDisplayed()) {
      await cancel.click();
      await driver.pause(1_000);
    }
    const home = await driver.$('~mainfeed-tab');
    if (await home.isExisting() && await home.isDisplayed()) await home.click();
    await driver.pause(750);
  }

  const source = await driver.getPageSource();
  await mkdir(artifactsDirectory, { recursive: true });
  await writeFile(path.join(artifactsDirectory, 'page-source.xml'), source, 'utf8');
  await driver.saveScreenshot(path.join(artifactsDirectory, 'screen.png'));

  const interesting = [...source.matchAll(/<XCUIElementType(?:Button|Cell|TabBar|StaticText)[^>]+>/gu)]
    .map(match => match[0])
    .filter(line => /(?:name|label|value)="[^"]+"/u.test(line));

  console.log(`Saved ${interesting.length} named elements to ${artifactsDirectory}`);
  console.log(interesting.join('\n'));

  if (mode === 'reels-share-overlay') {
    const close = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1',
    );
    if (await close.isExisting() && await close.isDisplayed()) {
      await close.click();
      await driver.pause(750);
    }
  }
} finally {
  await driver.deleteSession();
}
