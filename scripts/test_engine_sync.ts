import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { AutomationEngine } from '../src/main/automation-engine.js';
import { AppiumService } from '../src/main/appium-service.js';
import { MediaHistory } from '../src/main/media-history.js';
import { RunStore } from '../src/main/run-store.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { loadEnduranceRuntimeConfig } from '../src/main/endurance-config.js';
import { loadGenericUiDriverConfig } from '../src/main/generic-ui-config.js';
import { loadGenericEventExecutorConfig } from '../src/main/generic-event-config.js';

async function main() {
  console.log('=== TESTING FULL AUTOMATION ENGINE SYNC ON SERVER ===');
  const projectRoot = '/home/manavoid228/traficAutomationSoftware';
  const dataDirectory = path.join(projectRoot, 'data');
  const artifactsDirectory = path.join(projectRoot, 'artifacts');
  const mediaHistoryPath = path.join(projectRoot, 'test-results', 'media-history.json');
  const screenshotsDirectory = path.join(projectRoot, 'test-results', 'screenshots');
  const sessionStatePath = path.join(dataDirectory, 'session-state.json');
  const enduranceConfigPath = path.join(projectRoot, 'runtime-config.json');

  const store = new RunStore(dataDirectory);
  await store.initialize();
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  await mediaHistory.initialize();
  const sessionStateStore = new SessionStateStore(sessionStatePath);
  await sessionStateStore.initialize();

  const enduranceConfig = await loadEnduranceRuntimeConfig(enduranceConfigPath);
  const genericUiConfig = await loadGenericUiDriverConfig(enduranceConfigPath);
  const genericEventConfig = await loadGenericEventExecutorConfig(enduranceConfigPath);
  const appium = new AppiumService(projectRoot);

  const engine = new AutomationEngine(
    store,
    appium,
    artifactsDirectory,
    screenshotsDirectory,
    mediaHistory,
    sessionStateStore,
    enduranceConfig,
    genericUiConfig,
    genericEventConfig
  );

  const res = await engine.syncDeviceAccountsWithDb('iphone-7-plus');
  console.log('Sync result:');
  console.log(JSON.stringify(res, null, 2));

  // Check app-config.json
  const configRaw = await readFile('/home/manavoid228/traficAutomationSoftware/data/app-config.json', 'utf8');
  const config = JSON.parse(configRaw);
  console.log('\n--- UPDATED APP-CONFIG.JSON ---');
  console.log('activeProfileId:', config.settings.activeProfileId);
  console.log('vpnSwapProfileId:', config.settings.vpnSwapProfileId);
  console.log('iphoneVpnSwapProfileId:', config.settings.iphoneVpnSwapProfileId);
  console.log('profileSelectors count:', config.settings.profileSelectors?.length);
  console.log('profileSelectors:\n', config.settings.profileSelectors);

  console.log('\n=== TESTING PREFLIGHT VALIDATION ===');
  const validation = await engine.validateDeviceAccountsMatchSqlDb(config.settings, 'iphone-7-plus');
  console.log('Validation result:');
  console.log(JSON.stringify(validation, null, 2));

  console.log('\n=== ALL ENGINE SYNC TESTS PASSED! ===');
}

main().catch(err => {
  console.error('ENGINE SYNC TEST FAILED:', err);
  process.exit(1);
});
