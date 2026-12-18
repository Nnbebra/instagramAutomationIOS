import { readFile } from 'node:fs/promises';
import { verifyPublishActionWithVision } from '../src/main/vision-publish-verifier.js';
import type { ScenarioContext } from '../src/main/scenarios/context.js';

async function main() {
  const imagePath = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/live_test_2_profile.png';
  const image = await readFile(imagePath);
  const base64 = image.toString('base64');

  const xml = `
    <XCUIElementTypeApplication>
      <XCUIElementTypeNavigationBar name="softdreamer68">
        <XCUIElementTypeButton name="profile-add-button" label="Нажмите, чтобы открыть меню создания"/>
        <XCUIElementTypeButton name="user-switch-title-button" label="softdreamer68"/>
        <XCUIElementTypeButton name="profile-app-switch-button" label="Переключиться на приложение Threads"/>
        <XCUIElementTypeButton name="profile-more-button" label="Нажмите, чтобы открыть настройки и действия"/>
      </XCUIElementTypeNavigationBar>
      <XCUIElementTypeCollectionView>
        <XCUIElementTypeButton name="Редактировать" label="Редактировать"/>
        <XCUIElementTypeButton name="Поделиться профилем" label="Поделиться профилем"/>
        <XCUIElementTypeCell name="profile-tab" label="Вкладка профиля"/>
        <XCUIElementTypeCell name="reels-grid-view" label="Сетка Reels"/>
      </XCUIElementTypeCollectionView>
    </XCUIElementTypeApplication>
  `;

  const mockContext = {
    driver: {
      takeScreenshot: async () => base64,
      getPageSource: async () => xml,
    },
    log: (level: string, msg: string) => console.log(`[${level.toUpperCase()}]`, msg),
  } as unknown as ScenarioContext;

  console.log('--- TESTING PROFILE CONFIRMATION VISION ---');
  const result = await verifyPublishActionWithVision(mockContext, 'profile_confirmed', base64);
  console.log('RESULT:', JSON.stringify(result, null, 2));

  if (!result.verified) {
    console.error('FAILED: Profile was not verified!');
    process.exit(1);
  }
  console.log('SUCCESS: Profile verified with provider:', result.provider, 'confidence:', result.confidence);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
