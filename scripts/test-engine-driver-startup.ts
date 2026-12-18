import { AppiumService } from '../src/main/appium-service.js';
import { WdaRelayService } from '../src/main/wda-relay-service.js';
import { remote } from 'webdriverio';

async function test() {
  console.log('1. Starting WdaRelayService...');
  const wdaRelay = new WdaRelayService();
  const wdaStatus = await wdaRelay.ensureRunning();
  console.log('WDA status:', wdaStatus);

  console.log('2. Starting AppiumService...');
  const appRoot = process.cwd();
  const appium = new AppiumService(appRoot);
  appium.on('log', (lvl, msg) => console.log('[AppiumService]', lvl, msg));
  await appium.ensureRunning();
  console.log('Appium status:', await appium.status());

  console.log('3. Creating WebDriverIO session...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    connectionRetryTimeout: 30000,
    connectionRetryCount: 1,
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
      'appium:newCommandTimeout': 120,
    },
  });

  console.log('SUCCESS: Session created! Session ID:', driver.sessionId);
  const size = await driver.getWindowSize();
  console.log('Window size from device:', size);

  await driver.deleteSession();
  console.log('SUCCESS: Session deleted cleanly.');
  appium.stop();
  console.log('ALL TESTS PASSED!');
  process.exit(0);
}

test().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
