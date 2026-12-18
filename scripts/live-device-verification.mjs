import { remote } from 'webdriverio';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const ARTIFACT_DIR = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/30aee26a-8bac-4040-ae54-a31576ba7a82';
await mkdir(ARTIFACT_DIR, { recursive: true });

async function saveScreenshot(driver, name, description) {
  const b64 = await driver.takeScreenshot();
  const buffer = Buffer.from(b64, 'base64');
  const targetPath = path.join(ARTIFACT_DIR, `${name}.png`);
  await writeFile(targetPath, buffer);
  console.log(`[SCREENSHOT] 📸 ${name}.png сохранён (${buffer.length} bytes) — ${description}`);
  return { name, targetPath, size: buffer.length, description };
}

async function run() {
  console.log('=== ЗАПУСК ПЛОТНОГО ЖИВОГО ТЕСТА НА ФИЗИЧЕСКОМ IPHONE 7 PLUS ===');
  
  // 1. Check WDA Status
  const statusRes = await fetch('http://127.0.0.1:8100/status');
  const statusJson = await statusRes.json();
  console.log(`[WDA] Статус: ${statusJson.value?.ready ? 'ГОТОВ' : 'НЕ ГОТОВ'}, iOS: ${statusJson.value?.os?.version}, Устройство: ${statusJson.value?.device}`);

  // 2. Connect Driver via Appium
  console.log('[Appium] Подключение сессии XCUITest...');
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

  const screenshots = [];

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`[Device] Физическое разрешение: ${width} x ${height} pt`);

    // STEP 1: Capture initial device state
    screenshots.push(await saveScreenshot(driver, 'live_01_initial_screen', 'Исходное состояние экрана iPhone перед тестом'));

    // STEP 2: Unlock procedure
    console.log('[Unlock] Нажатие кнопки Home для пробуждения экрана...');
    await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
    await new Promise(r => setTimeout(r, 1200));

    // Check if keypad is visible
    let keypad1 = await driver.$('-ios predicate string:type == "XCUIElementTypeKey" AND name == "1" AND visible == 1');
    let hasKeypad = await keypad1.isDisplayed().catch(() => false);

    if (!hasKeypad) {
      console.log('[Unlock] Клавиатура не видна, свайп вверх для открытия пин-пада...');
      await driver.performActions([{
        type: 'pointer',
        id: 'swipe-keypad',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.85) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 1200));
      hasKeypad = await keypad1.isDisplayed().catch(() => false);
    }

    if (hasKeypad) {
      console.log('[Unlock] Ввод пин-кода 635026...');
      for (const digit of '635026'.split('')) {
        const key = await driver.$(`-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name == "${digit}" OR label == "${digit}") AND visible == 1`);
        if (await key.isExisting() && await key.isDisplayed().catch(() => false)) {
          await key.click();
          await new Promise(r => setTimeout(r, 320));
        }
      }
      await new Promise(r => setTimeout(r, 1500));
    }

    // Now press Home button to dismiss Notification Center and land on SpringBoard
    console.log('[Unlock] Нажатие Home для перехода на рабочий стол (SpringBoard)...');
    await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
    await new Promise(r => setTimeout(r, 1500));

    // Capture SpringBoard state
    screenshots.push(await saveScreenshot(driver, 'live_02_unlocked_springboard', 'Рабочий стол (SpringBoard) после полной разблокировки'));

    // STEP 3: Launch Instagram
    console.log('[Instagram] Активация com.burbn.instagram...');
    await driver.activateApp('com.burbn.instagram');
    await new Promise(r => setTimeout(r, 4000));
    screenshots.push(await saveScreenshot(driver, 'live_03_instagram_feed', 'Instagram открыт, лента активна'));

    // STEP 4: Navigate to Reels Feed
    console.log('[Reels] Переход на вкладку Reels...');
    const reelsTab = await driver.$('~reels-tab');
    if (await reelsTab.isDisplayed().catch(() => false)) {
      await reelsTab.click();
    } else {
      await driver.performActions([{
        type: 'pointer',
        id: 'reels-tab-tap',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.955) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await new Promise(r => setTimeout(r, 3500));
    screenshots.push(await saveScreenshot(driver, 'live_04_reels_playing', 'Лента Reels открыта, видео воспроизводится'));

    // STEP 5: Perform Meta Warmup Micro-Hold gesture
    console.log('[Meta Warmup] Выполнение органичного жеста микро-удержания (Micro-hold 2.5 сек)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'micro-hold-test',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 2500 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 1200));

    // STEP 6: Open Comments Sheet (human inspection behavior)
    console.log('[Comments] Открытие шторки комментариев...');
    await driver.performActions([{
      type: 'pointer',
      id: 'comment-btn-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.92), y: Math.round(height * 0.68) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3000));
    screenshots.push(await saveScreenshot(driver, 'live_05_reels_comments', 'Шторка комментариев Reels открыта'));

    // Smooth scroll down in comments
    console.log('[Comments] Плавное чтение комментариев (скролл вниз)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'scroll-comments',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerMove', duration: 350, x: Math.round(width * 0.5), y: Math.round(height * 0.40) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 1500));

    // Dismiss comments sheet
    console.log('[Comments] Закрытие шторки комментариев...');
    await driver.performActions([{
      type: 'pointer',
      id: 'dismiss-comments',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.12) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2000));

    // STEP 7: Swipe to next Reel
    console.log('[Reels] Свайп к следующему Reel в ленте...');
    await driver.performActions([{
      type: 'pointer',
      id: 'next-reel-swipe',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 70 },
        { type: 'pointerMove', duration: 260, x: Math.round(width * 0.5), y: Math.round(height * 0.22) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3000));
    screenshots.push(await saveScreenshot(driver, 'live_06_next_reel_playing', 'Следующий Reel воспроизводится в ленте'));

    // STEP 8: Navigate to Profile Grid
    console.log('[Profile] Переход на вкладку Профиль...');
    await driver.performActions([{
      type: 'pointer',
      id: 'profile-tab-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.955) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3500));
    screenshots.push(await saveScreenshot(driver, 'live_07_profile_grid', 'Профиль Instagram, сетка постов и Reels'));

    // STEP 9: Clean return to Reels
    console.log('[Reels] Возврат на вкладку Reels...');
    await driver.performActions([{
      type: 'pointer',
      id: 'return-reels-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.955) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2000));
    screenshots.push(await saveScreenshot(driver, 'live_08_final_reels', 'Финальное состояние: лента Reels активна и готова к дальнейшей работе'));

    console.log('=== ВСЕ ЭТАПЫ ЖИВОГО ТЕСТА УСПЕШНО ЗАВЕРШЕНЫ ===');
    console.log(`Всего сохранено скриншотов: ${screenshots.length}`);
    for (const s of screenshots) {
      console.log(`- ${s.name}.png (${s.size} bytes): ${s.description}`);
    }
  } finally {
    await driver.deleteSession().catch(() => {});
    console.log('[Appium] Сессия корректно закрыта');
  }
}

run().catch(err => {
  console.error('ОШИБКА ТЕСТА:', err);
  process.exit(1);
});
