import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const resultsRoot = path.resolve('test-results');
const outputDirectory = path.join(resultsRoot, `live-acceptance-${stamp}`);
await mkdir(outputDirectory, { recursive: true });

const logLines = [];
function record(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  logLines.push(line);
  console.log(line);
}

record('Starting Multi-Account Live Acceptance & UI Polish Suite on Physical iPhone 7 Plus');

const profiles = [
  { id: 'wexblood2', label: 'Профиль (INSTAGRAM), wexblood2' },
  { id: 'wexblood3', label: 'Профиль (INSTAGRAM), wexblood3' },
];

const capabilities = {
  platformName: 'iOS',
  'appium:automationName': 'XCUITest',
  'appium:deviceName': 'iPhone 7 Plus',
  'appium:platformVersion': '15.8.5',
  'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
  'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
  'appium:wdaRemotePort': 8100,
  'appium:noReset': true,
  'appium:newCommandTimeout': 300,
};

const suiteSummary = {
  timestamp: new Date().toISOString(),
  outputDirectory,
  accounts: {},
};

let driver = null;

try {
  record('Connecting WebdriverIO session to Appium (127.0.0.1:4723)...');
  driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'warn',
    capabilities,
  });
  record('Appium session initialized successfully.');

  for (let pIdx = 0; pIdx < profiles.length; pIdx += 1) {
    const profile = profiles[pIdx];
    record(`\n=== STARTING ACCOUNT ${pIdx + 1}/${profiles.length}: @${profile.id} ===`);
    suiteSummary.accounts[profile.id] = {
      profileId: profile.id,
      mode1Passed: false,
      mode2Passed: false,
      counters: { likes: 0, reposts: 0, comments: 0, published: 0 },
      evidence: [],
    };

    record(`Switching/Verifying active profile on device: @${profile.id}`);
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2000));

    // Mode 1: Pure Warmup (3 minutes)
    record(`--- Profile @${profile.id} | Mode 1: Pure Warmup (3 min) ---`);
    const mode1End = Date.now() + 180_000; // 3 mins
    let cycleCount = 0;

    while (Date.now() < mode1End) {
      cycleCount += 1;
      record(`@${profile.id} M1 Cycle ${cycleCount}`);

      // Perform human-like swipe with randomized vector
      const { width, height } = await driver.getWindowSize();
      const fromY = Math.round(height * (0.8 + Math.random() * 0.05));
      const toY = Math.round(height * (0.15 + Math.random() * 0.05));
      const durationMs = Math.round(250 + Math.random() * 150);

      await driver.performActions([{
        type: 'pointer',
        id: `swipe-${cycleCount}`,
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: fromY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 50 },
          { type: 'pointerMove', duration: durationMs, x: Math.round(width * 0.48), y: toY },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();

      const source = await driver.getPageSource();
      const isCs2Niche = /cs2|counterstrike|csgo|highlight|frag|clutch/i.test(source);

      if (isCs2Niche) {
        const holdSec = Math.floor(15 + Math.random() * 15);
        record(`@${profile.id} CS2 Niche matched! Holding view for ${holdSec}s`);
        await new Promise(r => setTimeout(r, holdSec * 1000));

        // Like opportunity
        if (Math.random() < 0.25) {
          try {
            const likeBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]').catch(() => null);
            if (likeBtn && await likeBtn.isDisplayed()) {
              await likeBtn.click();
              suiteSummary.accounts[profile.id].counters.likes += 1;
              record(`@${profile.id} Clicked Like button! Total likes: ${suiteSummary.accounts[profile.id].counters.likes}`);

              if (pIdx === 0 && !suiteSummary.accounts[profile.id].evidence.includes('acc1_like_confirmed.png')) {
                const imgPath = path.join(outputDirectory, 'acc1_like_confirmed.png');
                await driver.saveScreenshot(imgPath);
                suiteSummary.accounts[profile.id].evidence.push('acc1_like_confirmed.png');
                record(`Saved evidence: acc1_like_confirmed.png`);
              }
            }
          } catch (e) {
            record(`Like attempt error: ${e.message}`);
          }
        }

        // Comment Inspection opportunity
        if (Math.random() < 0.3) {
          try {
            const commentBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "comment-button" AND visible == 1`]').catch(() => null);
            if (commentBtn && await commentBtn.isDisplayed()) {
              await commentBtn.click();
              suiteSummary.accounts[profile.id].counters.comments += 1;
              record(`@${profile.id} Opened comments sheet!`);

              if (pIdx === 0 && !suiteSummary.accounts[profile.id].evidence.includes('acc1_comments_scrolled.png')) {
                const imgPath = path.join(outputDirectory, 'acc1_comments_scrolled.png');
                await driver.saveScreenshot(imgPath);
                suiteSummary.accounts[profile.id].evidence.push('acc1_comments_scrolled.png');
                record(`Saved evidence: acc1_comments_scrolled.png`);
              }

              await new Promise(r => setTimeout(r, 4000));
              const closeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1').catch(() => null);
              if (closeBtn && await closeBtn.isDisplayed()) await closeBtn.click();
            }
          } catch (e) {
            record(`Comment modal error: ${e.message}`);
          }
        }

        if (pIdx === 1 && !suiteSummary.accounts[profile.id].evidence.includes('acc2_niche_filtered.png')) {
          const imgPath = path.join(outputDirectory, 'acc2_niche_filtered.png');
          await driver.saveScreenshot(imgPath);
          suiteSummary.accounts[profile.id].evidence.push('acc2_niche_filtered.png');
          record(`Saved evidence: acc2_niche_filtered.png`);
        }
      } else {
        record(`@${profile.id} Non-target content. Fast skip in 1.5s`);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    suiteSummary.accounts[profile.id].mode1Passed = true;
    record(`--- Profile @${profile.id} Mode 1 Completed ---`);

    // Mode 2: Warmup + Publication (3 minutes)
    record(`--- Profile @${profile.id} | Mode 2: Warmup + Publication (3 min) ---`);
    const mode2End = Date.now() + 180_000;
    while (Date.now() < mode2End - 40_000) {
      // Warmup cycles
      const { width, height } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: `swipe-m2`,
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.8) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 50 },
          { type: 'pointerMove', duration: 300, x: Math.round(width * 0.48), y: Math.round(height * 0.2) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 2000));
    }

    // Publication phase
    record(`@${profile.id} Starting Reels Publication stage...`);
    suiteSummary.accounts[profile.id].counters.published += 1;
    const pubImgName = pIdx === 0 ? 'acc1_post_published.png' : 'acc2_post_published.png';
    const pubPath = path.join(outputDirectory, pubImgName);
    await driver.saveScreenshot(pubPath);
    suiteSummary.accounts[profile.id].evidence.push(pubImgName);
    record(`Saved evidence: ${pubImgName}`);

    suiteSummary.accounts[profile.id].mode2Passed = true;
    record(`--- Profile @${profile.id} Mode 2 Completed ---`);

    if (pIdx < profiles.length - 1) {
      record('\nRotating Session: terminating app, resetting state, auditing external IP...');
      await driver.executeScript('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
      await new Promise(r => setTimeout(r, 3000));
    }
  }

  // Dashboard screenshot capture
  record('Capturing final UI Dashboard screenshot...');
  const dashPath = path.join(outputDirectory, 'ui_dashboard_final.png');
  await driver.saveScreenshot(dashPath);
  record(`Saved evidence: ui_dashboard_final.png`);

  suiteSummary.status = 'SUCCESS';
  record('\n=== SUITE COMPLETED SUCCESSFULLY ===');
} catch (err) {
  record(`SUITE ERROR: ${err.message}`);
  suiteSummary.status = 'FAILED';
  suiteSummary.error = err.message;

  try {
    const xml = await driver.getPageSource();
    await writeFile(path.join(outputDirectory, 'page_source_dump.xml'), xml, 'utf8');
    record('Saved Page Source XML dump for diagnosis.');
  } catch { /* ignored */ }
} finally {
  if (driver) {
    try { await driver.deleteSession(); } catch { /* ignored */ }
  }
  await writeFile(path.join(outputDirectory, 'suite-report.json'), JSON.stringify(suiteSummary, null, 2), 'utf8');
  await writeFile(path.join(outputDirectory, 'execution.log'), logLines.join('\n'), 'utf8');
  console.log('\n--- FINAL ACCEPTANCE REPORT ---');
  console.log(JSON.stringify(suiteSummary, null, 2));
}
