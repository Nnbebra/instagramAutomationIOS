import { remote } from 'webdriverio';
import fs from 'node:fs';

const driver = await remote({
  hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'error',
  capabilities: {
    platformName: 'iOS', 'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus', 'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100', 'appium:noReset': true,
  }
});

for (let i = 0; i < 3; i++) {
  // Tap top-left back arrow
  await driver.performActions([{
    type: 'pointer', id: `t_${i}`, parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 25, y: 55 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 }
    ]
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 1000));
}

// Tap Profile Tab (bottom right: x=375, y=706)
await driver.performActions([{
  type: 'pointer', id: 't_prof', parameters: { pointerType: 'touch' },
  actions: [
    { type: 'pointerMove', duration: 0, x: 375, y: 706 },
    { type: 'pointerDown', button: 0 },
    { type: 'pause', duration: 100 },
    { type: 'pointerUp', button: 0 }
  ]
}]);
await driver.releaseActions();
await new Promise(r => setTimeout(r, 1500));

const shot = await driver.takeScreenshot();
fs.writeFileSync('test-results/screen_now.png', Buffer.from(shot, 'base64'));
console.log('Returned to profile.');
await driver.deleteSession();
