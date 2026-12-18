import { remote } from 'webdriverio';
import { writeFile } from 'node:fs/promises';

async function inspectGallery() {
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:platformVersion': '15.8.5',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:wdaRemotePort': 8100,
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
    },
  });

  try {
    console.log('Unlocking device...');
    const isLocked = await driver.executeScript('mobile: isLocked', []);
    if (isLocked) {
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await new Promise(r => setTimeout(r, 1000));
    }

    console.log('Activating Instagram...');
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2000));

    // Tap Profile tab
    console.log('Tapping Profile tab...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting()) {
      await profileTab.click();
      await new Promise(r => setTimeout(r, 1500));
    }

    // Tap '+' Create button
    console.log('Tapping Create (+) button...');
    const createBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "creation-tab" OR name == "share-menu-button" OR name == "quick-action-creation" OR name == "navigation-bar-create-button" OR label CONTAINS[c] "Создать" OR label CONTAINS[c] "Create") AND visible == 1');
    if (await createBtn.isExisting()) {
      await createBtn.click();
      await new Promise(r => setTimeout(r, 1500));
    }

    // If "Создать" menu appears, tap "Видео Reels"
    const reelsOption = await driver.$('-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name == "Видео Reels" OR label == "Видео Reels" OR name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1');
    if (await reelsOption.isExisting()) {
      console.log('Tapping "Видео Reels"...');
      await reelsOption.click();
      await new Promise(r => setTimeout(r, 2500));
    }

    // Capture screenshot
    const screenshot = await driver.takeScreenshot();
    await writeFile('test-results/gallery-inspect.png', Buffer.from(screenshot, 'base64'));
    await writeFile('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/gallery-inspect.png', Buffer.from(screenshot, 'base64'));

    // Capture page source XML
    const pageSource = await driver.getPageSource();
    await writeFile('test-results/gallery-page-source.xml', pageSource, 'utf8');
    console.log('Saved screenshot to gallery-inspect.png and page source to gallery-page-source.xml');

    // Find all cells
    const cells = await driver.$$('//XCUIElementTypeCell');
    console.log(`Found ${cells.length} cells in gallery view:`);
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const name = await cell.getAttribute('name');
      const label = await cell.getAttribute('label');
      const visible = await cell.getAttribute('visible');
      const rect = await cell.getRect();
      console.log(`Cell [${i}]: name="${name}", label="${label}", visible=${visible}, rect=${JSON.stringify(rect)}`);
    }
  } finally {
    await driver.deleteSession();
  }
}

inspectGallery().catch(console.error);
