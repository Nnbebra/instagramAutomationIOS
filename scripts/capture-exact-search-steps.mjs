import { remote } from 'webdriverio';
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';

const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
await mkdir(outputDirectory, { recursive: true });

function log(msg) {
  console.log(`[Exact Search Proof] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function main() {
  log('Connecting to Physical iPhone via Appium...');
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
      'appium:noReset': true,
    },
  });

   
  try {
    // 1. Click Search Tab (~explore-tab)
    log('Step 1: Clicking Search tab...');
    const searchTab = await driver.$('~explore-tab');
    if (await searchTab.isDisplayed()) {
      await searchTab.click();
    }
    await new Promise(r => setTimeout(r, 2000));
    const step1File = path.join(outputDirectory, 'step1_search_tab_clicked.png');
    await driver.saveScreenshot(step1File);
    log(`Saved Step 1 Screenshot -> ${step1File}`);

    // 2. Click Search Entry / Focus Field
    log('Step 2: Focusing Search Bar...');
    const searchEntry = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "search" OR label CONTAINS[c] "поиск" OR label CONTAINS[c] "Search") AND visible == 1');
    if (await searchEntry.isDisplayed()) {
      await searchEntry.click();
      await new Promise(r => setTimeout(r, 1500));
    }

    // 3. Type "CS2 highlights" in search field
    log('Step 3: Typing "CS2 highlights"...');
    const searchInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await searchInput.isDisplayed()) {
      await searchInput.setValue('CS2 highlights');
    }
    await new Promise(r => setTimeout(r, 2000));
    const step2File = path.join(outputDirectory, 'step2_search_typed_cs2.png');
    await driver.saveScreenshot(step2File);
    log(`Saved Step 2 Screenshot (Search Typed) -> ${step2File}`);

    // 4. Submit Search Query (Press Return / Search key)
    log('Step 4: Submitting Search Query (Sending Return / Tapping Search)...');
    try {
      const searchKey = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Search" OR label == "Search" OR name == "search" OR name == "Поиск" OR label == "Поиск" OR name == "Найти") AND visible == 1');
      if (await searchKey.isDisplayed()) {
        await searchKey.click();
      } else {
        await searchInput.setValue('CS2 highlights\n');
      }
    } catch {
      await searchInput.setValue('CS2 highlights\n');
    }
    await new Promise(r => setTimeout(r, 3500));
    const step3File = path.join(outputDirectory, 'step3_search_results_loaded.png');
    await driver.saveScreenshot(step3File);
    log(`Saved Step 3 Screenshot (Results Loaded) -> ${step3File}`);

    // 5. Open First Search Result Cell
    log('Step 5: Opening First CS2 Search Result Video...');
    const firstCell = await driver.$('-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]');
    if (await firstCell.isDisplayed()) {
      await firstCell.click();
    }
    await new Promise(r => setTimeout(r, 4000));
    const step4File = path.join(outputDirectory, 'step4_cs2_video_playing.png');
    await driver.saveScreenshot(step4File);
    log(`Saved Step 4 Screenshot (CS2 Video Playing) -> ${step4File}`);

    // Copy exact screenshots to artifact directory
    await copyFile(step1File, path.join(artifactDirectory, 'proof_step1_search_tab.png'));
    await copyFile(step2File, path.join(artifactDirectory, 'proof_step2_typed_cs2.png'));
    await copyFile(step3File, path.join(artifactDirectory, 'proof_step3_cs2_results.png'));
    await copyFile(step4File, path.join(artifactDirectory, 'proof_step4_cs2_video.png'));

    log('Copying screenshots to artifacts completed!');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error('[Exact Search Proof] Error:', err);
  process.exit(1);
});
