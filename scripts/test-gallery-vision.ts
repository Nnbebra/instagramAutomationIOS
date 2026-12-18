import { readFile } from 'node:fs/promises';
import { verifyPublishActionWithVision } from '../src/main/vision-publish-verifier.js';
import type { ScenarioContext } from '../src/main/scenarios/context.js';

async function main() {
  const imagePath = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/live_gallery_opened_verified.png';
  const image = await readFile(imagePath);
  const base64 = image.toString('base64');

  const xml = `
    <XCUIElementTypeApplication>
      <XCUIElementTypeNavigationBar name="Новая публикация">
        <XCUIElementTypeButton name="cancel-button" label="Отмена"/>
        <XCUIElementTypeButton name="next-button" label="Далее"/>
        <XCUIElementTypeButton name="Недавние" label="Недавние"/>
      </XCUIElementTypeNavigationBar>
      <XCUIElementTypeCollectionView>
        <XCUIElementTypeCell name="gallery-video-cell-1" label="Миниатюра видео, длительность видео: 0:30, ПОНЕДЕЛЬНИК, АВГУСТА 31, 2026"/>
        <XCUIElementTypeCell name="gallery-video-cell-2" label="Миниатюра видео, длительность видео: 0:25, ПОНЕДЕЛЬНИК, АВГУСТА 31, 2026"/>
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

  console.log('--- RUNNING VISION VERIFICATION ON LIVE GALLERY SCREENSHOT ---');
  const result = await verifyPublishActionWithVision(mockContext, 'gallery_opened', base64);
  console.log('RESULT:', JSON.stringify(result, null, 2));

  if (!result.verified) {
    console.error('FAILED: Gallery was not verified!');
    process.exit(1);
  }
  console.log('SUCCESS: Gallery verified with provider:', result.provider, 'confidence:', result.confidence);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
