import { remote } from 'webdriverio';
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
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
      'appium:newCommandTimeout': 180,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();
    console.log('Window size:', width, height);

    await driver.activateApp('com.burbn.instagram');
    await sleep(2500);

    // Profile tab
    console.log('Tapping Profile tab...');
    await driver.performActions([{
      type: 'pointer', id: 'tab_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.96) },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Top + button
    console.log('Tapping top + button at (28, 58)...');
    await driver.performActions([{
      type: 'pointer', id: 'top_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 28, y: 58 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Row 3: Публикация at y = 523
    console.log('Tapping Публикация at (207, 523)...');
    await driver.performActions([{
      type: 'pointer', id: 'row_pub', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 523 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // First video thumb at (70, 250)
    console.log('Selecting video thumb at (70, 250)...');
    await driver.performActions([{
      type: 'pointer', id: 'thumb', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 70, y: 250 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Далее at (370, 35)
    console.log('Tapping Далее at (370, 35)...');
    await driver.performActions([{
      type: 'pointer', id: 'dalee', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 370, y: 35 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(3500);

    // Dismiss any modal by tapping top backdrop
    await driver.performActions([{
      type: 'pointer', id: 'dismiss', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 200, y: 100 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // Text tool at (295, 55) or ~add-text-toolbar-button
    console.log('Opening text tool...');
    const tt = await driver.$('~add-text-toolbar-button').catch(() => null);
    if (tt && await tt.isDisplayed().catch(() => false)) {
      await tt.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tt_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 55 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);

    // Type Brutal
    console.log('Typing Brutal...');
    await driver.keys('Brutal'.split(''));
    await sleep(1500);

    // Font Classic
    console.log('Selecting Classic font...');
    const cf = await driver.$('~Classic').catch(() => null);
    if (cf && await cf.isDisplayed().catch(() => false)) {
      await cf.click();
    } else {
      // Classic slot at (92, 375)
      await driver.performActions([{
        type: 'pointer', id: 'font_slot', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 92, y: 375 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(1500);

    // Save state before badge
    let s = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_badge_0_none.png', Buffer.from(s, 'base64'));
    console.log('Saved probe_badge_0_none.png');

    // Tap Slot 5 (badge) at (315, 375)
    console.log('Tap Slot 5 (badge) once...');
    await driver.performActions([{
      type: 'pointer', id: 'b1', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 315, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    s = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_badge_1_tap.png', Buffer.from(s, 'base64'));
    console.log('Saved probe_badge_1_tap.png');

    // Tap Slot 5 a 2nd time!
    console.log('Tap Slot 5 (badge) 2nd time...');
    await driver.performActions([{
      type: 'pointer', id: 'b2', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 315, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    s = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_badge_2_tap.png', Buffer.from(s, 'base64'));
    console.log('Saved probe_badge_2_tap.png');

    // Tap Slot 5 a 3rd time!
    console.log('Tap Slot 5 (badge) 3rd time...');
    await driver.performActions([{
      type: 'pointer', id: 'b3', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 315, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    s = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_badge_3_tap.png', Buffer.from(s, 'base64'));
    console.log('Saved probe_badge_3_tap.png');

    console.log('All 3 badge taps saved!');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch((e) => console.error(e.message));
