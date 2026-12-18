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
  const outDir = 'test-results/font-badges';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('=== TESTING FONTS & BADGES IN REELS TEXT EDITOR ===\n');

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

    console.log('1. Navigating to Instagram Reels editor...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2000);

    // Profile tab
    await tapPoint(driver, Math.round(width * 0.90), Math.round(height * 0.96));
    await sleep(1500);

    // [+] button
    await tapPoint(driver, 28, 58);
    await sleep(1500);

    // "Публикация"
    const pubCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Публикация" OR label CONTAINS[c] "Публикация") AND visible == 1').catch(() => null);
    if (pubCell && (await pubCell.isDisplayed().catch(() => false))) {
      await pubCell.click();
    } else {
      await tapPoint(driver, Math.round(width * 0.50), 523);
    }
    await sleep(2500);

    // Select first video thumbnail
    await tapPoint(driver, 70, 250);
    await sleep(1500);

    // Tap "Далее"
    const daleeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1').catch(() => null);
    if (daleeBtn && (await daleeBtn.isDisplayed().catch(() => false))) {
      await daleeBtn.click();
    } else {
      await tapPoint(driver, Math.round(width * 0.90), 35);
    }
    await sleep(3500);

    // Dismiss tooltip
    await tapPoint(driver, Math.round(width * 0.50), Math.round(height * 0.15));
    await sleep(1000);

    // Open text tool
    await tapPoint(driver, 295, 55);
    await sleep(2000);

    // Type "Brutal"
    const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1').catch(() => null);
    if (textInput && (await textInput.isDisplayed().catch(() => false))) {
      await textInput.clearValue().catch(() => {});
      await textInput.setValue('Brutal').catch(() => {});
    } else {
      await driver.keys('Brutal'.split(''));
    }
    await sleep(1500);

    const badgeX = 346;
    const badgeY = 474;

    // Test fonts:
    // Cell 0: Modern (x=126, y=423)
    // Cell 1: Classic (x=206, y=423)
    // Cell 2: Signature (x=301, y=423)
    // Cell 3: Editor (x=397, y=423)

    const fonts = [
      { name: 'Modern', x: 126, y: 423 },
      { name: 'Classic', x: 206, y: 423 },
      { name: 'Signature', x: 301, y: 423 },
      { name: 'Editor', x: 397, y: 423 },
    ];

    for (const font of fonts) {
      console.log(`\nTesting font: ${font.name}...`);
      await tapPoint(driver, font.x, font.y);
      await sleep(1000);

      // Take screenshot of font with badge off
      let shot = await driver.takeScreenshot();
      fs.writeFileSync(path.join(outDir, `${font.name}_badge_off.png`), Buffer.from(shot, 'base64'));

      // Tap [A] button once
      console.log(`  Tapping [A] badge (1)...`);
      await tapPoint(driver, badgeX, badgeY);
      await sleep(1000);
      shot = await driver.takeScreenshot();
      fs.writeFileSync(path.join(outDir, `${font.name}_badge_tap1.png`), Buffer.from(shot, 'base64'));

      // Tap [A] button twice
      console.log(`  Tapping [A] badge (2)...`);
      await tapPoint(driver, badgeX, badgeY);
      await sleep(1000);
      shot = await driver.takeScreenshot();
      fs.writeFileSync(path.join(outDir, `${font.name}_badge_tap2.png`), Buffer.from(shot, 'base64'));
    }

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

    console.log('\n=== FONT TEST COMPLETE ===\n');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
