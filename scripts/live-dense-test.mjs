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
  console.log(`[SCREENSHOT] 📸 ${name}.png (${buffer.length} bytes) — ${description}`);
  return { name, targetPath, size: buffer.length, description };
}

async function dismissSystemAlerts(driver) {
  try {
    const laterBtn = await driver.$('-ios predicate string:label CONTAINS[c] "Позже" OR name CONTAINS[c] "Позже" OR label CONTAINS[c] "Later"');
    if (await laterBtn.isExisting().catch(() => false)) {
      console.log('[System Alert] Найден алерт с кнопкой "Позже", закрываем...');
      await laterBtn.click().catch(() => {});
      await new Promise(r => setTimeout(r, 1000));
    }
    const remindLaterBtn = await driver.$('-ios predicate string:label CONTAINS[c] "Напомнить позже" OR name CONTAINS[c] "Напомнить позже"');
    if (await remindLaterBtn.isExisting().catch(() => false)) {
      console.log('[System Alert] Найден алерт "Напомнить позже", закрываем...');
      await remindLaterBtn.click().catch(() => {});
      await new Promise(r => setTimeout(r, 1000));
    }
  } catch {}
}

async function main() {
  console.log('================================================================');
  console.log('🚀 ЗАПУСК ПОЛНОГО ПЛОТНОГО ТЕСТА НА ФИЗИЧЕСКОМ IPHONE 7 PLUS');
  console.log('================================================================');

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
      'appium:newCommandTimeout': 300,
    },
  });

  const screenshots = [];

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`[Device] Разрешение экрана: ${width} x ${height} pt`);

    // Dismiss any alerts if present
    await dismissSystemAlerts(driver);

    // STEP 1: Current Instagram Feed state
    screenshots.push(await saveScreenshot(driver, 'live_dense_01_instagram_feed', 'Основная лента Instagram ("Для вас"), CS2 контент, Stories'));

    // STEP 2: Navigate to Reels Tab
    // Visual calibration: Reels is the 2nd tab (x: 30%, y: 96.5%)
    console.log('[Reels] Переход на вкладку Reels (2-я иконка слева: x=30%, y=96.5%)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'tab-reels',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.30), y: Math.round(height * 0.965) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 4000));
    screenshots.push(await saveScreenshot(driver, 'live_dense_02_reels_tab', 'Вкладка Reels открыта: полноэкранное воспроизведение короткого видео'));

    // STEP 3: Meta AI Warmup: Micro-Hold Pause (Human Inspection Behavior)
    console.log('[Meta Warmup] Выполнение органичного Micro-hold (удержание 2.5с пальцем на видео)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'micro-hold-gesture',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 2500 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 1200));
    screenshots.push(await saveScreenshot(driver, 'live_dense_03_micro_hold', 'Reels после микро-удержания (пауза/рассмотрение кадра)'));

    // STEP 4: Meta AI Warmup: Comments Inspection
    console.log('[Warmup: Comments] Открытие шторки комментариев...');
    await driver.performActions([{
      type: 'pointer',
      id: 'comment-tap',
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
    screenshots.push(await saveScreenshot(driver, 'live_dense_04_reels_comments', 'Шторка комментариев открыта (чтение пользовательских обсуждений)'));

    // Scroll comments slightly (human reading)
    console.log('[Warmup: Comments Scroll] Прокрутка комментариев вниз...');
    await driver.performActions([{
      type: 'pointer',
      id: 'scroll-comments',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.70) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 350, x: Math.round(width * 0.50), y: Math.round(height * 0.42) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 1500));
    screenshots.push(await saveScreenshot(driver, 'live_dense_05_comments_scrolled', 'Шторка комментариев после скролла'));

    // Dismiss comments
    console.log('[Comments] Закрытие комментариев (тап в верхнюю треть)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'close-comments',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.12) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2000));

    // STEP 5: Warmup: Swipe to next Reel
    console.log('[Warmup: Swipe] Свайп вверх к следующему Reel...');
    await driver.performActions([{
      type: 'pointer',
      id: 'swipe-next-reel',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.75) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 70 },
        { type: 'pointerMove', duration: 250, x: Math.round(width * 0.50), y: Math.round(height * 0.22) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3500));
    screenshots.push(await saveScreenshot(driver, 'live_dense_06_next_reel', 'Следующий Reel в ленте после органичного свайпа'));

    // STEP 6: Warmup: Share / Send Sheet
    console.log('[Warmup: Share] Нажатие кнопки "Поделиться" (сигнал виральности)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'share-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.92), y: Math.round(height * 0.77) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3000));
    screenshots.push(await saveScreenshot(driver, 'live_dense_07_share_sheet', 'Шторка "Поделиться" (кнопка копирования ссылки и отправки)'));

    // Dismiss share sheet
    console.log('[Share] Закрытие шторки "Поделиться"...');
    await driver.performActions([{
      type: 'pointer',
      id: 'close-share',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.15) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2000));

    // STEP 7: Navigate to Profile Tab (5th tab: x: 90%, y: 96.5%)
    console.log('[Profile] Переход на вкладку Профиль (5-я иконка справа: x=90%, y=96.5%)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'tab-profile',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.965) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 4000));
    screenshots.push(await saveScreenshot(driver, 'live_dense_08_profile_screen', 'Вкладка Профиль: сетка публикаций, профиль WexBloor Soft, статистика'));

    // STEP 8: Return to Reels Tab
    console.log('[Reels] Возврат на вкладку Reels...');
    await driver.performActions([{
      type: 'pointer',
      id: 'return-reels',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.30), y: Math.round(height * 0.965) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2500));
    screenshots.push(await saveScreenshot(driver, 'live_dense_09_reels_restored', 'Финальное состояние: лента Reels восстановлена, система в полной боеготовности'));

    console.log('\n================================================================');
    console.log(`🎉 ВСЕ ${screenshots.length} СКРИНШОТОВ УСПЕШНО ЗАФИКСИРОВАНЫ!`);
    console.log('================================================================\n');
  } finally {
    await driver.deleteSession().catch(() => {});
    console.log('[Appium] Сессия закрыта');
  }
}

main().catch(err => {
  console.error('ОШИБКА ТЕСТА:', err);
  process.exit(1);
});
