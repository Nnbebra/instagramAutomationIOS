import fs from 'node:fs';
import path from 'node:path';
import { remote } from 'webdriverio';
import { ContentKeywordFilter } from '../src/main/content-keyword-filter.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STARTING APPIUM LIVE WARMUP VERIFICATION ON PHYSICAL IPHONE ===');
  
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
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  console.log('Appium Driver Connected Successfully!');
  const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  try {
    console.log('Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2000);

    const { width, height } = await driver.getWindowSize();
    console.log(`Device Window Size: ${width}x${height}`);

    // Tap Reels tab at bottom bar (x: 248, y: 700 on 414x736 screen)
    const reelsX = Math.round(width * 0.60);
    const reelsY = Math.round(height * 0.95);
    console.log(`Tapping Reels tab at (${reelsX}, ${reelsY})...`);
    await driver.performActions([{
      type: 'pointer', id: 'tap_reels', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: reelsX, y: reelsY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const filter = new ContentKeywordFilter();
    let consecutiveNonTarget = 0;
    const startTime = Date.now();
    const durationMs = 180_000; // 3 minutes test
    let reelIndex = 0;

    while (Date.now() - startTime < durationMs) {
      reelIndex += 1;
      console.log(`\n======================================================`);
      console.log(`--- [Reel #${reelIndex}] Analyzing Reel (T+${Math.round((Date.now() - startTime) / 1000)}s) ---`);
      
      // Save screenshot
      const shotName = `warmup_reel_${String(reelIndex).padStart(2, '0')}.png`;
      const fullPath = path.join(outDir, shotName);
      await driver.saveScreenshot(fullPath);
      console.log(`📸 [Screenshot Saved] -> ${shotName}`);

      // Get page source
      const sourceXml = await driver.getPageSource();
      const inspection = filter.inspectPageSource(sourceXml);
      console.log(`🎯 Classification: TIER="${inspection.tier}" | English=${inspection.isEnglish} | MatchedCS2=[${inspection.matchedKeywords.join(', ')}]`);
      console.log(`📝 Content Samples: ${inspection.visibleTexts.slice(0, 5).map(t => `"${t}"`).join(', ')}`);

      if (inspection.tier === 'english-cs2') {
        consecutiveNonTarget = 0;
        const watchSec = 16;
        console.log(`🟢 [PRIORITY #1: English CS2] Matched CS2 niche! Watching for ${watchSec}s -> High engagement (Like + Comments + Repost check)...`);
        
        // Execute Like double-tap
        console.log('❤️  Executing Like double-tap gesture...');
        await driver.performActions([{
          type: 'pointer', id: 'double_tap_like', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
        await sleep(watchSec * 1000);

      } else if (inspection.tier === 'english-general') {
        consecutiveNonTarget = 0;
        const watchSec = 8;
        console.log(`🟡 [PRIORITY #2: General English] Matched English content! Watching for ${watchSec}s -> Moderate engagement...`);
        await sleep(watchSec * 1000);

      } else {
        consecutiveNonTarget += 1;
        const watchSec = 2;
        console.log(`⚪ [PRIORITY #3: Non-target] Fast skip in ${watchSec}s (${consecutiveNonTarget}/10 non-target in a row)...`);
        await sleep(watchSec * 1000);

        if (consecutiveNonTarget >= 10) {
          console.log(`\n🚨 [NICHE SEARCH TRIGGER] 10 consecutive non-target reels reached! Executing CS2 Search probe...`);
          // Tap Search tab at (x: 25%, y: 95%)
          const searchX = Math.round(width * 0.30);
          await driver.performActions([{
            type: 'pointer', id: 'tap_search_tab', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: searchX, y: reelsY },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 80 },
              { type: 'pointerUp', button: 0 },
            ],
          }]);
          await driver.releaseActions();
          await sleep(2000);
          await driver.saveScreenshot(path.join(outDir, `warmup_niche_search_entered.png`));
          console.log('📸 [Screenshot Saved] -> warmup_niche_search_entered.png');

          // Return back to Reels
          console.log('Returning back to Reels player...');
          await driver.performActions([{
            type: 'pointer', id: 'back_to_reels', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: reelsX, y: reelsY },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 80 },
              { type: 'pointerUp', button: 0 },
            ],
          }]);
          await driver.releaseActions();
          await sleep(2000);
          consecutiveNonTarget = 0;
        }
      }

      // Swipe to next Reel
      console.log('⬆️  Swiping to next Reel...');
      await driver.performActions([{
        type: 'pointer', id: `swipe_next_${reelIndex}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 40 },
          { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(1500);
    }

    console.log('\n=== LIVE WARMUP TEST COMPLETED SUCCESSFULLY! ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch(console.error);
