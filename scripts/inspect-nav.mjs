import { remote } from 'webdriverio';

async function run() {
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'warn',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:noReset': true,
    },
  });

  const navBtns = await driver.$$('//XCUIElementTypeNavigationBar//XCUIElementTypeButton');
  console.log(`Found ${navBtns.length} buttons in NavigationBar:`);
  for (const b of navBtns) {
    const name = await b.getAttribute('name');
    const label = await b.getAttribute('label');
    const loc = await b.getLocation();
    const sz = await b.getSize();
    console.log(`- name: "${name}", label: "${label}", loc:`, loc, 'size:', sz);
  }
  await driver.deleteSession();
}

run().catch(console.error);
