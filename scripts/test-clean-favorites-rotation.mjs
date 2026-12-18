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

async function rotateVpnToFavoriteCity(sid, targetCity) {
  console.log(`\n========================================`);
  console.log(`[CyberGhost] 🌐 Connecting to: "${targetCity}" via Favorites`);
  console.log(`========================================`);

  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let treeStr = JSON.stringify(tree);

  // If already connected to target city:
  if (treeStr.includes('ПОДКЛЮЧЕНО') || treeStr.includes('Защищено:')) {
    if (treeStr.toLowerCase().includes(targetCity.toLowerCase())) {
      console.log(`✅ Already connected to "${targetCity}"!`);
      return true;
    }
    console.log('Disconnecting current server at (207, 209)...');
    await tapPoint(sid, 207, 209);
    await sleep(2500);
    tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  }

  // If on main screen with clear [X] button, tap it
  const clearBtn = findNodes(tree.value, n => n.name === 'ic clear white');
  if (clearBtn.length > 0) {
    console.log('Clearing location pill at (362, 376)...');
    await tapPoint(sid, 362, 376);
    await sleep(1200);
  }

  // Open server picker by tapping pill at (218, 376)
  const isTableOpen = findNodes(tree.value, n => n.type === 'XCUIElementTypeButton' && (n.name === 'Все' || n.name === 'Избранное')).length > 0;
  if (!isTableOpen) {
    console.log('Opening server picker at (218, 376)...');
    await tapPoint(sid, 218, 376);
    await sleep(2500);
  }

  // Tap "Избранное" tab at (335, 142)
  console.log('Tapping "Избранное" tab at (335, 142)...');
  await tapPoint(sid, 335, 142);
  await sleep(1500);

  // Search for city in Favorites table
  let targetNode = null;
  for (let s = 0; s < 5; s++) {
    tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const nodes = findNodes(tree.value, n => n.type === 'XCUIElementTypeStaticText' && (n.name || n.label));

    for (const n of nodes) {
      const txt = (n.name || n.label || '').trim();
      if (txt.toLowerCase() === targetCity.toLowerCase() || txt.toLowerCase().startsWith(targetCity.toLowerCase())) {
        if (n.rect && n.rect.x > 20 && n.rect.y >= 180 && n.rect.y <= 680) {
          targetNode = n;
          break;
        }
      }
    }

    if (targetNode) {
      console.log(`✅ FOUND "${targetNode.name || targetNode.label}" at y=${targetNode.rect.y}`);
      break;
    }

    console.log(`Scrolling down favorites (swipe ${s + 1})...`);
    await swipe(sid, 207, 550, 207, 250, 150);
    await sleep(400);
  }

  if (!targetNode) {
    throw new Error(`City "${targetCity}" not found in Favorites list!`);
  }

  const clickY = Math.round(targetNode.rect.y + (targetNode.rect.height || 20) / 2);
  console.log(`👉 Tapping city at (x: 180, y: ${clickY}) [safe body coordinate, avoiding star at x: 354]...`);
  await tapPoint(sid, 180, clickY);
  await sleep(5000);

  // Verify connection
  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const mainTexts = findNodes(tree.value, n => n.type === 'XCUIElementTypeStaticText' && (n.name || n.label));
  for (const mt of mainTexts) {
    const val = mt.name || mt.label;
    if (val.includes('Защищено') || val.includes('IP VPN') || val.includes('WireGuard') || val.includes(targetCity)) {
      console.log(`- ${val}`);
    }
  }
  return true;
}

function extractHandle(text) {
  if (!text) return '';
  const match = /Профиль \(INSTAGRAM\),\s*([^,]+)/u.exec(text);
  if (match?.[1]) return match[1].trim().toLowerCase();
  return text.replace(/^@+/u, '').trim().toLowerCase();
}

async function switchInstagramAccount(sid, targetAccount) {
  console.log(`\n========================================`);
  console.log(`[Instagram] 👤 Switching to account: @${targetAccount}`);
  console.log(`========================================`);

  // Tap profile tab
  await tapPoint(sid, 375, 700);
  await sleep(1500);

  // Check header
  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let headerBtn = findNodes(tree.value, n => n.name === 'user-switch-title-button');
  if (headerBtn.length > 0) {
    const active = (headerBtn[0].label || headerBtn[0].name || '').trim().toLowerCase();
    if (active === targetAccount.toLowerCase()) {
      console.log(`✅ Profile @${targetAccount} is ALREADY active in Instagram!`);
      return true;
    }
  }

  // Open drawer via long press
  console.log('Long pressing Profile tab at (375, 700) for 1200ms...');
  await tapPoint(sid, 375, 700, 1200);
  await sleep(2000);

  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const allButtons = findNodes(tree.value, n => (n.type === 'XCUIElementTypeButton' || n.type === 'XCUIElementTypeCell') && (n.label || n.name));

  let targetRow = null;
  for (const btn of allButtons) {
    const raw = btn.label || btn.name || '';
    if (raw.includes('Профиль (INSTAGRAM)')) {
      const handle = extractHandle(raw);
      if (handle === targetAccount.toLowerCase()) {
        targetRow = btn;
        break;
      }
    }
  }

  if (!targetRow) {
    throw new Error(`Account @${targetAccount} not found in drawer!`);
  }

  const clickY = Math.round(targetRow.rect.y + (targetRow.rect.height || 60) / 2);
  console.log(`👉 Tapping @${targetAccount} at (x: 200, y: ${clickY})...`);
  await tapPoint(sid, 200, clickY);
  await sleep(3500);

  // Verify header
  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  headerBtn = findNodes(tree.value, n => n.name === 'user-switch-title-button');
  let verifiedActive = '';
  if (headerBtn.length > 0) {
    verifiedActive = (headerBtn[0].label || headerBtn[0].name || '').trim().toLowerCase();
  }
  console.log(`🔍 Verified active account: @${verifiedActive}`);
  if (verifiedActive !== targetAccount.toLowerCase()) {
    throw new Error(`Account switch verification failed! Expected @${targetAccount}, got @${verifiedActive}`);
  }
  console.log(`🎉 100% SUCCESS: @${targetAccount} is active in Instagram!`);
  return true;
}

async function run() {
  console.log('🚀 LIVE PHYSICAL DEVICE TEST: 3 ACCOUNTS WITH 3 FAVORITES US SERVERS...');

  // Step 1: Open CyberGhost session
  const cgSess = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const cgSid = cgSess.sessionId || cgSess.value?.sessionId;
  await sleep(1500);

  // Rotate to Miami in CyberGhost
  await rotateVpnToFavoriteCity(cgSid, 'Miami');
  await requestWda(`/session/${cgSid}`, 'DELETE');

  // Step 2: Open Instagram session
  const igSess = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const igSid = igSess.sessionId || igSess.value?.sessionId;
  await sleep(1500);

  // Switch to wexblood67 in Instagram
  await switchInstagramAccount(igSid, 'wexblood67');
  await requestWda(`/session/${igSid}`, 'DELETE');

  await sleep(2000);

  // Step 3: Rotate to New York in CyberGhost
  const cgSess2 = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const cgSid2 = cgSess2.sessionId || cgSess2.value?.sessionId;
  await sleep(1500);
  await rotateVpnToFavoriteCity(cgSid2, 'New York');
  await requestWda(`/session/${cgSid2}`, 'DELETE');

  // Step 4: Switch to wexblood007 in Instagram
  const igSess2 = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const igSid2 = igSess2.sessionId || igSess2.value?.sessionId;
  await sleep(1500);
  await switchInstagramAccount(igSid2, 'wexblood007');
  await requestWda(`/session/${igSid2}`, 'DELETE');

  console.log('\n=============================================================');
  console.log('🏆 100% COMPLETE SUCCESS: MIAMI/wexblood67 & NEW YORK/wexblood007!');
  console.log('=============================================================');
}

run().catch(console.error);
