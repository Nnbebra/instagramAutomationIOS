import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runMediaPublishScenario } from '../src/main/scenarios/media-publish.js';
import { MediaHistory } from '../src/main/media-history.js';
import { normalizeRunConfig } from '../src/main/config.js';
import { ensureDeviceUnlocked } from '../src/main/device-unlock.js';

const testResultsDir = path.resolve('test-results', 'publish-verification');
await mkdir(testResultsDir, { recursive: true });

const mediaHistory = new MediaHistory(path.resolve('test-results', 'media-history.json'));
await mediaHistory.initialize();

const PROFILE = 'wexblood67';
const FIRST_VIDEO = 'video-queue/IMG_2440.MOV';

function makeConfig(mediaPath) {
  return normalizeRunConfig({
    bundleId: 'com.burbn.instagram',
    operationMode: 'test-publish-mechanics',
    profileMode: 'single',
    activeProfileId: PROFILE,
    devicePasscode: '635026',
    enableShareConfirm: true,
    publishConfirmed: true,
    useExistingPhotoLibraryMedia: true,
    mediaPath,
  });
}

function makeContext(driver, tag) {
  return {
    driver,
    config: null,
    runId: `verify-publish-${tag}-${Date.now()}`,
    screenshotsDirectory: testResultsDir,
    signal: new AbortController().signal,
    random: Math.random,
    mediaHistory,
    log: (level, message) => console.log(`  [${level.toUpperCase()}] ${message}`),
    setStage: stage => console.log(`  [STAGE] ${stage}`),
    setCurrentAction: action => console.log(`  [ACTION] ${action}`),
  };
}

async function makeDriver() {
  return remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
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
      'appium:newCommandTimeout': 600,
    },
  });
}

const mode = process.argv[2] ?? 'publish';
const driver = await makeDriver();

try {
  if (mode === 'publish') {
    console.log('=== ПРОГОН 1: полная публикация первого видео из очереди ===');
    const context = makeContext(driver, 'run1');
    context.config = makeConfig(FIRST_VIDEO);
    await ensureDeviceUnlocked(driver, { passcode: '635026', log: (l, m) => console.log(`  [UNLOCK] ${m}`) });
    const steps = await runMediaPublishScenario(context);
    console.log(`=== ПУБЛИКАЦИЯ ЗАВЕРШЕНА: ${steps} шагов ===`);
    const published = mediaHistory.publishedPaths(PROFILE);
    console.log(`=== LEDGER @${PROFILE}: ${JSON.stringify(published)} ===`);
    const shot = await driver.takeScreenshot();
    await writeFile(path.join(testResultsDir, 'after_run1.png'), Buffer.from(shot, 'base64'));
    if (published.length === 0) {
      console.error('!!! ПРОВАЛ: ledger пуст после публикации');
      process.exitCode = 1;
    }
  } else if (mode === 'duplicate') {
    console.log('=== ПРОГОН 2: дубль-чек — конфиг указывает на УЖЕ ОПУБЛИКОВАННОЕ видео ===');
    const before = mediaHistory.publishedPaths(PROFILE).map(p => p.toLowerCase());
    console.log(`=== LEDGER до: ${JSON.stringify(before)} ===`);
    if (before.length === 0) {
      console.error('!!! Ledger пуст — сначала запусти режим publish');
      process.exitCode = 1;
    } else {
      const context = makeContext(driver, 'run2');
      context.config = makeConfig(FIRST_VIDEO);
      await ensureDeviceUnlocked(driver, { passcode: '635026', log: (l, m) => console.log(`  [UNLOCK] ${m}`) });
      const steps = await runMediaPublishScenario(context);
      console.log(`=== ПОВТОРНАЯ ПУБЛИКАЦИЯ ЗАВЕРШЕНА: ${steps} шагов ===`);
      const after = mediaHistory.publishedPaths(PROFILE).map(p => p.toLowerCase());
      console.log(`=== LEDGER после: ${JSON.stringify(after)} ===`);
      const fresh = after.find(item => !before.includes(item));
      const reusedPublished = fresh && fresh.includes('2440');
      if (!fresh) {
        console.error('!!! ПРОВАЛ: новая публикация не зафиксирована');
        process.exitCode = 1;
      } else if (reusedPublished) {
        console.error('!!! ПРОВАЛ: опубликовано ТО ЖЕ видео, ротация не сработала');
        process.exitCode = 1;
      } else {
        console.log(`=== OK ДУБЛЬ-ЧЕК: опубликованное видео было пропущено, опубликовано новое: ${fresh} ===`);
      }
      const shot = await driver.takeScreenshot();
      await writeFile(path.join(testResultsDir, 'after_run2.png'), Buffer.from(shot, 'base64'));
    }
  }
} finally {
  try { await driver.deleteSession(); } catch {}
}
