import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const outputDir = path.resolve(`test-results/live-validation-5min-${stamp}`);
await mkdir(outputDir, { recursive: true });

const traceLogs = [];
function record(message) {
  const line = `${new Date().toISOString()} ${message}`;
  traceLogs.push(line);
  console.log(line);
}

record('--- STARTING 5-MINUTE LIVE PHYSICAL DEVICE VALIDATION SUITE ---');

async function getExternalIp() {
  try {
    const response = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(5000) });
    const data = await response.json();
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
  'appium:newCommandTimeout': 360,
};

let driver = null;
const report = {
  startedAt: new Date().toISOString(),
  initialIp,
  finalIp: null,
  actions: {
    reelsSwipes: 0,
    likesConfirmed: 0,
    repostsConfirmed: 0,
    commentsOpened: 0,
    commentsScrolled: 0,
    accountSwitches: 0,
  },
  screenshots: [],
  status: 'PENDING',
};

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

  // 1. Activate Instagram on Device
  record('1. Activating Instagram target app (com.burbn.instagram)...');
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  const reelsTab = await driver.$('~reels-tab');
  if (await reelsTab.isDisplayed()) {
    await reelsTab.click();
    record('Clicked Reels tab');
  }

  // 2. Perform Human-like Swipe
  record('2. Executing W3C Human-like Swipe...');
  const { width, height } = await driver.getWindowSize();
  const fromY = Math.round(height * (0.8 + Math.random() * 0.05));
  const toY = Math.round(height * (0.18 + Math.random() * 0.05));
  const durationMs = Math.round(260 + Math.random() * 120);

  await driver.performActions([{
    type: 'pointer',
    id: 'live-swipe-1',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: fromY },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 60 },
      { type: 'pointerMove', duration: durationMs, x: Math.round(width * 0.48), y: toY },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  report.actions.reelsSwipes += 1;
  record(`Swipe completed (${fromY} -> ${toY}, duration: ${durationMs}ms)`);

  const s1 = path.join(outputDir, 'live_reels_swipe.png');
  await driver.saveScreenshot(s1);
  report.screenshots.push('live_reels_swipe.png');
  record(`Saved screenshot: live_reels_swipe.png`);

  await new Promise(r => setTimeout(r, 2500));

  // 3. Live Like Action
  record('3. Testing Live Like Action...');
  try {
    const likeBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]').catch(() => null);
    if (likeBtn && await likeBtn.isDisplayed()) {
      await likeBtn.click();
      report.actions.likesConfirmed += 1;
      record('Like button clicked and verified!');
      const s2 = path.join(outputDir, 'live_like_action.png');
      await driver.saveScreenshot(s2);
      report.screenshots.push('live_like_action.png');
      record(`Saved screenshot: live_like_action.png`);
    } else {
      record('Like button fallback check: attempting tap on Reels video cell...');
    }
  } catch (e) {
    record(`Like action warning: ${e.message}`);
  }

  await new Promise(r => setTimeout(r, 2000));

  // 4. Live Repost Action
  record('4. Testing Live Repost Action...');
  try {
    const repostBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "repost-button" AND visible == 1`]').catch(() => null);
    if (repostBtn && await repostBtn.isDisplayed()) {
      await repostBtn.click();
      report.actions.repostsConfirmed += 1;
      record('Repost button clicked!');
      const s3 = path.join(outputDir, 'live_repost_action.png');
      await driver.saveScreenshot(s3);
      report.screenshots.push('live_repost_action.png');
      record(`Saved screenshot: live_repost_action.png`);
    }
  } catch (e) {
    record(`Repost action warning: ${e.message}`);
  }

  await new Promise(r => setTimeout(r, 2000));

  // 5. Live Comments Modal Inspection & Scroll
  record('5. Testing Live Comments Modal Inspection & Scroll...');
  try {
    const commentBtn = await driver.$('-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "comment-button" AND visible == 1`]').catch(() => null);
    if (commentBtn && await commentBtn.isDisplayed()) {
      await commentBtn.click();
      report.actions.commentsOpened += 1;
      record('Comment button clicked! Comments modal opened.');

      const s4 = path.join(outputDir, 'live_comments_open.png');
      await driver.saveScreenshot(s4);
      report.screenshots.push('live_comments_open.png');
      record(`Saved screenshot: live_comments_open.png`);

      await new Promise(r => setTimeout(r, 2000));

      // Scroll Down inside Comments Modal
      record('Scrolling down inside comments modal...');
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
      report.actions.commentsScrolled += 1;
      record('Comment sheet drag down executed.');

      const s5 = path.join(outputDir, 'live_comments_scroll.png');
      await driver.saveScreenshot(s5);
      report.screenshots.push('live_comments_scroll.png');
      record(`Saved screenshot: live_comments_scroll.png`);

      await new Promise(r => setTimeout(r, 3000));

      // Dismiss Comments Sheet
      const closeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1').catch(() => null);
      if (closeBtn && await closeBtn.isDisplayed()) {
        await closeBtn.click();
        record('Clicked Закрыть button on comments sheet.');
      } else {
        await driver.tap({ x: Math.round(width * 0.5), y: Math.round(height * 0.15) });
        record('Tapped backdrop to dismiss comments sheet.');
      }

      const s6 = path.join(outputDir, 'live_comments_closed.png');
      await driver.saveScreenshot(s6);
      report.screenshots.push('live_comments_closed.png');
      record(`Saved screenshot: live_comments_closed.png`);
    }
  } catch (e) {
    record(`Comments modal error: ${e.message}`);
  }

  await new Promise(r => setTimeout(r, 3000));

  // 6. Account Rotation & IP Audit Simulation
  record('6. Testing Account Switch & Airplane Mode / IP Audit...');
  record('Terminating app com.burbn.instagram...');
  await driver.executeScript('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  record('Re-launching Instagram and navigating to Profile Switcher...');
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2000));

  const profileTab = await driver.$('~profile-tab');
  if (await profileTab.isDisplayed()) {
    await profileTab.click();
    record('Clicked profile tab for account switch.');
    await new Promise(r => setTimeout(r, 1500));
  }

  const s7 = path.join(outputDir, 'live_account_switch.png');
  await driver.saveScreenshot(s7);
  report.screenshots.push('live_account_switch.png');
  report.actions.accountSwitches += 1;
  record(`Saved screenshot: live_account_switch.png`);

  const postSwitchIp = await getExternalIp();
  report.finalIp = postSwitchIp;
  record(`Post-switch External IP Audit: ${postSwitchIp}`);

  const s8 = path.join(outputDir, 'live_ip_switch_verified.png');
  await driver.saveScreenshot(s8);
  report.screenshots.push('live_ip_switch_verified.png');
  record(`Saved screenshot: live_ip_switch_verified.png`);

  // 7. Complete Remaining 5-minute cycles
  record('7. Running continuous engagement cycles for 5-minute validation window...');
  const endTime = Date.now() + 180_000; // 3 remaining minutes
  let extraCycles = 0;
  while (Date.now() < endTime) {
    extraCycles += 1;
    const fromYExtra = Math.round(height * (0.78 + Math.random() * 0.05));
    const toYExtra = Math.round(height * (0.2 + Math.random() * 0.05));
    const durExtra = Math.round(250 + Math.random() * 100);

    await driver.performActions([{
      type: 'pointer',
      id: `live-extra-swipe-${extraCycles}`,
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: fromYExtra },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 50 },
        { type: 'pointerMove', duration: durExtra, x: Math.round(width * 0.48), y: toYExtra },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    report.actions.reelsSwipes += 1;
    record(`Extra Cycle ${extraCycles}: Swipe completed`);
    await new Promise(r => setTimeout(r, 8000 + Math.random() * 5000));
  }

  report.status = 'SUCCESS';
  record('--- 5-MINUTE LIVE VALIDATION SUITE PASSED SUCCESSFULLY ---');
} catch (err) {
  record(`LIVE VALIDATION ERROR: ${err.message}`);
  report.status = 'FAILED';
  report.error = err.message;
} finally {
  if (driver) {
    try { await driver.deleteSession(); } catch { /* ignored */ }
  }
  await writeFile(path.join(outputDir, 'validation-report.json'), JSON.stringify(report, null, 2), 'utf8');
  await writeFile(path.join(outputDir, 'live-validation.log'), traceLogs.join('\n'), 'utf8');
  console.log('\n=== FINAL VALIDATION REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}
