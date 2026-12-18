import { remote } from 'webdriverio';

async function main() {
  console.log('[Test Reels] Connecting to Appium...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:udid': 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8101',
      'appium:noReset': true,
      'appium:newCommandTimeout': 60,
    },
  });

  try {
    console.log('[Test Reels] Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await new Promise((r) => setTimeout(r, 2000));

    // Check for reels-tab
    console.log('[Test Reels] Finding reels-tab...');
    const reelsTab = await driver.$('~reels-tab');
    if (await reelsTab.isExisting().catch(() => false)) {
      console.log('[Test Reels] Found reels-tab! Clicking...');
      await reelsTab.click();
      await new Promise((r) => setTimeout(r, 3000));
    } else {
      console.log('[Test Reels] reels-tab not found via accessibility ID, trying coordinate tap on left sidebar (x=37, y=338)...');
      await driver.performActions([{
        type: 'pointer',
        id: 'reels-sidebar-tap',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 37, y: 338 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise((r) => setTimeout(r, 3000));
    }

    const { width, height } = await driver.getWindowSize();
    console.log(`[Test Reels] Screen size: ${width}x${height}`);

    // Test Swipe Up
    console.log('[Test Reels] Performing human swipe up on Reels feed...');
    const fromX = Math.round(width * 0.52);
    const fromY = Math.round(height * 0.70);
    const toX = Math.round(width * 0.51);
    const toY = Math.round(height * 0.22);

    await driver.performActions([{
      type: 'pointer',
      id: 'reels-swipe',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 320, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    console.log('[Test Reels] ✅ Swipe executed! Watching video for 4 seconds...');
    await new Promise((r) => setTimeout(r, 4000));

    // Test Double Tap Like
    console.log('[Test Reels] Testing double-tap like on video...');
    const centerX = Math.round(width * 0.5);
    const centerY = Math.round(height * 0.45);
    await driver.performActions([{
      type: 'pointer',
      id: 'double-tap-like',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: centerX, y: centerY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerUp', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    console.log('[Test Reels] ✅ Double tap like executed! Waiting 2 seconds...');
    await new Promise((r) => setTimeout(r, 2000));

    // Test second swipe
    console.log('[Test Reels] Performing second swipe up...');
    await driver.performActions([{
      type: 'pointer',
      id: 'reels-swipe-2',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 280, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    console.log('[Test Reels] ✅ Second swipe executed successfully!');
    await new Promise((r) => setTimeout(r, 3000));
  } finally {
    console.log('[Test Reels] Cleaning up session...');
    await driver.deleteSession().catch(() => {});
    console.log('[Test Reels] Done.');
  }
}

main().catch(console.error);
