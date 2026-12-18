import { remote } from 'webdriverio';
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:platformVersion': '15.8.5',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`Dimensions: ${width}x${height}`);

    // Tap Aa at bottom-left (x: 105, y: 635) to open text tool
    console.log('1. Tapping Aa at (105, 635)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_aa', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 105, y: 635 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    let shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/step1_text_tool.png', Buffer.from(shot, 'base64'));

    // Check if text editor is open
    // Type "Brutal"
    console.log('2. Typing "Brutal"...');
    await driver.keys('Brutal'.split(''));
    await sleep(1000);

    shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/step2_typed.png', Buffer.from(shot, 'base64'));

    // Tap font Classic at (92, 380) or tap "Classic" button
    console.log('3. Selecting Classic font...');
    const classicBtn = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name == "Classic" OR label == "Classic") AND visible == 1').catch(() => null);
    if (classicBtn && await classicBtn.isDisplayed().catch(() => false)) {
      await classicBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_classic', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 140, y: 440 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(1000);

    // Tap badge icon [[A]] at (x: 322, y: 380)
    console.log('4. Tapping badge [[A]] at (322, 380)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_badge', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 322, y: 380 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1000);

    shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/step3_badge_on.png', Buffer.from(shot, 'base64'));

    // Now tap Rainbow color circle at (x: 148, y: 380)
    console.log('5. Tapping Rainbow Color Circle at (148, 380)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_rainbow', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 148, y: 380 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/step4_palette_open.png', Buffer.from(shot, 'base64'));

    // Dump page source to see color swatch elements
    const xml = await driver.getPageSource();
    fs.writeFileSync('test-results/clean-publish-styler/step4_palette.xml', xml, 'utf8');
    console.log('Dumped step4_palette.xml');

  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
