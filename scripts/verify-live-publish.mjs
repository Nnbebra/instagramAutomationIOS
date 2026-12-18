import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { remote } from 'webdriverio';
import { runMediaPublishScenario } from '../src/main/scenarios/media-publish.js';
import { MediaHistory } from '../src/main/media-history.js';
import { AppiumService } from '../src/main/appium-service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');

async function main() {
  console.log('Ensuring Appium service is running on 127.0.0.1:4723...');
  const appium = new AppiumService(appRoot, '127.0.0.1', 4723);
  await appium.ensureRunning();
  console.log('✅ Appium service is ready.');

  console.log('Connecting to Appium with WDA capabilities...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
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
      'appium:newCommandTimeout': 300,
    },
    logLevel: 'error',
  });
  console.log('✅ Appium session established.');

  const mediaHistory = new MediaHistory(path.join(appRoot, 'media-history.json'));
  await mediaHistory.initialize();

  const context = {
    driver,
    config: {
      bundleId: 'com.burbn.instagram',
      activeProfileId: 'ezekiel56335',
      operationMode: 'publish',
      useExistingPhotoLibraryMedia: true,
      enableShareConfirm: false, // Dry run: navigates up to caption & share screen and verifies readiness
    },
    signal: new AbortController().signal,
    random: Math.random,
    mediaHistory,
    log: (level, msg) => console.log(`[${level.toUpperCase()}] ${msg}`),
  };

  try {
    console.log('Starting runMediaPublishScenario live verification...');
    const steps = await runMediaPublishScenario(context);
    console.log(`✅ SUCCESS! Scenario finished with ${steps} executed steps.`);
  } catch (err) {
    console.error('❌ Error executing publish scenario:', err);
  } finally {
    await driver.deleteSession().catch(() => {});
    appium.stop();
  }
}

main().catch(console.error);
