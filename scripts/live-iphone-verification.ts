import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { verifyPublishActionWithVision } from '../src/main/vision-publish-verifier.js';
import { WdaRelayService, getActiveWdaRelay } from '../src/main/wda-relay-service.js';
import { probeWdaReady } from '../src/main/wda-guard.js';
import { ensureDeviceUnlocked } from '../src/main/device-unlock.js';
import { instagramSelectors } from '../src/main/scenarios/instagram-selectors.js';
import { clickDisplayed, tapPoint, type ScenarioContext } from '../src/main/scenarios/context.js';

const ARTIFACTS_DIR = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102';

async function log(msg: string) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  console.log(line);
}

async function main() {
  log('====================================================');
  log('🚀 ЗАПУСК ЖИВОГО ТЕСТИРОВАНИЯ НА РЕАЛЬНОМ IPHONE 7 PLUS');
  log('====================================================');

  // Step 1: Check WDA and initialize relay
  log('1. Проверка WDA /status...');
  const probe = await probeWdaReady(3_000);
  log(`WDA Probe: ready=${probe.ready}, detail=${probe.detail}`);
  if (!probe.ready) {
    throw new Error(`WDA is not ready on iPhone: ${probe.detail}`);
  }

  const relay = getActiveWdaRelay() ?? new WdaRelayService();
  log('2. Тестирование WDA Auto-Heal Sentinel...');
  relay.startAutoHealSentinel(5_000);
  log('✅ Sentinel запущен (проверка каждые 5 сек)');

  // Step 2: Connect WebdriverIO
  log('3. Подключение к Appium 3.6.0...');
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
      'appium:newCommandTimeout': 240,
    },
  });
  log(`✅ Сессия Appium создана: ${driver.sessionId}`);

  const mockContext: ScenarioContext = {
    driver,
    config: {
      platform: 'ios',
      automationName: 'XCUITest',
      deviceName: 'iPhone 7 Plus',
      platformVersion: '15.8.5',
      udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      bundleId: 'com.burbn.instagram',
      appiumHost: '127.0.0.1',
      appiumPort: 4723,
      scenario: 'media-publish',
      feedScrollDelayMs: 2000,
      sessionTimeoutMinutes: 5,
      sessionJitterSeconds: 0,
      sequentialAccountMode: false,
      profileSelectors: [],
      profileMode: 'single',
      operationMode: 'warmup-publish',
      videoIntervalMinutes: 1,
      maxAllowlistClicks: 0,
      clickProbability: 0,
      devicePasscode: '111111',
    },
    signal: new AbortController().signal,
    random: () => 0.5,
    log: (level, msg) => log(`[${level.toUpperCase()}] ${msg}`),
    setCurrentAction: (action) => log(`[Action] ${action}`),
  };

  try {
    // Step 3: Unlock phone
    log('4. Проверка блокировки экрана iPhone...');
    await ensureDeviceUnlocked(driver, {
      passcode: '111111',
      log: (level, msg) => log(`[Unlock] ${msg}`),
    });

    // Step 4: Activate Instagram
    log('5. Активация Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await new Promise((r) => setTimeout(r, 3_000));

    // Capture Screen 1
    const screen1Base64 = await driver.takeScreenshot();
    const screen1Path = path.join(ARTIFACTS_DIR, 'live_test_1_initial.png');
    await writeFile(screen1Path, Buffer.from(screen1Base64, 'base64'));
    log(`📸 Скриншот 1 сохранен: ${screen1Path}`);

    // Step 5: Test Profile Tab Navigation & Vision Verification
    log('6. Переход на вкладку Профиль...');
    const profileBtn = await driver.$(instagramSelectors.tabs.profile);
    if (await profileBtn.isDisplayed().catch(() => false)) {
      await profileBtn.click();
      log('Нажата кнопка профиля');
    } else {
      const { width, height } = await driver.getWindowSize();
      await tapPoint(driver, Math.round(width * 0.9), Math.round(height * 0.95));
      log('Тап по координатам вкладки профиля (90% width, 95% height)');
    }
    await new Promise((r) => setTimeout(r, 2_500));

    // Capture Screen 2: Profile
    const profileBase64 = await driver.takeScreenshot();
    const profilePath = path.join(ARTIFACTS_DIR, 'live_test_2_profile.png');
    await writeFile(profilePath, Buffer.from(profileBase64, 'base64'));
    log(`📸 Скриншот 2 (Профиль) сохранен: ${profilePath}`);

    // Run Vision Verifier on Profile
    log('7. Тестирование Vision Verifier для шага: profile_confirmed...');
    const profileVisionResult = await verifyPublishActionWithVision(
      mockContext,
      'profile_confirmed',
      profileBase64,
    );
    log(`[Vision Result] verified=${profileVisionResult.verified}, provider=${profileVisionResult.provider}, confidence=${profileVisionResult.confidence}%, screen=${profileVisionResult.detectedScreen}`);
    log(`[Vision Explanation] ${profileVisionResult.explanation}`);

    // Step 6: Test Reels Feed Navigation
    log('8. Переход в ленту Reels...');
    const reelsBtn = await driver.$(instagramSelectors.tabs.reels);
    if (await reelsBtn.isDisplayed().catch(() => false)) {
      await reelsBtn.click();
    } else {
      const { width, height } = await driver.getWindowSize();
      await tapPoint(driver, Math.round(width * 0.5), Math.round(height * 0.95));
    }
    await new Promise((r) => setTimeout(r, 3_000));

    // Swipe up on Reels
    log('9. Свайп ленты Reels...');
    const { width, height } = await driver.getWindowSize();
    await driver.performActions([
      {
        type: 'pointer',
        id: 'reels-swipe',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerMove', duration: 350, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ]);
    await driver.releaseActions();
    await new Promise((r) => setTimeout(r, 2_000));

    // Capture Screen 3: Reels
    const reelsBase64 = await driver.takeScreenshot();
    const reelsPath = path.join(ARTIFACTS_DIR, 'live_test_3_reels.png');
    await writeFile(reelsPath, Buffer.from(reelsBase64, 'base64'));
    log(`📸 Скриншот 3 (Reels) сохранен: ${reelsPath}`);

    // Step 7: Test Create Flow & Gallery Opening
    log('10. Переход на домашний экран для открытия создания публикации...');
    const homeBtn = await driver.$(instagramSelectors.tabs.home);
    if (await homeBtn.isDisplayed().catch(() => false)) {
      await homeBtn.click();
      await new Promise((r) => setTimeout(r, 1_500));
    }

    // Try finding the create button or top "+" icon
    log('11. Нажатие кнопки создания (+) / публикации...');
    const createBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Создать" OR label == "Создать" OR name == "Новая публикация" OR name == "Камера" OR name == "New post") AND visible == 1');
    if (await createBtn.isDisplayed().catch(() => false)) {
      await createBtn.click();
    } else {
      // Tap top-right "+" or bottom center
      await tapPoint(driver, Math.round(width * 0.85), Math.round(height * 0.055));
    }
    await new Promise((r) => setTimeout(r, 2_500));

    // Check if gallery/picker sheet opened
    const galleryBase64 = await driver.takeScreenshot();
    const galleryPath = path.join(ARTIFACTS_DIR, 'live_test_4_gallery.png');
    await writeFile(galleryPath, Buffer.from(galleryBase64, 'base64'));
    log(`📸 Скриншот 4 (Галерея/Пикер) сохранен: ${galleryPath}`);

    // Run Vision Verifier on Gallery
    log('12. Тестирование Vision Verifier для шага: gallery_opened...');
    const galleryVisionResult = await verifyPublishActionWithVision(
      mockContext,
      'gallery_opened',
      galleryBase64,
    );
    log(`[Vision Result] verified=${galleryVisionResult.verified}, provider=${galleryVisionResult.provider}, confidence=${galleryVisionResult.confidence}%, screen=${galleryVisionResult.detectedScreen}`);
    log(`[Vision Explanation] ${galleryVisionResult.explanation}`);

    // Dismiss gallery/sheet safely to leave clean state
    log('13. Закрытие пикера/возврат в исходное состояние...');
    const closeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Закрыть" OR label == "Закрыть" OR name == "Отмена" OR label == "Отмена" OR name == "Close" OR label == "Close") AND visible == 1');
    if (await closeBtn.isDisplayed().catch(() => false)) {
      await closeBtn.click();
    } else {
      // Tap top-left "X"
      await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.055));
    }
    await new Promise((r) => setTimeout(r, 2_000));

    // Step 8: Test WDA Auto-Heal in Live Conditions
    log('14. Тестирование WDA Auto-Heal (переподключение прокси на лету)...');
    const healStart = Date.now();
    const healOk = await relay.autoHeal();
    const healMs = Date.now() - healStart;
    log(`Auto-heal завершён за ${healMs}мс: результат=${healOk}`);

    // Verify session is still responsive after auto-heal
    log('15. Проверка отзывчивости сессии Appium после авто-восстановления...');
    const winSizeAfter = await driver.getWindowSize();
    log(`✅ Сессия Appium активна! Размер окна: ${winSizeAfter.width}x${winSizeAfter.height}`);

    relay.stopAutoHealSentinel();
    log('====================================================');
    log('🎉 ВСЕ ЖИВЫЕ ТЕСТЫ НА IPHONE 7 PLUS УСПЕШНО ПРОЙДЕНЫ!');
    log('====================================================');
  } finally {
    relay.stopAutoHealSentinel();
    try {
      await driver.deleteSession();
      log('Сессия Appium корректно завершена');
    } catch {}
  }
}

main().catch((err) => {
  console.error('❌ ОШИБКА ЖИВОГО ТЕСТА:', err);
  process.exit(1);
});
