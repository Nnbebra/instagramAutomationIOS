import { remote } from 'webdriverio';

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

try {
  // Tap author
  console.log('Tapping author to open creator profile...');
  const author = await driver.$('-ios predicate string:name CONTAINS[c] "Автор" AND visible == 1');
  if (await author.isDisplayed().catch(() => false)) {
    await author.click();
    await new Promise(r => setTimeout(r, 2500));
    console.log('Navigated to creator profile!');
    const src = await driver.getPageSource();
    // Find all buttons in the navigation bar or top 200px
    const buttons = src.match(/<XCUIElementTypeButton[^>]+>/g) || [];
    console.log('Buttons on profile:\n', buttons.slice(0, 10).join('\n'));
    const navBars = src.match(/<XCUIElementTypeNavigationBar[^>]+>/g) || [];
    console.log('Navigation bars:\n', navBars.join('\n'));
  } else {
    console.log('Author element not displayed');
  }
} finally {
  await driver.deleteSession();
}
