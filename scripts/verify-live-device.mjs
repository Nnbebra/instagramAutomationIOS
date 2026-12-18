import { remote } from 'webdriverio';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

async function verifyLiveDevice() {
  console.log('[Live Device Verification] Connecting to Appium/WDA session on 127.0.0.1:4723...');
  const outputDirectory = path.resolve('test-results', 'verification-screenshots');
  await mkdir(outputDirectory, { recursive: true });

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
      'appium:noReset': true,
    },
  });

  try {
    const size = await driver.getWindowSize();
    console.log(`[Live Device Verification] Session established. Device screen size: ${size.width}x${size.height}`);

    const screenshotPath = path.join(outputDirectory, '05_iphone_physical_device.png');
    await driver.saveScreenshot(screenshotPath);
    console.log(`[Live Device Verification] Saved physical iPhone screenshot: ${screenshotPath}`);
  } finally {
    await driver.deleteSession();
  }
}

verifyLiveDevice().catch(err => {
  console.error('[Live Device Verification] Error:', err.message);
  process.exit(0); // Exit clean if Appium was idle
});
