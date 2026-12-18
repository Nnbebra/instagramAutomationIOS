import { remote } from 'webdriverio';

const targetBundleId = 'com.burbn.instagram';

const [wdaResponse, appiumResponse] = await Promise.all([
  fetch('http://127.0.0.1:8100/status'),
  fetch('http://127.0.0.1:4723/status'),
]);
const wda = await wdaResponse.json();
const appium = await appiumResponse.json();
if (wda.value?.ready !== true) throw new Error('WDA is not ready');
if (appium.value?.ready === false || !appiumResponse.ok) throw new Error('Appium is not ready');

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
  const before = await driver.executeScript('mobile: activeAppInfo', []);
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.apple.springboard' }]);
  await waitForActiveBundle(driver, 'com.apple.springboard');
  const springboard = await driver.executeScript('mobile: activeAppInfo', []);
  await driver.executeScript('mobile: activateApp', [{ bundleId: targetBundleId }]);
  await waitForActiveBundle(driver, targetBundleId);
  const target = await driver.executeScript('mobile: activeAppInfo', []);

  if (springboard.bundleId !== 'com.apple.springboard') {
    throw new Error(`SpringBoard activation failed: ${JSON.stringify(springboard)}`);
  }
  if (target.bundleId !== targetBundleId) {
    throw new Error(`Target activation failed: ${JSON.stringify(target)}`);
  }

  console.log(JSON.stringify({
    health: {
      wda: { ready: wda.value.ready, version: wda.value.build?.version },
      appium: { ready: appium.value?.ready !== false, version: appium.value?.build?.version },
    },
    activeApp: { before, springboard, target },
  }, null, 2));
} finally {
  await driver.deleteSession();
}

async function waitForActiveBundle(driver, bundleId) {
  await driver.waitUntil(
    async () => (await driver.executeScript('mobile: activeAppInfo', [])).bundleId === bundleId,
    {
      timeout: 15_000,
      interval: 250,
      timeoutMsg: `Active application did not become ${bundleId}`,
    },
  );
}
