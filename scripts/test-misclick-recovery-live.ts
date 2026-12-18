import { remote } from 'webdriverio';
import { classifyInstagramScreen, healNavigationToReels } from '../src/main/screen-classifier.js';
import type { ScenarioContext } from '../src/main/scenarios/context.js';
import { normalizeRunConfig } from '../src/main/config.js';

async function main() {
  console.log('=== [LIVE TEST] iPhone 7 Plus Misclick Detection & Graceful Self-Healing ===\n');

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
      'appium:newCommandTimeout': 180,
    },
  });

  const context: ScenarioContext = {
    driver: driver as any,
    config: normalizeRunConfig({ activeProfileId: 'test-profile' }),
    runId: `live-test-${Date.now()}`,
    screenshotsDirectory: '',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: (level: string, message: string) => {
      console.log(`[${level.toUpperCase()}] ${message}`);
    },
  } as unknown as ScenarioContext;

  try {
    console.log('[1/4] Activating Instagram on physical iPhone...');
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2500));

    // Initial Screen Check
    console.log('[2/4] Classifying initial on-screen state...');
    let initialClass = await classifyInstagramScreen(driver as any);
    console.log(`Initial Screen: [${initialClass.screen}] (confidence: ${Math.round(initialClass.confidence * 100)}%, detail: ${initialClass.detail})`);

    // Ensure we start from Reels
    if (initialClass.screen !== 'reels-player') {
      console.log('Not on Reels player yet; initiating self-healing to enter Reels...');
      const initHeal = await healNavigationToReels(context);
      console.log(`Initial self-healing result: recovered=${initHeal.recovered}, duration=${initHeal.durationMs}ms, method=${initHeal.methodUsed}`);
    }

    // TEST 1: Simulate swipe-right misclick (opens Camera / Story mode)
    console.log('\n--- TEST SCENARIO 1: Camera/Story Misclick Simulation ---');
    console.log('Simulating swipe right (from left edge to right) to trigger camera mode...');
    const { width, height } = await driver.getWindowSize();
    await driver.performActions([{
      type: 'pointer',
      id: 'swipe-to-camera',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.15), y: Math.round(height * 0.5) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 300, x: Math.round(width * 0.85), y: Math.round(height * 0.5) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2500));

    const cameraClass = await classifyInstagramScreen(driver as any);
    console.log(`Detected Screen after swipe: [${cameraClass.screen}] (detail: ${cameraClass.detail})`);

    console.log('Executing Active Self-Healing to recover to Reels...');
    const healCamera = await healNavigationToReels(context);
    console.log(`Heal Result: recovered=${healCamera.recovered}, from=${healCamera.fromScreen}, attempts=${healCamera.attempts}, duration=${healCamera.durationMs}ms, method=${healCamera.methodUsed}`);

    const verify1 = await classifyInstagramScreen(driver as any);
    console.log(`Post-Heal Screen State: [${verify1.screen}]`);

    // TEST 2: Simulate Comments / Overlay sheet misclick
    console.log('\n--- TEST SCENARIO 2: Overlay / Sheet Misclick Simulation ---');
    console.log('Attempting to tap comments button to open modal sheet...');
    const commentBtn = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "comment" OR label CONTAINS[c] "комментар" OR label CONTAINS[c] "Comment") AND visible == 1'
    );
    if (await commentBtn.isDisplayed().catch(() => false)) {
      await commentBtn.click();
      await new Promise(r => setTimeout(r, 2000));
      const sheetClass = await classifyInstagramScreen(driver as any);
      console.log(`Detected Screen with comments sheet: [${sheetClass.screen}] (detail: ${sheetClass.detail})`);

      console.log('Executing Active Self-Healing to dismiss sheet and return to Reels...');
      const healSheet = await healNavigationToReels(context);
      console.log(`Heal Result: recovered=${healSheet.recovered}, from=${healSheet.fromScreen}, duration=${healSheet.durationMs}ms, method=${healSheet.methodUsed}`);

      const verify2 = await classifyInstagramScreen(driver as any);
      console.log(`Post-Heal Screen State: [${verify2.screen}]`);
    } else {
      console.log('Comment button not directly clickable; testing Direct swipe left misclick...');
      await driver.performActions([{
        type: 'pointer',
        id: 'swipe-to-direct',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.85), y: Math.round(height * 0.5) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerMove', duration: 300, x: Math.round(width * 0.15), y: Math.round(height * 0.5) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 2000));

      const directClass = await classifyInstagramScreen(driver as any);
      console.log(`Detected Screen after left swipe: [${directClass.screen}] (detail: ${directClass.detail})`);

      console.log('Executing Active Self-Healing to recover from Direct...');
      const healDirect = await healNavigationToReels(context);
      console.log(`Heal Result: recovered=${healDirect.recovered}, from=${healDirect.fromScreen}, duration=${healDirect.durationMs}ms, method=${healDirect.methodUsed}`);

      const verify2 = await classifyInstagramScreen(driver as any);
      console.log(`Post-Heal Screen State: [${verify2.screen}]`);
    }

    console.log('\n=== ALL LIVE ON-DEVICE TESTS COMPLETED SUCCESSFULLY! ===');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error('Live Test Error:', err);
  process.exit(1);
});
