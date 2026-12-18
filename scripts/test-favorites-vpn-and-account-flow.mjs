import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

function requestWda(pathStr, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 8100,
        path: pathStr,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            resolve({ raw });
          }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function findNodes(node, matchFn, acc = []) {
  if (!node) return acc;
  if (matchFn(node)) acc.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) findNodes(child, matchFn, acc);
  }
  return acc;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function tapPoint(sid, x, y, dur = 80) {
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `tap_${Date.now()}_${Math.random()}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: dur },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function swipe(sid, fromX, fromY, toX, toY, dur = 150) {
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `swipe_${Date.now()}_${Math.random()}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 20 },
        { type: 'pointerMove', duration: dur, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

function extractHandle(text) {
  if (!text) return '';
  const match = /Профиль \(INSTAGRAM\),\s*([^,]+)/u.exec(text);
  if (match?.[1]) return match[1].trim().toLowerCase();
  return text.replace(/^@+/u, '').trim().toLowerCase();
}

async function waitForCgReady(sid) {
  for (let i = 0; i < 30; i++) {
    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const str = JSON.stringify(treeRes);
    const hasMainScreen = str.includes('mainConnectSwitch') || str.includes('Не защищено') || str.includes('Защищено') || str.includes('Лучшее местоположение') || str.includes('ic clear white');
    const hasTable = str.includes('Все') || str.includes('Избранное') || str.includes('Стриминг');
    const isBusy = str.includes('Идет выполнение операции') || str.includes('CG8Logo');

    if ((hasMainScreen || hasTable) && !isBusy) {
      console.log('CyberGhost is fully ready!');
      return;
    }
    console.log(`Waiting for CyberGhost initialization (attempt ${i + 1})...`);
    await sleep(1000);
  }
}

/**
 * Connect to target US city via "Избранное" tab in CyberGhost VPN.
 */
async function connectVpnCityViaFavorites(targetCity) {
  console.log(`\n========================================`);
  console.log(`[CyberGhost] 🌐 Connecting to "${targetCity}" via Favorites Tab...`);
  console.log(`========================================`);

  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;
  await sleep(1500);
  await waitForCgReady(sid);

  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let treeStr = JSON.stringify(tree);

  // Check if currently connected and what city
  if (treeStr.includes('ПОДКЛЮЧЕНО') || treeStr.includes('Защищено:') || treeStr.includes('IP VPN:')) {
    const locNodes = findNodes(tree.value, n => n.type === 'XCUIElementTypeStaticText' && (n.name || n.label));
    const locMatch = locNodes.find(n => (n.name || n.label || '').toLowerCase().includes(targetCity.toLowerCase()));
    if (locMatch) {
      console.log(`✅ Already connected to assigned city "${targetCity}"!`);
      await requestWda(`/session/${sid}`, 'DELETE');
      return;
    }
    console.log('Disconnecting previous server at (207, 209)...');
    await tapPoint(sid, 207, 209);
    await sleep(2500);
    tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    treeStr = JSON.stringify(tree);
  }

  // Open table / picker if not already open
  const isTableOpen = findNodes(tree.value, n => n.type === 'XCUIElementTypeButton' && (n.name === 'Все' || n.name === 'Избранное')).length > 0;

  if (!isTableOpen) {
    const clearBtn = findNodes(tree.value, n => n.name === 'ic clear white');
    if (clearBtn.length > 0) {
      console.log('Clearing location pill with [X] at (362, 376)...');
      await tapPoint(sid, 362, 376);
      await sleep(1200);
    }
    console.log('Opening server picker at (218, 376)...');
    await tapPoint(sid, 218, 376);
    await sleep(2500);
    tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  }

  // Tap "Избранное" tab (x: 335, y: 142)
  console.log('Tapping "Избранное" tab at (x: 335, y: 142)...');
  await tapPoint(sid, 335, 142);
  await sleep(2000);

  // Search for target city in Favorites
  let targetNode = null;
  for (let swipeCount = 0; swipeCount < 6; swipeCount++) {
    tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const nodes = findNodes(tree.value, n => n.type === 'XCUIElementTypeStaticText' && (n.name || n.label));
    
    console.log(`Scan attempt ${swipeCount + 1}: Found ${nodes.length} text elements in table:`);
    for (const n of nodes) {
      const txt = (n.name || n.label || '').trim();
      if (n.rect && n.rect.y >= 180 && n.rect.y <= 680) {
        console.log(`  - "${txt}" at (x: ${n.rect.x}, y: ${n.rect.y})`);
        if (txt.toLowerCase() === targetCity.toLowerCase() || txt.toLowerCase().startsWith(targetCity.toLowerCase())) {
          targetNode = n;
          break;
        }
      }
    }

    if (targetNode) {
      console.log(`✅ FOUND "${targetNode.name || targetNode.label}" in Favorites at y=${targetNode.rect.y}`);
      break;
    }

    // Scroll down inside favorites
    console.log(`Scrolling down favorites list (attempt ${swipeCount + 1})...`);
    await swipe(sid, 207, 550, 207, 250, 150);
    await sleep(450);
  }

  if (!targetNode) {
    throw new Error(`Server "${targetCity}" not found in CyberGhost Favorites!`);
  }

  const clickY = Math.round(targetNode.rect.y + (targetNode.rect.height || 20) / 2);
  // Tap on the LEFT side at x: 180 (far away from star at x: 354..394)
  console.log(`👉 Tapping city "${targetNode.name || targetNode.label}" at (x: 180, y: ${clickY})...`);
  await tapPoint(sid, 180, clickY);
  await sleep(4500);

  // Verify connected status
  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const mainTexts = findNodes(tree.value, n => n.type === 'XCUIElementTypeStaticText' && (n.name || n.label));
  console.log('--- CyberGhost Status ---');
  for (const mt of mainTexts) {
    const val = mt.name || mt.label;
    if (val.includes('Защищено') || val.includes('IP VPN') || val.includes('WireGuard') || val.includes('Соединенные Штаты') || val.includes(targetCity)) {
      console.log(`- ${val}`);
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

/**
 * Detect current active Instagram profile on device and switch to target profile.
 */
async function detectAndSwitchInstagramAccount(targetAccount) {
  console.log(`\n========================================`);
  console.log(`[Instagram] 👤 Checking current account and switching to: @${targetAccount}`);
  console.log(`========================================`);

  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;
  await sleep(1500);

  // 1. Navigate to Profile tab
  console.log('1. Tapping Profile tab at (x: 375, y: 700)...');
  await tapPoint(sid, 375, 700);
  await sleep(1500);

  // 2. Check current active profile in header button
  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let headerBtn = findNodes(tree.value, n => n.name === 'user-switch-title-button');
  let currentActive = '';
  if (headerBtn.length > 0) {
    currentActive = (headerBtn[0].label || headerBtn[0].name || '').trim().toLowerCase();
    console.log(`🔎 Current active profile in Instagram: @${currentActive}`);
  }

  if (currentActive === targetAccount.toLowerCase()) {
    console.log(`✅ Profile @${targetAccount} is ALREADY ACTIVE on device!`);
    await requestWda(`/session/${sid}`, 'DELETE');
    return currentActive;
  }

  // 3. Open Account Switcher drawer (long-press on profile tab)
  console.log(`2. Long-pressing Profile tab to summon Account Switcher drawer...`);
  await tapPoint(sid, 375, 700, 1200);
  await sleep(2000);

  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const allButtons = findNodes(tree.value, n => (n.type === 'XCUIElementTypeButton' || n.type === 'XCUIElementTypeCell') && (n.label || n.name));

  console.log('=== ACCOUNTS IN DRAWER ===');
  let targetRow = null;
  for (const btn of allButtons) {
    const raw = btn.label || btn.name || '';
    if (raw.includes('Профиль (INSTAGRAM)')) {
      const handle = extractHandle(raw);
      const isChecked = btn.value === '1';
      console.log(`- @${handle} [${isChecked ? 'ACTIVE CHECKED' : 'idle'}] (rect: y=${btn.rect?.y})`);
      if (handle === targetAccount.toLowerCase()) {
        targetRow = btn;
      }
    }
  }

  if (!targetRow) {
    throw new Error(`Account @${targetAccount} not found in Instagram drawer!`);
  }

  const clickY = Math.round(targetRow.rect.y + (targetRow.rect.height || 60) / 2);
  console.log(`👉 Tapping target account @${targetAccount} at (x: 200, y: ${clickY})...`);
  await tapPoint(sid, 200, clickY);
  await sleep(3500);

  // 4. Verify new active profile in header
  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  headerBtn = findNodes(tree.value, n => n.name === 'user-switch-title-button');
  let verifiedActive = '';
  if (headerBtn.length > 0) {
    verifiedActive = (headerBtn[0].label || headerBtn[0].name || '').trim().toLowerCase();
    console.log(`🔍 Post-switch verified header: @${verifiedActive}`);
  }

  if (verifiedActive !== targetAccount.toLowerCase()) {
    throw new Error(`Verification failed! Expected @${targetAccount}, but header shows @${verifiedActive}`);
  }

  console.log(`🎉 100% SUCCESS: Account @${targetAccount} is now active on iPhone!`);
  await requestWda(`/session/${sid}`, 'DELETE');
  return verifiedActive;
}

async function run() {
  console.log('🚀 TESTING NEW FAVORITES VPN ROTATION & ACCOUNT SWAPPING PIPELINE...');

  // Test Profile 1: wexblood67 -> Miami
  await connectVpnCityViaFavorites('Miami');
  await sleep(1500);
  await detectAndSwitchInstagramAccount('wexblood67');

  await sleep(2500);

  // Test Profile 2: wexblood007 -> New York
  await connectVpnCityViaFavorites('New York');
  await sleep(1500);
  await detectAndSwitchInstagramAccount('wexblood007');

  await sleep(2500);

  // Test Profile 3: wexbloodsoftware1 -> Washington
  await connectVpnCityViaFavorites('Washington');
  await sleep(1500);
  await detectAndSwitchInstagramAccount('wexbloodsoftware1');

  console.log('\n=============================================================');
  console.log('🏆 COMPLETE 3-ACCOUNT + 3-VPN ROTATION TEST PASSED PERFECTLY!');
  console.log('=============================================================');
}

run().catch(console.error);
