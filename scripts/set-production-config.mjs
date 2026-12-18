import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

async function setProductionConfig() {
  const configPath = path.join(
    process.env.APPDATA,
    'ios-rpa-test-stand',
    'data',
    'app-config.json',
  );

  let data = { runs: [], settings: null };
  try {
    const raw = await readFile(configPath, 'utf8');
    data = JSON.parse(raw);
  } catch { /* fresh */ }

  const currentSettings = data.settings || {};
  data.settings = {
    ...currentSettings,
    scenario: 'master-pipeline',
    operationMode: 'warmup-publish',
    profileMode: 'rotate-all',
    activeProfileId: 'wexblood007',
    bundleId: 'com.burbn.instagram',
    cycles: 10,
    delayMinMs: 1000,
    delayMaxMs: 3000,
    clickProbability: 0.25,
    maxAllowlistClicks: 1,
    sequentialAccountMode: true,
    sessionTimeoutMinutes: 30,
    sessionJitterSeconds: 300,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi', 'clutch', 'csgo'],
    seed: Math.floor(Date.now() / 1000),
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood676767"',
    ],
    manageAppium: true,
    mediaPath: 'video-queue/IMG_2440.MOV',
    mediaSeederBundleId: 'com.himaksim.MediaSeeder',
    mediaOpenPickerSelector: '~create',
    mediaPreviewSelector: '~share-sheet-share-button',
    useExistingPhotoLibraryMedia: true,
    enableLiveInteractions: true,
    enableShareConfirm: true,
    publishConfirmed: true,
    validationSessionSeconds: 0,
    devicePasscode: '635026',
  };

  await writeFile(configPath, JSON.stringify(data, null, 2), 'utf8');
  console.log('Successfully written production warmup-publish + rotate-all configuration:');
  console.log(JSON.stringify(data.settings, null, 2));
}

setProductionConfig().catch(console.error);
