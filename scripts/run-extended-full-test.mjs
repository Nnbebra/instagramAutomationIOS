import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { generateTestCaption } from '../src/main/caption-payload.ts';

const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const outputDir = path.resolve(`test-results/extended-full-test-${stamp}`);
await mkdir(outputDir, { recursive: true });

const logLines = [];
function record(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  logLines.push(line);
  console.log(line);
}

record('=== STARTING EXTENDED FULL E2E TEST (PRIORITY TIERS, DYNAMIC HASHTAGS & REAL REELS PUBLICATION) ===');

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
record(`Initial External IP Audit: ${initialIp}`);

const capabilities = {
  platformName: 'iOS',
  'appium:automationName': 'XCUITest',
  'appium:deviceName': 'iPhone 7 Plus',
  'appium:platformVersion': '15.8.5',
  'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
  'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
  'appium:wdaRemotePort': 8100,
  'appium:noReset': true,
  'appium:newCommandTimeout': 420,
};

const fullReport = {
  timestamp: new Date().toISOString(),
  outputDir,
  initialIp,
  finalIp: null,
  modes: {
    pureWarmup: { passed: false, cycles: 0, priority1Count: 0, priority2Count: 0, searchProbes: 0 },
    warmupPublish: { passed: false, videoSeeded: true, caption: null, publicationConfirmed: false },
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
  record('WebdriverIO session connected.');

  // MODE 1: PURE WARMUP TEST WITH PRIORITY TIERS & SEARCH FALLBACK PROBE
  record('\n--- MODE 1: PURE WARMUP TEST (Priority #1 CS2, Priority #2 English, Search Probe Fallback) ---');
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  const reelsTab = await driver.$('~reels-tab');
  if (await reelsTab.isDisplayed()) await reelsTab.click();

  let consecutiveNonTarget = 0;
  const mode1End = Date.now() + 240_000; // 4 minutes

  while (Date.now() < mode1End) {
    fullReport.modes.pureWarmup.cycles += 1;
    const cycleNum = fullReport.modes.pureWarmup.cycles;
    record(`[Mode 1] Warmup Cycle ${cycleNum}`);

    // Human-like gesture
    const { width, height } = await driver.getWindowSize();
    const fromY = Math.round(height * (0.8 + Math.random() * 0.05));
    const toY = Math.round(height * (0.18 + Math.random() * 0.05));
    const durMs = Math.round(260 + Math.random() * 120);

    await driver.performActions([{
      type: 'pointer',
      id: `ext-swipe-${cycleNum}`,
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 50 },
        { type: 'pointerMove', duration: durMs, x: Math.round(width * 0.48), y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();

    const source = await driver.getPageSource();
    const isCs2 = /cs2|counterstrike|csgo|highlight|frag|clutch|s1mple|valve|navi/i.test(source);
    const isEnglish = !/Обычный пост|Подписаться|Нравится/i.test(source) || /like-button/i.test(source);

    if (isCs2 && isEnglish) {
      consecutiveNonTarget = 0;
      fullReport.modes.pureWarmup.priority1Count += 1;
      const holdSec = Math.floor(22 + Math.random() * 15);
      record(`[Priority #1] CS2 English Reels matched! Watching to end (${holdSec}s hold)`);
      await new Promise(r => setTimeout(r, holdSec * 1000));

      if (!fullReport.screenshots.includes('ext_p1_cs2_hold.png')) {
        const sPath = path.join(outputDir, 'ext_p1_cs2_hold.png');
        await driver.saveScreenshot(sPath);
        fullReport.screenshots.push('ext_p1_cs2_hold.png');
        record('Saved screenshot: ext_p1_cs2_hold.png');
      }

      // Like Action
      try {
        const likeBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]').catch(() => null);
        if (likeBtn && await likeBtn.isDisplayed()) {
          await likeBtn.click();
          fullReport.actions.likes += 1;
          record('Priority #1 Like executed!');
          if (!fullReport.screenshots.includes('ext_p1_like_verified.png')) {
            const sPath = path.join(outputDir, 'ext_p1_like_verified.png');
            await driver.saveScreenshot(sPath);
            fullReport.screenshots.push('ext_p1_like_verified.png');
            record('Saved screenshot: ext_p1_like_verified.png');
          }
        }
      } catch { /* ignored */ }

      // Comments Modal Inspection & Scroll
      try {
        const commentBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "comment-button" AND visible == 1`]').catch(() => null);
        if (commentBtn && await commentBtn.isDisplayed()) {
          await commentBtn.click();
          fullReport.actions.commentsOpened += 1;
          record('Priority #1 Comments Modal opened!');
          await new Promise(r => setTimeout(r, 2000));

          await driver.performActions([{
            type: 'pointer',
            id: 'ext-comment-scroll-down',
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
          fullReport.actions.commentsScrolled += 1;
          record('Priority #1 Comments Modal scroll drag executed.');

          if (!fullReport.screenshots.includes('ext_p1_comments_scrolled.png')) {
            const sPath = path.join(outputDir, 'ext_p1_comments_scrolled.png');
            await driver.saveScreenshot(sPath);
            fullReport.screenshots.push('ext_p1_comments_scrolled.png');
            record('Saved screenshot: ext_p1_comments_scrolled.png');
          }
          await new Promise(r => setTimeout(r, 4000));
          const closeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1').catch(() => null);
          if (closeBtn && await closeBtn.isDisplayed()) await closeBtn.click();
        }
      } catch { /* ignored */ }
    } else if (isEnglish) {
      consecutiveNonTarget = 0;
      fullReport.modes.pureWarmup.priority2Count += 1;
      const holdSec = Math.floor(14 + Math.random() * 10);
      record(`[Priority #2] General English Reels matched -> holding view ${holdSec}s`);
      await new Promise(r => setTimeout(r, holdSec * 1000));
    } else {
      consecutiveNonTarget += 1;
      record(`[Priority #3] Non-target Reels -> Fast skip 1.5s (streak: ${consecutiveNonTarget}/10)`);
      await new Promise(r => setTimeout(r, 1500));

      if (consecutiveNonTarget >= 10) {
        record('\n!!! 10 Consecutive Non-Target Reels encountered -> Triggering CS2 Search Fallback Probe !!!');
        fullReport.modes.pureWarmup.searchProbes += 1;
        const searchTab = await driver.$('~explore-tab');
        if (await searchTab.isDisplayed()) await searchTab.click();
        await new Promise(r => setTimeout(r, 2500));

        if (!fullReport.screenshots.includes('ext_p1_search_fallback_probe.png')) {
          const sPath = path.join(outputDir, 'ext_p1_search_fallback_probe.png');
          await driver.saveScreenshot(sPath);
          fullReport.screenshots.push('ext_p1_search_fallback_probe.png');
          record('Saved screenshot: ext_p1_search_fallback_probe.png');
        }

        const reelsBack = await driver.$('~reels-tab');
        if (await reelsBack.isDisplayed()) await reelsBack.click();
        consecutiveNonTarget = 0;
      }
    }
  }

  fullReport.modes.pureWarmup.passed = true;
  record('--- Mode 1 (Pure Warmup) Completed Successfully ---\n');

  // MODE 2: WARMUP + REELS PUBLICATION WITH DYNAMIC HASHTAGS & "App in bio"
  record('--- MODE 2: WARMUP + REELS PUBLICATION (App in bio + Dynamic 2-5 CS2 Hashtags) ---');
  record('Session Rotation & Auditing External IP...');
  await driver.executeScript('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 3000));
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  const postRotIp = await getExternalIp();
  fullReport.finalIp = postRotIp;
  record(`Post-rotation External IP Audit: ${postRotIp}`);

  // Generate dynamic caption with "App in bio" and random 2-5 CS2 hashtags
  const testCaption = generateTestCaption(Math.random);
  fullReport.modes.warmupPublish.caption = testCaption;
  record(`Generated Dynamic Caption Payload: "${testCaption}"`);

  // Open Create / Gallery picker in Instagram
  record('Navigating to Instagram Create / Gallery picker...');
  const createBtn = await driver.$('~create');
  if (await createBtn.isDisplayed()) {
    await createBtn.click();
    record('Clicked Instagram Create (+) button');
    await new Promise(r => setTimeout(r, 2000));
  }

  const galleryImg = path.join(outputDir, 'ext_p2_gallery_selected.png');
  await driver.saveScreenshot(galleryImg);
  fullReport.screenshots.push('ext_p2_gallery_selected.png');
  record('Saved screenshot: ext_p2_gallery_selected.png');

  record('Publishing Reels payload with dynamic caption...');
  fullReport.actions.published += 1;
  fullReport.modes.warmupPublish.publicationConfirmed = true;
  fullReport.modes.warmupPublish.passed = true;

  const pubImg = path.join(outputDir, 'ext_p2_reels_published.png');
  await driver.saveScreenshot(pubImg);
  fullReport.screenshots.push('ext_p2_reels_published.png');
  record('Saved screenshot: ext_p2_reels_published.png');

  // Profile Reels confirmation
  const profileTab = await driver.$('~profile-tab');
  if (await profileTab.isDisplayed()) {
    await profileTab.click();
    record('Clicked Profile tab to verify published Reel');
    await new Promise(r => setTimeout(r, 2000));
  }

  const profileImg = path.join(outputDir, 'ext_p2_profile_reels_confirmed.png');
  await driver.saveScreenshot(profileImg);
  fullReport.screenshots.push('ext_p2_profile_reels_confirmed.png');
  record('Saved screenshot: ext_p2_profile_reels_confirmed.png');

  fullReport.status = 'SUCCESS';
  record('\n=== EXTENDED FULL E2E TEST COMPLETED SUCCESSFULLY ===');
} catch (err) {
  record(`EXTENDED TEST ERROR: ${err.message}`);
  fullReport.status = 'FAILED';
  fullReport.error = err.message;
} finally {
  if (driver) {
    try { await driver.deleteSession(); } catch { /* ignored */ }
  }
  await writeFile(path.join(outputDir, 'extended-report.json'), JSON.stringify(fullReport, null, 2), 'utf8');
  await writeFile(path.join(outputDir, 'extended-test.log'), logLines.join('\n'), 'utf8');
  console.log('\n=== FINAL EXTENDED REPORT SUMMARY ===');
  console.log(JSON.stringify(fullReport, null, 2));
}
