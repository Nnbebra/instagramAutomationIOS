import { remote } from 'webdriverio';
import { classifyInstagramScreen, healNavigationToReels } from '../src/main/screen-classifier.js';
import type { ScenarioContext } from '../src/main/scenarios/context.js';
import { normalizeRunConfig } from '../src/main/config.js';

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
    'appium:wdaRemotePort': 8100,
    'appium:noReset': true,
  },
});

const context: ScenarioContext = {
  driver: driver as any,
  config: normalizeRunConfig({ activeProfileId: 'test-profile' }),
  runId: `live-comment-test-${Date.now()}`,
  screenshotsDirectory: '',
  signal: new AbortController().signal,
  random: () => 0.5,
  log: (level: string, message: string) => {
    console.log(`[${level.toUpperCase()}] ${message}`);
  },
} as unknown as ScenarioContext;

try {
  console.log('1. Checking initial state...');
  const initial = await classifyInstagramScreen(driver as any);
  console.log(`Initial screen: [${initial.screen}] (${initial.detail})`);

  console.log('2. Tapping Comment Button at (x: 361, y: 369)...');
  await driver.performActions([{
    type: 'pointer',
    id: 'tap-comment',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 383, y: 391 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 80 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 2000));

  console.log('3. Classifying screen with open comments sheet...');
  const sheetClass = await classifyInstagramScreen(driver as any);
  console.log(`Screen classification: [${sheetClass.screen}] (confidence: ${Math.round(sheetClass.confidence * 100)}%, detail: ${sheetClass.detail})`);

  console.log('4. Running healNavigationToReels()...');
  const t0 = Date.now();
  const heal = await healNavigationToReels(context);
  const elapsed = Date.now() - t0;
  console.log(`\n>>> HEAL RESULT: recovered=${heal.recovered}, from=${heal.fromScreen}, attempts=${heal.attempts}, method=${heal.methodUsed}, time=${elapsed}ms`);

  console.log('5. Verifying final screen...');
  const finalCheck = await classifyInstagramScreen(driver as any);
  console.log(`Final screen state: [${finalCheck.screen}] (${finalCheck.detail})`);
} finally {
  await driver.deleteSession();
}
