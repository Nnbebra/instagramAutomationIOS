import fs from 'node:fs';
import path from 'node:path';
import { ContentKeywordFilter } from '../src/main/content-keyword-filter.js';

const WDA_BASE = 'http://127.0.0.1:8100';

async function wda(pathStr, method = 'GET', body = null, timeoutMs = 30000) {
  const url = `${WDA_BASE}${pathStr}`;
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(url, opts);
  const json = await res.json().catch(() => ({}));
  return json;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function saveScreenshot(sid, filename) {
  try {
    const res = await wda(`/session/${sid}/screenshot`, 'GET', null, 15000);
    const base64 = typeof res.value === 'string' ? res.value : null;
    if (base64) {
      const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const fullPath = path.join(outDir, filename);
      fs.writeFileSync(fullPath, Buffer.from(base64, 'base64'));
      console.log(`[Screenshot Saved] -> ${filename}`);
    }
  } catch (err) {
    console.log(`[Screenshot Notice] ${err.message}`);
  }
}

async function run() {
  console.log('=== STARTING 5-MINUTE LIVE WARMUP VERIFICATION ON PHYSICAL IPHONE ===');

  let sid = null;
  try {
    const status = await wda('/status', 'GET', null, 5000);
    sid = status.sessionId || status.value?.sessionId;
    console.log('Status check OK, existing sessionId:', sid);
  } catch (e) {
    console.log('Status check notice:', e.message);
  }

  if (!sid) {
    console.log('Creating fresh WDA session for Instagram...');
    const sessRes = await wda('/session', 'POST', {
      capabilities: {
        alwaysMatch: {
          bundleId: 'com.burbn.instagram',
          'appium:shouldTerminateApp': false,
        },
      },
    }, 45000);
    sid = sessRes.sessionId || sessRes.value?.sessionId;
    console.log('Fresh Session Created:', sid);
  }

  if (!sid) throw new Error('Failed to acquire WDA session ID');
  await sleep(1000);

  // Activate Instagram
  await wda(`/session/${sid}/wda/apps/activate`, 'POST', { bundleId: 'com.burbn.instagram' }, 10000);
  await sleep(2000);

  // Tap Reels tab at (x: 248, y: 700)
  console.log('Tapping Reels tab at bottom bar (248, 700)...');
  await wda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_reels', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 248, y: 700 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  }, 10000);
  await wda(`/session/${sid}/actions`, 'DELETE', null, 5000).catch(() => {});
  await sleep(2000);

  const filter = new ContentKeywordFilter();
  let consecutiveNonTarget = 0;
  const startTime = Date.now();
  const durationMs = 180_000; // 3 minutes of live feed warmup
  let reelIndex = 0;

  while (Date.now() - startTime < durationMs) {
    reelIndex += 1;
    console.log(`\n--- [Reel #${reelIndex}] Analyzing Reel ---`);
    
    // Save screenshot
    const shotName = `warmup_reel_${String(reelIndex).padStart(2, '0')}.png`;
    await saveScreenshot(sid, shotName);

    // Get page source
    console.log('Fetching UI hierarchy source...');
    const srcRes = await wda(`/session/${sid}/source`, 'GET', null, 25000);
    const sourceXml = typeof srcRes.value === 'string' ? srcRes.value : (srcRes.raw || '');
    
    // Inspect with filter
    const inspection = filter.inspectPageSource(sourceXml);
    console.log(`Classification: TIER="${inspection.tier}" | English=${inspection.isEnglish} | MatchedCS2=[${inspection.matchedKeywords.join(', ')}]`);
    console.log(`Content samples: ${inspection.visibleTexts.slice(0, 4).map(t => `"${t}"`).join(', ')}`);

    if (inspection.tier === 'english-cs2') {
      consecutiveNonTarget = 0;
      const watchSec = 16;
      console.log(`🟢 [PRIORITY #1: English CS2] Watching for ${watchSec}s -> High engagement (Like + Comments check)...`);
      
      // Perform Like
      console.log('Executing Like gesture...');
      await wda(`/session/${sid}/actions`, 'POST', {
        actions: [{
          type: 'pointer', id: 'double_tap_like', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: 207, y: 350 },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      }, 10000);
      await wda(`/session/${sid}/actions`, 'DELETE', null, 5000).catch(() => {});
      await sleep(watchSec * 1000);

    } else if (inspection.tier === 'english-general') {
      consecutiveNonTarget = 0;
      const watchSec = 8;
      console.log(`🟡 [PRIORITY #2: General English] Watching for ${watchSec}s -> Moderate engagement...`);
      await sleep(watchSec * 1000);

    } else {
      consecutiveNonTarget += 1;
      const watchSec = 2;
      console.log(`⚪ [PRIORITY #3: Non-target] Fast skip in ${watchSec}s (${consecutiveNonTarget}/10 non-target in a row)...`);
      await sleep(watchSec * 1000);

      if (consecutiveNonTarget >= 10) {
        console.log(`\n🚨 [NICHE SEARCH TRIGGER] 10 consecutive non-target reels reached! Executing CS2 Search probe...`);
        // Tap Search tab at (x: 124, y: 700)
        await wda(`/session/${sid}/actions`, 'POST', {
          actions: [{
            type: 'pointer', id: 'tap_search_tab', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 124, y: 700 },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 80 },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }, 10000);
        await wda(`/session/${sid}/actions`, 'DELETE', null, 5000).catch(() => {});
        await sleep(2000);
        await saveScreenshot(sid, `warmup_niche_search_entered.png`);

        // Return to Reels
        console.log('Returning back to Reels player...');
        await wda(`/session/${sid}/actions`, 'POST', {
          actions: [{
            type: 'pointer', id: 'back_to_reels', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 248, y: 700 },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 80 },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }, 10000);
        await wda(`/session/${sid}/actions`, 'DELETE', null, 5000).catch(() => {});
        await sleep(2000);
        consecutiveNonTarget = 0;
      }
    }

    // Swipe to next Reel
    console.log('Swiping to next Reel...');
    await wda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `swipe_next_${reelIndex}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 560 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 40 },
          { type: 'pointerMove', duration: 250, x: 207, y: 160 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    }, 10000);
    await wda(`/session/${sid}/actions`, 'DELETE', null, 5000).catch(() => {});
    await sleep(1500);
  }

  console.log('=== LIVE WARMUP TEST COMPLETED SUCCESSFULLY! ===');
}

run().catch(console.error);
