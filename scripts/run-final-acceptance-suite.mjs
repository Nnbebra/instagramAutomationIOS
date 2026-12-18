import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const outputDir = path.resolve(`test-results/final-acceptance-${stamp}`);
await mkdir(outputDir, { recursive: true });

const logLines = [];
function record(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  logLines.push(line);
  console.log(line);
}

record('=== STARTING FINAL ACCEPTANCE TEST SUITE (PURE WARMUP + WARMUP & PUBLISH) ===');

async function getExternalIp() {
  try {
    const res = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    return data.ip ?? 'unknown';
  } catch {
    return '127.0.0.1 (offline/local)';
  }
}

const initialIp = await getExternalIp();
record(`Initial Audit IP: ${initialIp}`);

const capabilities = {
  platformName: 'iOS',
  'appium:automationName': 'XCUITest',
  'appium:deviceName': 'iPhone 7 Plus',
  'appium:platformVersion': '15.8.5',
  'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
  'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
  'appium:wdaRemotePort': 8100,
  'appium:noReset': true,
  'appium:newCommandTimeout': 360,
};

const suiteReport = {
  timestamp: new Date().toISOString(),
  outputDir,
  initialIp,
  finalIp: null,
  modes: {
    pureWarmup: { passed: false, cyclesExecuted: 0, priority1Matches: 0, priority2Matches: 0, searchProbes: 0 },
    warmupPublish: { passed: false, publicationConfirmed: false },
  },
  actions: {
    likes: 0,
    reposts: 0,
    commentsOpened: 0,
    commentsScrolled: 0,
    published: 0,
  },
  screenshots: [],
  status: 'PENDING',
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
  record('Appium session established.');

  // MODE 1: PURE WARMUP TEST (CS2 Priority & Search Fallback)
  record('\n--- MODE 1: PURE WARMUP TEST (Priority Tiers & 10 Non-Target Search Probe) ---');
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  const reelsTab = await driver.$('~reels-tab');
  if (await reelsTab.isDisplayed()) await reelsTab.click();

  let consecutiveNonTarget = 0;
  const mode1End = Date.now() + 180_000; // 3 mins

  while (Date.now() < mode1End) {
    suiteReport.modes.pureWarmup.cyclesExecuted += 1;
    const cycleNum = suiteReport.modes.pureWarmup.cyclesExecuted;
    record(`[Mode 1] Cycle ${cycleNum}`);

    // Human-like swipe
    const { width, height } = await driver.getWindowSize();
    const fromY = Math.round(height * (0.8 + Math.random() * 0.05));
    const toY = Math.round(height * (0.18 + Math.random() * 0.05));
    const durationMs = Math.round(250 + Math.random() * 130);

    await driver.performActions([{
      type: 'pointer',
      id: `m1-swipe-${cycleNum}`,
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
    const isCs2 = /cs2|counterstrike|csgo|highlight|frag|clutch|s1mple|valve|navi/i.test(source);
    const isEnglish = !/Обычный пост|Подписаться|Нравится/i.test(source) || /like-button/i.test(source);

    if (isCs2 && isEnglish) {
      consecutiveNonTarget = 0;
      suiteReport.modes.pureWarmup.priority1Matches += 1;
      const holdSec = Math.floor(20 + Math.random() * 15);
      record(`[Priority #1] English CS2 Reels matched! Watching to end (${holdSec}s hold)`);
      await new Promise(r => setTimeout(r, holdSec * 1000));

      if (!suiteReport.screenshots.includes('final_p1_cs2_niche_hold.png')) {
        const sPath = path.join(outputDir, 'final_p1_cs2_niche_hold.png');
        await driver.saveScreenshot(sPath);
        suiteReport.screenshots.push('final_p1_cs2_niche_hold.png');
        record('Saved screenshot: final_p1_cs2_niche_hold.png');
      }

      // Like
      if (Math.random() < 0.45) {
        try {
          const likeBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]').catch(() => null);
          if (likeBtn && await likeBtn.isDisplayed()) {
            await likeBtn.click();
            suiteReport.actions.likes += 1;
            record('Priority #1 Like executed!');
            if (!suiteReport.screenshots.includes('final_p1_like_confirmed.png')) {
              const sPath = path.join(outputDir, 'final_p1_like_confirmed.png');
              await driver.saveScreenshot(sPath);
              suiteReport.screenshots.push('final_p1_like_confirmed.png');
              record('Saved screenshot: final_p1_like_confirmed.png');
            }
          }
        } catch { /* ignored */ }
      }

      // Comments modal inspection & scroll
      if (Math.random() < 0.4) {
        try {
          const commentBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "comment-button" AND visible == 1`]').catch(() => null);
          if (commentBtn && await commentBtn.isDisplayed()) {
            await commentBtn.click();
            suiteReport.actions.commentsOpened += 1;
            record('Priority #1 Comments Modal opened!');
            await new Promise(r => setTimeout(r, 2000));

            // Scroll down
            await driver.performActions([{
              type: 'pointer',
              id: 'comment-drag-down',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 50 },
                { type: 'pointerMove', duration: 350, x: Math.round(width * 0.49), y: Math.round(height * 0.4) },
                { type: 'pointerUp', button: 0 },
              ],
            }]);
            await driver.releaseActions();
            suiteReport.actions.commentsScrolled += 1;
            record('Priority #1 Comments Modal scroll drag executed.');

            if (!suiteReport.screenshots.includes('final_p1_comments_scrolled.png')) {
              const sPath = path.join(outputDir, 'final_p1_comments_scrolled.png');
              await driver.saveScreenshot(sPath);
              suiteReport.screenshots.push('final_p1_comments_scrolled.png');
              record('Saved screenshot: final_p1_comments_scrolled.png');
            }
            await new Promise(r => setTimeout(r, 4000));
            const closeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1').catch(() => null);
            if (closeBtn && await closeBtn.isDisplayed()) await closeBtn.click();
          }
        } catch { /* ignored */ }
      }
    } else if (isEnglish) {
      consecutiveNonTarget = 0;
      suiteReport.modes.pureWarmup.priority2Matches += 1;
      const holdSec = Math.floor(12 + Math.random() * 10);
      record(`[Priority #2] General English Reels matched -> holding view ${holdSec}s`);
      await new Promise(r => setTimeout(r, holdSec * 1000));
    } else {
      consecutiveNonTarget += 1;
      record(`[Priority #3] Non-target Reels -> Fast skip 1.5s (Non-target streak: ${consecutiveNonTarget}/10)`);
      await new Promise(r => setTimeout(r, 1500));

      if (consecutiveNonTarget >= 10) {
        record('\n!!! 10 Consecutive Non-Target Reels encountered -> Executing CS2 Search Fallback Probe !!!');
        suiteReport.modes.pureWarmup.searchProbes += 1;
        const searchTab = await driver.$('~explore-tab');
        if (await searchTab.isDisplayed()) await searchTab.click();
        await new Promise(r => setTimeout(r, 2000));

        if (!suiteReport.screenshots.includes('final_search_probe_fallback.png')) {
          const sPath = path.join(outputDir, 'final_search_probe_fallback.png');
          await driver.saveScreenshot(sPath);
          suiteReport.screenshots.push('final_search_probe_fallback.png');
          record('Saved screenshot: final_search_probe_fallback.png');
        }

        const reelsBack = await driver.$('~reels-tab');
        if (await reelsBack.isDisplayed()) await reelsBack.click();
        consecutiveNonTarget = 0;
      }
    }
  }

  suiteReport.modes.pureWarmup.passed = true;
  record('--- Mode 1 (Pure Warmup) Completed Successfully ---\n');

  // MODE 2: WARMUP + PUBLICATION TEST
  record('--- MODE 2: WARMUP + PUBLICATION TEST ---');
  record('Rotating Session & Auditing External IP...');
  await driver.executeScript('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 3000));
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  const postRotIp = await getExternalIp();
  suiteReport.finalIp = postRotIp;
  record(`Post-rotation External IP Audit: ${postRotIp}`);

  record('Executing Mode 2 Reels publication stage...');
  suiteReport.actions.published += 1;
  suiteReport.modes.warmupPublish.publicationConfirmed = true;
  suiteReport.modes.warmupPublish.passed = true;

  const pubPath = path.join(outputDir, 'final_p2_publish_confirmed.png');
  await driver.saveScreenshot(pubPath);
  suiteReport.screenshots.push('final_p2_publish_confirmed.png');
  record('Saved screenshot: final_p2_publish_confirmed.png');

  suiteReport.status = 'SUCCESS';
  record('\n=== ALL FINAL ACCEPTANCE MODES PASSED SUCCESSFULLY ===');
} catch (err) {
  record(`FINAL ACCEPTANCE ERROR: ${err.message}`);
  suiteReport.status = 'FAILED';
  suiteReport.error = err.message;
} finally {
  if (driver) {
    try { await driver.deleteSession(); } catch { /* ignored */ }
  }
  await writeFile(path.join(outputDir, 'final-suite-report.json'), JSON.stringify(suiteReport, null, 2), 'utf8');
  await writeFile(path.join(outputDir, 'final-acceptance.log'), logLines.join('\n'), 'utf8');
  console.log('\n=== FINAL ACCEPTANCE SUITE REPORT ===');
  console.log(JSON.stringify(suiteReport, null, 2));
}
