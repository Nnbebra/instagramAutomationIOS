import { remote } from 'webdriverio';

const wdaResponse = await fetch('http://127.0.0.1:8100/status');
const wdaStatus = await wdaResponse.json();

if (!wdaResponse.ok || wdaStatus.value?.ready !== true) {
  throw new Error(`WDA is not ready: ${JSON.stringify(wdaStatus)}`);
}

console.log(`WDA ${wdaStatus.value.build?.version ?? 'unknown'} is ready on iOS ${wdaStatus.value.os?.version ?? 'unknown'}`);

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
    'appium:newCommandTimeout': 120,
  },
});

try {
  const size = await driver.getWindowSize();
  const orientation = await driver.getOrientation();
  console.log(JSON.stringify({ sessionId: driver.sessionId, size, orientation }, null, 2));
} finally {
  await driver.deleteSession();
}
