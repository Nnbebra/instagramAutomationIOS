import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tapPoint(driver, x, y) {
  await driver.performActions([{
    type: 'pointer', id: `tap_${Date.now()}_${Math.floor(Math.random()*1000)}`, parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 90 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

async function main() {
  const outDir = 'test-results/font-badge-discovery';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('Connecting to Appium...');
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
      'appium:newCommandTimeout': 300,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();

    // [+] button on profile (x=68, y=60)
    console.log('1. Tapping [+] button...');
    await tapPoint(driver, 68, 60);
    await sleep(2000);

    // "Публикация"
    console.log('2. Selecting "Публикация"...');
    await tapPoint(driver, Math.round(width * 0.50), 523);
    await sleep(3000);

    // Select video thumbnail
    console.log('3. Selecting video thumbnail...');
    await tapPoint(driver, 70, 250);
    await sleep(1500);

    // Tap "Далее"
    console.log('4. Tapping "Далее"...');
    await tapPoint(driver, Math.round(width * 0.90), 35);
    await sleep(3500);

    // Dismiss tooltip
    await tapPoint(driver, Math.round(width * 0.50), Math.round(height * 0.15));
    await sleep(1000);

    // Open text tool
    console.log('5. Opening Text tool...');
    await tapPoint(driver, 295, 55);
    await sleep(2500);

    // Type "Brutal"
    console.log('6. Typing "Brutal"...');
    const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1').catch(() => null);
    if (textInput && (await textInput.isDisplayed().catch(() => false))) {
      await textInput.clearValue().catch(() => {});
      await textInput.setValue('Brutal').catch(() => {});
    } else {
      await driver.keys('Brutal'.split(''));
    }
    await sleep(1500);

    // In the toolbar:
    // Slot 1 (x=63, y=474): Font selector or keyboard
    // Slot 2 (x=160, y=474): Color wheel
    // Slot 3 (x=253, y=474): Alignment
    // Slot 4 (x=346, y=474): Outline / highlight [A]

    // Let's test tapping the Color Wheel (Slot 2) at (160, 474)!
    console.log('7. Testing Color Palette...');
    await tapPoint(driver, 160, 474);
    await sleep(1500);

    let shot = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '01_color_wheel_tapped.png'), Buffer.from(shot, 'base64'));

    let xml = await driver.getPageSource();
    fs.writeFileSync(path.join(outDir, '01_color_palette.xml'), xml);

    // Now tap white or black color swatch, or check available colors
    // In Instagram color palette: white is at left, black is next to it
    console.log('8. Tapping White swatch...');
    // Swatches are in a row: usually around y=423 pt
    await tapPoint(driver, 35, 423);
    await sleep(1000);

    // Tap [A] button at (346, 474)
    console.log('9. Tapping [A] button...');
    await tapPoint(driver, 346, 474);
    await sleep(1000);

    shot = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '02_white_color_badge.png'), Buffer.from(shot, 'base64'));

    // Tap Black swatch (slot 2 in swatches row, x=65, y=423)
    console.log('10. Tapping Black swatch...');
    await tapPoint(driver, 65, 423);
    await sleep(1000);

    shot = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '03_black_color_badge.png'), Buffer.from(shot, 'base64'));

    // Tap [A] again
    await tapPoint(driver, 346, 474);
    await sleep(1000);

    shot = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '04_black_color_badge_tap2.png'), Buffer.from(shot, 'base64'));

    // Tap Font button (Slot 1: x=63, y=474) to re-open font carousel
    console.log('11. Opening Font carousel...');
    await tapPoint(driver, 63, 474);
    await sleep(1500);

    shot = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '05_font_carousel.png'), Buffer.from(shot, 'base64'));

    // Tap Done
    await tapPoint(driver, Math.round(width * 0.90), 35);
    await sleep(1500);

    // Discard draft
    await tapPoint(driver, 25, 55);
    await sleep(1200);
    const discardBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Сброс" OR label CONTAINS[c] "Сброс" OR name CONTAINS[c] "Discard" OR label CONTAINS[c] "Discard") AND visible == 1').catch(() => null);
    if (discardBtn && (await discardBtn.isDisplayed().catch(() => false))) {
      await discardBtn.click();
      await sleep(1000);
    }

    console.log('=== DISCOVERY TEST COMPLETE ===');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
