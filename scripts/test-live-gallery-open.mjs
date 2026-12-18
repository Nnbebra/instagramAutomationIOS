import { remote } from 'webdriverio';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

const ARTIFACTS_DIR = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102';

const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  path: '/',
  logLevel: 'warn',
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus',
    'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:noReset': true,
  }
});

try {
  await driver.activateApp('com.burbn.instagram');
  await new Promise(r => setTimeout(r, 1500));

  // Check if "Создать" sheet is already open
  let postCell = await driver.$('-ios predicate string:(name == "creation-post" OR label CONTAINS[c] "Публикация") AND visible == 1');
  let reelCell = await driver.$('-ios predicate string:(name == "creation-reel" OR label CONTAINS[c] "Видео Reels") AND visible == 1');

  if (!await postCell.isDisplayed().catch(() => false) && !await reelCell.isDisplayed().catch(() => false)) {
    console.log('Sheet not open, tapping top-left profile-add-button...');
    const plusBtn = await driver.$('~profile-add-button');
    if (await plusBtn.isDisplayed().catch(() => false)) {
      await plusBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'p', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 28, y: 58 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ]
      }]);
      await driver.releaseActions();
    }
    await new Promise(r => setTimeout(r, 2000));
    postCell = await driver.$('-ios predicate string:(name == "creation-post" OR label CONTAINS[c] "Публикация") AND visible == 1');
    reelCell = await driver.$('-ios predicate string:(name == "creation-reel" OR label CONTAINS[c] "Видео Reels") AND visible == 1');
  }

  console.log('Post cell displayed:', await postCell.isDisplayed().catch(() => false));
  console.log('Reel cell displayed:', await reelCell.isDisplayed().catch(() => false));

  // Let's test tapping "Публикация" (creation-post)
  if (await postCell.isDisplayed().catch(() => false)) {
    const loc = await postCell.getLocation();
    const size = await postCell.getSize();
    console.log('Clicking "Публикация" at', loc, size);
    await postCell.click();
  } else if (await reelCell.isDisplayed().catch(() => false)) {
    console.log('Clicking "Видео Reels"...');
    await reelCell.click();
  } else {
    // Tap row 3 coordinate at 71.5% height
    const { width, height } = await driver.getWindowSize();
    console.log('Tapping row 3 coordinate at 71.5% height...');
    await driver.performActions([{
      type: 'pointer', id: 'r3', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.715) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ]
    }]);
    await driver.releaseActions();
  }

  await new Promise(r => setTimeout(r, 3000));

  // Capture screenshot of what opened!
  const galBase64 = await driver.takeScreenshot();
  const targetPath = path.join(ARTIFACTS_DIR, 'live_gallery_opened_verified.png');
  await writeFile(targetPath, Buffer.from(galBase64, 'base64'));
  console.log('Saved live_gallery_opened_verified.png!');

  // Inspect elements on gallery screen
  const allButtons = await driver.$$('-ios predicate string:type == "XCUIElementTypeButton" AND visible == 1');
  console.log('--- BUTTONS ON GALLERY SCREEN ---');
  for (const b of allButtons) {
    const [name, label] = await Promise.all([
      b.getAttribute('name').catch(() => null),
      b.getAttribute('label').catch(() => null),
    ]);
    if (name || label) console.log('Btn:', { name, label });
  }

  // Check gallery cells
  const cells = await driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
  console.log(`Found ${cells.length} collection cells on gallery screen`);
  for (let i = 0; i < Math.min(5, cells.length); i++) {
    const c = cells[i];
    const [name, label] = await Promise.all([
      c.getAttribute('name').catch(() => null),
      c.getAttribute('label').catch(() => null),
    ]);
    console.log(`Cell #${i + 1}:`, { name, label });
  }
} finally {
  await driver.deleteSession();
}
