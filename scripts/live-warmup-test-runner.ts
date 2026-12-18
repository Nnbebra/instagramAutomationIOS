import { remote } from 'webdriverio';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { WarmupDirector, createInitialDirectorState } from '../src/main/warmup/warmup-director.js';
import { getDeviceProfile } from '../src/main/device-profile.js';
import { AppiumService } from '../src/main/appium-service.js';
import type { ScenarioContext } from '../src/main/scenarios/context.js';
import { attachDriverOptimizations } from '../src/main/scenarios/context.js';
import { normalizeRunConfig } from '../src/main/config.js';
import { localDateKey } from '../src/main/daily-schedule.js';
import { randomUUID } from 'node:crypto';

async function main() {
  console.log('===============================================================');
  console.log('🚀 ЗАПУСК БОЕВОГО ЖИВОГО ТЕСТА ПРОГРЕВА НА IPHONE 7 PLUS');
  console.log('===============================================================');

  const projectRoot = path.resolve(process.cwd());
  const artifactsDir = path.join(projectRoot, 'artifacts', `live-warmup-${Date.now()}`);
  if (!existsSync(artifactsDir)) {
    mkdirSync(artifactsDir, { recursive: true });
  }

  const logEntries: Array<{ timestamp: string; level: string; message: string }> = [];
  const log = (level: 'info' | 'warn' | 'error', msg: string) => {
    const time = new Date().toISOString().substring(11, 19);
    const prefix = level === 'error' ? '❌' : level === 'warn' ? '⚠️' : 'ℹ️';
    console.log(`[${time}] ${prefix} ${msg}`);
    logEntries.push({ timestamp: new Date().toISOString(), level, message: msg });
  };

  // 1. Ensure Appium is running
  log('info', 'Проверка и запуск Appium сервера...');
  const appium = new AppiumService(projectRoot);
  await appium.ensureRunning();

  // 2. Connect to WDA & device
  log('info', 'Подключение WebdriverIO к iPhone 7 Plus (WDA: http://127.0.0.1:8100)...');
  const profile = getDeviceProfile('iphone-7-plus');

  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': profile.appiumDeviceName || 'iPhone 7 Plus',
      'appium:platformVersion': profile.defaultIosVersion || '15.8.5',
      'appium:udid': profile.defaultUdid,
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    } as any,
  });
  attachDriverOptimizations(driver);

  log('info', '✅ Сессия Appium/WDA успешно создана!');

  try {
    // 3. Take initial screenshot
    let screenshotIndex = 1;
    const captureScreen = async (label: string) => {
      const idx = String(screenshotIndex++).padStart(2, '0');
      const filename = `${idx}-${label.replace(/[^a-zA-Z0-9_-]/gu, '_')}.png`;
      const fullPath = path.join(artifactsDir, filename);
      try {
        const b64 = await driver.takeScreenshot();
        await fs.writeFile(fullPath, Buffer.from(b64, 'base64'));
        log('info', `📸 Скриншот сохранён: ${filename} (${label})`);
      } catch (err) {
        log('warn', `Не удалось сделать скриншот: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    await captureScreen('initial-home-screen');

    // 4. Activate Instagram
    log('info', 'Активация Instagram (com.burbn.instagram)...');
    try {
      await (driver as any).execute('mobile: launchApp', { bundleId: 'com.burbn.instagram' });
    } catch {
      await (driver as any).activateApp?.('com.burbn.instagram');
    }
    await new Promise((r) => setTimeout(r, 4000));
    await captureScreen('instagram-opened');

    // 5. Build Scenario Context
    const profileId = 'wexbloodsoftware1';
    const rawConfig = normalizeRunConfig({
      scenario: 'instagram-feed',
      operationMode: 'pure-warmup',
      activeProfileId: profileId,
      cycles: 6,
      enableLiveInteractions: true,
      clickProbability: 0.35,
      warmupBehavior: {
        directorEnabled: true,
        homeScrollRatio: 0.20,
        storiesRatio: 0.15,
        exploreRatio: 0.15,
        reelsRatio: 0.45,
        searchProbeCooldownSec: 180,
        enableCurvedSwipes: true,
      },
    });

    const recordedActions: any[] = [];
    const mockSessionStore = {
      getActive: () => null,
      get: () => null,
      setActiveProfileId: () => {},
      setAssignedVpnServer: async () => ({} as any),
      getPrioritizedProfileIds: (ids: string[]) => ids,
      ensure: async () => ({} as any),
      update: async () => ({} as any),
      recordAction: async (prof: string, act: any, tgt?: any) => {
        log('info', `📝 [Action Recorded] @${prof} -> ${act} ${tgt ? `(${tgt})` : ''}`);
        recordedActions.push({ profile: prof, action: act, target: tgt });
        return {} as any;
      },
      recordContentTier: async (prof: string, tier: string) => {
        log('info', `🎯 [CS2 Niche Tier] @${prof} -> Tier: ${tier}`);
        return {} as any;
      },
    };

    const abortController = new AbortController();
    const scenarioContext: ScenarioContext = {
      driver,
      config: rawConfig,
      runId: randomUUID(),
      screenshotsDirectory: artifactsDir,
      signal: abortController.signal,
      random: Math.random,
      log: (level, msg) => log(level, `[Director] ${msg}`),
      profileId,
      targetProfileId: profileId,
      sessionStateStore: mockSessionStore as any,
    };

    // 6. Initialize WarmupDirector with native episode hooks (W6)
    const targetWarmupSeconds = 180; // 3 minutes live slice
    const directorState = createInitialDirectorState(profileId, targetWarmupSeconds);

    const director = new WarmupDirector({
      onEpisodeStart: async (kind) => {
        await captureScreen(`before-episode-${kind}`);
      },
      onEpisodeEnd: async (kind, res) => {
        await captureScreen(`after-episode-${kind}-${res.exitReason}`);
      },
    });

    log('info', `Запуск WarmupDirector для @${profileId} на ${targetWarmupSeconds} сек...`);
    const sliceStartTime = Date.now();

    const steps = await director.runSlice(scenarioContext, directorState, targetWarmupSeconds);
    const totalElapsedSec = Math.round((Date.now() - sliceStartTime) / 1000);

    log('info', `===============================================================`);
    log('info', `🎉 ПРОГРЕВ ЗАВЕРШЁН! Выполнено шагов: ${steps}, затрачено: ${totalElapsedSec}с`);
    log('info', `Всего эпизодов выполнено: ${directorState.episodeHistory.length}`);
    for (const ep of directorState.episodeHistory) {
      log('info', `  • [${ep.kind}] ${ep.durationSec}с, видео: ${ep.videosCount}`);
    }
    log('info', `Накоплено прогрева: ${directorState.accumulatedWarmupSec}с / ${directorState.targetWarmupSec}с`);
    log('info', `Осмотрено профилей авторов: ${directorState.profilesInspectedCount}`);
    log('info', `Просмотрено историй: ${directorState.storiesWatchedCount}`);
    log('info', `Усталость от действий: ${directorState.actionFatigueCounter}`);
    log('info', `===============================================================`);

    // Final screenshot
    await captureScreen('final-state');

    // 7. Save full report artifact
    const reportMd = [
      `# Отчёт о боевом тестировании Warmup Director`,
      ``,
      `- **Дата/время:** ${new Date().toISOString()}`,
      `- **Устройство:** iPhone 7 Plus (iOS 15.8.5, WDA root через TrollStore)`,
      `- **Аккаунт:** @${profileId}`,
      `- **Затраченное время:** ${totalElapsedSec} сек (${Math.round(totalElapsedSec / 60)} мин)`,
      `- **Выполнено шагов автоматизации:** ${steps}`,
      `- **Поверхностей/эпизодов сменено:** ${directorState.episodeHistory.length}`,
      ``,
      `## История выполненных эпизодов`,
      `| # | Тип эпизода | Длительность (с) | Просмотрено контента |`,
      `|---|---|---|---|`,
      ...directorState.episodeHistory.map((ep, i) => `| ${i + 1} | \`${ep.kind}\` | ${ep.durationSec}с | ${ep.videosCount} |`),
      ``,
      `## Метрики сессии`,
      `- **Осмотрено историй (Stories):** ${directorState.storiesWatchedCount}`,
      `- **Углубленных осмотров профилей (Profile Surf):** ${directorState.profilesInspectedCount}`,
      `- **Индекс усталости от действий:** ${directorState.actionFatigueCounter}`,
      `- **Финальная поверхность:** \`${directorState.currentSurface}\``,
      ``,
      `## Сохранённые скриншоты`,
      `Все скриншоты сохранены в папке: \`${artifactsDir}\``,
      ``,
      `## Логи сессии`,
      '```text',
      ...logEntries.map(e => `[${e.timestamp.substring(11, 19)}] ${e.level.toUpperCase()}: ${e.message}`),
      '```',
    ].join('\n');

    await fs.writeFile(path.join(artifactsDir, 'WARMUP_REPORT.md'), reportMd, 'utf8');
    log('info', `Отчёт сохранён: ${path.join(artifactsDir, 'WARMUP_REPORT.md')}`);

  } finally {
    log('info', 'Закрытие сессии Appium...');
    try {
      await driver.deleteSession();
    } catch {}
  }
}

main().catch((err) => {
  console.error('Критическая ошибка живого теста:', err);
  process.exit(1);
});
