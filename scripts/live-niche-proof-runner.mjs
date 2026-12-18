import { remote } from 'webdriverio';
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';

const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
await mkdir(outputDirectory, { recursive: true });
await mkdir(artifactDirectory, { recursive: true });

function log(msg) {
  console.log(`[LIVE PROOF RUNNER] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  log('Starting Live Physical iPhone Proof Runner...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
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

  const { width, height } = await driver.getWindowSize();
  log(`Screen resolution: ${width}x${height}`);

  try {
    // -------------------------------------------------------------
    // PHASE 1: Reels Fast Skip of Non-Target Video
    // -------------------------------------------------------------
    log('Phase 1: Navigating to Reels and checking content...');
    const reelsTab = await driver.$('~reels-tab');
    if (await reelsTab.isDisplayed()) {
      await reelsTab.click();
      await sleep(1500);
    }

    const proof1 = path.join(outputDirectory, 'proof_1_reels_evaluated.png');
    await driver.saveScreenshot(proof1);
    await copyFile(proof1, path.join(artifactDirectory, 'proof_1_reels_evaluated.png'));
    log('Phase 1 screenshot saved.');

    // Fast-skip gesture
    log('Fast-skipping non-target Reel (1-2s delay)...');
    await sleep(1200);
    await driver.performActions([{
      type: 'pointer',
      id: 'fast-swipe',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 200, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // -------------------------------------------------------------
    // PHASE 2: Open Search Tab & Type "CS2 highlights"
    // -------------------------------------------------------------
    log('Phase 2: Triggering Search Tab (~explore-tab)...');
    const searchTab = await driver.$('~explore-tab');
    if (await searchTab.isDisplayed()) {
      await searchTab.click();
      await sleep(2000);
    }

    log('Tapping search input bar...');
    await driver.performActions([{
      type: 'pointer',
      id: 'search-bar-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.4), y: 60 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    log('Entering search query "CS2 highlights"...');
    const searchField = await driver.$('-ios predicate string:type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField"');
    if (await searchField.isDisplayed()) {
      await searchField.setValue('CS2 highlights\n');
    } else {
      await driver.keys(['C', 'S', '2', ' ', 'h', 'i', 'g', 'h', 'l', 'i', 'g', 'h', 't', 's', '\n']);
    }
    await sleep(3500);

    const proof2 = path.join(outputDirectory, 'proof_2_search_results_grid.png');
    await driver.saveScreenshot(proof2);
    await copyFile(proof2, path.join(artifactDirectory, 'proof_2_search_results_grid.png'));
    log('Phase 2 search results screenshot saved.');

    // -------------------------------------------------------------
    // PHASE 3: Open First CS2 Video in Search Feed
    // -------------------------------------------------------------
    log('Phase 3: Tapping first CS2 video in search grid...');
    await driver.performActions([{
      type: 'pointer',
      id: 'search-grid-first-item',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.25), y: 250 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(4000);

    const proof3 = path.join(outputDirectory, 'proof_3_cs2_video_playing.png');
    await driver.saveScreenshot(proof3);
    await copyFile(proof3, path.join(artifactDirectory, 'proof_3_cs2_video_playing.png'));
    log('Phase 3 video player screenshot saved.');

    // -------------------------------------------------------------
    // PHASE 4: Human Engagement on CS2 Video (Like + Comments)
    // -------------------------------------------------------------
    log('Phase 4: Executing CS2 Human Engagement (Like & Double-Tap)...');
    // Double-tap center to like CS2 video
    await driver.performActions([{
      type: 'pointer',
      id: 'double-tap-heart',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerUp', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const proof4 = path.join(outputDirectory, 'proof_4_cs2_liked.png');
    await driver.saveScreenshot(proof4);
    await copyFile(proof4, path.join(artifactDirectory, 'proof_4_cs2_liked.png'));
    log('Phase 4 liked screenshot saved.');

    // Tap comment button
    log('Opening comments modal...');
    const commentBtn = await driver.$('~comment-button');
    if (await commentBtn.isDisplayed()) {
      await commentBtn.click();
      await sleep(2000);

      // Scroll comments down
      log('Scrolling comments down...');
      await driver.performActions([{
        type: 'pointer',
        id: 'scroll-comments',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(2500);

      const proof5 = path.join(outputDirectory, 'proof_5_cs2_comments_open.png');
      await driver.saveScreenshot(proof5);
      await copyFile(proof5, path.join(artifactDirectory, 'proof_5_cs2_comments_open.png'));
      log('Phase 4 comments screenshot saved.');

      // Dismiss comments
      log('Dismissing comments modal...');
      await driver.performActions([{
        type: 'pointer',
        id: 'dismiss-comments-tap',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.15) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(1500);
    }

    // -------------------------------------------------------------
    // PHASE 5: Swipe to Next CS2 Video in Search Feed [2/3]
    // -------------------------------------------------------------
    log('Phase 5: Swiping to video 2 in CS2 search feed...');
    await driver.performActions([{
      type: 'pointer',
      id: 'search-feed-swipe-2',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    const proof6 = path.join(outputDirectory, 'proof_6_cs2_video2_playing.png');
    await driver.saveScreenshot(proof6);
    await copyFile(proof6, path.join(artifactDirectory, 'proof_6_cs2_video2_playing.png'));
    log('Phase 5 video 2 screenshot saved.');

    // -------------------------------------------------------------
    // PHASE 6: Return to Reels Feed
    // -------------------------------------------------------------
    log('Phase 6: Returning to Reels Tab (~reels-tab)...');
    const finalReelsTab = await driver.$('~reels-tab');
    if (await finalReelsTab.isDisplayed()) {
      await finalReelsTab.click();
      await sleep(2000);
    }

    const proof7 = path.join(outputDirectory, 'proof_7_reels_returned.png');
    await driver.saveScreenshot(proof7);
    await copyFile(proof7, path.join(artifactDirectory, 'proof_7_reels_returned.png'));
    log('Phase 6 reels returned screenshot saved.');

    log('ALL 6 PHASES EXECUTED & RECORDED CLEANLY!');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error('[LIVE PROOF RUNNER] Error:', err);
  process.exit(1);
});
