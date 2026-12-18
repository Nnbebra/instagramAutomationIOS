import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  WdaDirectClient,
  discoverDeviceAccounts,
  reconcileAccounts,
  harvestAllAccountsRecap,
  formatHarvestRecapForTelegram,
} from '../src/main/account-recap-harvester.js';
import { RecapDatabase } from '../src/main/recap-database.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { MediaHistory } from '../src/main/media-history.js';

async function runLiveTest() {
  console.log('🚀 === ЗАПУСК ЖИВОГО ТЕСТА РЕКАПА АККАУНТОВ INSTAGRAM ===\n');

  const wdaUrl = process.env.WDA_URL || (process.platform === 'win32' ? 'http://172.31.11.193:8100' : 'http://127.0.0.1:8100');
  const screenshotDir = path.resolve(process.cwd(), 'data', 'recap_live_artifacts');
  await mkdir(screenshotDir, { recursive: true });

  console.log(`🔌 Проверка WDA по адресу: ${wdaUrl}...`);
  const wda = new WdaDirectClient(wdaUrl);

  try {
    const status = await wda.request('/status', 'GET', undefined, 4000);
    console.log('✅ WDA статус получен:', status?.value?.state || 'Ready');
  } catch (err: any) {
    console.error(`❌ Не удалось связаться с WDA (${wdaUrl}):`, err.message);
    console.log('\n💡 Убедитесь, что:');
    console.log('1. Сервер/ноутбук подключён к iPhone через USB (tidevice relay 8100 8100)');
    console.log('2. Если тест идёт с ноутбука к серверу — Ethernet-кабель подключён.');
    process.exit(1);
  }

  // Session & Media stores
  const sessionPath = path.resolve(process.cwd(), 'data', 'session-state.json');
  const sessionStateStore = new SessionStateStore(sessionPath);
  await sessionStateStore.initialize();

  const mediaPath = path.resolve(process.cwd(), 'data', 'media-history.json');
  const mediaHistory = new MediaHistory(mediaPath);
  await mediaHistory.initialize();

  const recapDb = new RecapDatabase();
  await recapDb.initialize();

  // Test configured profile list (including a mock VPN swap profile to test filtering)
  const configuredProfiles = ['herangel626', 'wexblood007', 'wexbloodsoftware1'];
  const vpnSwapProfileId = 'wexbloodsoftware1'; // Marking as VPN swap account

  console.log(`\n📋 Настроенные профили в БД: ${configuredProfiles.join(', ')}`);
  console.log(`🛡 Свап-аккаунт VPN (будет пропущен): @${vpnSwapProfileId}`);

  let discrepancyTestIndex = 0;
  console.log('\n📸 Этап 1: Запуск Instagram и сверка аккаунтов на устройстве...');
  const recapData = await harvestAllAccountsRecap({
    profileIds: configuredProfiles,
    sessionStateStore,
    mediaHistory,
    recapDb,
    wdaUrl,
    vpnSwapProfileId,
    screenshotDir,
    deepInspectPlayer: true,
    onProgress: (msg, currentAccount, pct) => {
      const pctStr = pct ? ` [${pct}%]` : '';
      console.log(`[LIVE STEP${pctStr}] ${msg}`);
    },
    onDiscrepancy: async (discovered) => {
      console.log(`\n🔔 [ДИСПАТЧЕР НЕСОВПАДЕНИЙ] Обнаружен аккаунт на iPhone: @${discovered}`);
      if (discrepancyTestIndex === 0) {
        discrepancyTestIndex++;
        console.log(`   ➕ Решение: ДОБАВИТЬ @${discovered} в очередь анализа (тест ветки 'add').`);
        return 'add';
      } else {
        console.log(`   ⏭ Решение: ПРОПУСТИТЬ @${discovered} (тест ветки 'skip').`);
        return 'skip';
      }
    },
    onAccountAdded: async (acc) => {
      console.log(`   ➕ @${acc} успешно зарегистрирован в базе данных.`);
    },
  });

  console.log('\n📊 === ИТОГОВЫЙ ОТЧЁТ РЕКАПА ДЛЯ TELEGRAM ===');
  const reportHtml = formatHarvestRecapForTelegram(recapData);
  console.log(reportHtml);

  console.log(`\n📁 Все скриншоты каждого этапа сохранены в: ${screenshotDir}`);
  console.log('🎉 Живой тест рекапа успешно завершён!');
}

runLiveTest().catch((err) => {
  console.error('❌ Критическая ошибка живого теста:', err);
  process.exit(1);
});
