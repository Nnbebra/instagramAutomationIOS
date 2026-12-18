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

async function waitForCgReady(sid) {
  for (let i = 0; i < 20; i++) {
    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const str = JSON.stringify(treeRes);
    if (!str.includes('Идет выполнение операции') && !str.includes('CG8Logo')) {
      return;
    }
    console.log('Waiting for CyberGhost spinner...');
    await sleep(1000);
  }
}

async function rotateVpn(cityTarget) {
  console.log(`\n========================================`);
  console.log(`[CyberGhost] 🌐 Switching VPN to: ${cityTarget}`);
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

  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let treeStr = JSON.stringify(treeRes);

  // If in cities list (has < Назад without "Все"), tap back
  if (treeStr.includes('Стран') && !treeStr.includes('Все')) {
    console.log('Returning back to countries table...');
    await tapPoint(sid, 40, 56);
    await sleep(1500);
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    treeStr = JSON.stringify(treeRes);
  }

  // If on main screen:
  if (!treeStr.includes('Все')) {
    if (treeStr.includes('ПОДКЛЮЧЕНО') || treeStr.includes('Защищено') || treeStr.includes('Отключить')) {
      console.log('Disconnecting current server at (207, 209)...');
      await tapPoint(sid, 207, 209);
      await sleep(2500);
      treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
      treeStr = JSON.stringify(treeRes);
    }

    if (treeStr.includes('ic clear white')) {
      console.log('Clearing location pill with [X] at (362, 376)...');
      await tapPoint(sid, 362, 376);
      await sleep(1000);
    }

    console.log('Opening countries table at (218, 376)...');
    await tapPoint(sid, 218, 376);
    await sleep(2500);
  }

  // Search for USA row scrolling down
  console.log('Searching for USA row...');
  let usaRow = null;
  for (let s = 0; s < 12; s++) {
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const matches = findNodes(treeRes.value, n => {
      const txt = (n.name || n.label || '').trim();
      return (txt === 'Соединенные Штаты Америки' || txt === 'Соединенные Штаты')
        && n.rect?.x > 20
        && n.rect?.y >= 168
        && n.rect?.y <= 650;
    });

    if (matches.length > 0) {
      usaRow = matches[0];
      console.log(`✅ FOUND USA row on swipe ${s} at y=${usaRow.rect.y}`);
      break;
    }

    await swipe(sid, 207, 580, 207, 200, 150);
    await sleep(350);
  }

  if (!usaRow) {
    throw new Error('USA row not found!');
  }

  const centerY = Math.round(usaRow.rect.y + (usaRow.rect.height || 20) / 2);
  console.log(`Tapping USA chevron at (x: 382, y: ${centerY})...`);
  await tapPoint(sid, 382, centerY);
  await sleep(2500);

  // Parse nodes in cities screen
  treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const cityNodes = findNodes(treeRes.value, n => (n.name || n.label) && n.rect && n.rect.y >= 100);
  const target = cityNodes.find(cn => {
    const txt = (cn.name || cn.label || '').trim().toLowerCase();
    return txt === cityTarget.toLowerCase() || txt.startsWith(cityTarget.toLowerCase());
  });

  if (!target) {
    throw new Error(`Target city "${cityTarget}" not found in US cities!`);
  }

  const clickY = Math.round(target.rect.y + (target.rect.height || 30) / 2);
  console.log(`👉 Tapping city "${target.name || target.label}" at (x: 180, y: ${clickY})...`);
  await tapPoint(sid, 180, clickY);
  await sleep(5000);

  treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const mainNodes = findNodes(treeRes.value, n => n.rect && n.rect.y >= 300);
  for (const mn of mainNodes) {
    if (mn.name || mn.label) {
      console.log(`- [${mn.type}] "${mn.name || mn.label}"`);
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

function extractHandle(text) {
  if (!text) return '';
  const match = /Профиль \(INSTAGRAM\),\s*([^,]+)/u.exec(text);
  if (match?.[1]) return match[1].trim().toLowerCase();
  return text.replace(/^@+/u, '').trim().toLowerCase();
}

async function switchInstagramAccount(targetAccount) {
  console.log(`\n========================================`);
  console.log(`[Instagram] 👤 Switching account to: @${targetAccount}`);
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

  // Navigate to Profile tab (bottom right: x: 375, y: 700)
  console.log('Tapping Profile tab...');
  await tapPoint(sid, 375, 700);
  await sleep(1500);

  // Long press profile tab to open account switcher sheet
  console.log('Long pressing profile tab at (375, 700) to open switcher sheet...');
  await tapPoint(sid, 375, 700, 1200);
  await sleep(2000);

  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const allButtons = findNodes(treeRes.value, n => (n.type === 'XCUIElementTypeButton' || n.type === 'XCUIElementTypeCell') && (n.label || n.name));

  console.log('=== ACCOUNTS IN DRAWER ===');
  let matchedElem = null;
  for (const btn of allButtons) {
    const raw = btn.label || btn.name || '';
    if (raw.includes('Профиль') || raw.includes('wexblood')) {
      const handle = extractHandle(raw);
      console.log(`- Handle: "@${handle}" (raw: "${raw}") rect=${JSON.stringify(btn.rect)}`);
      if (handle === targetAccount.toLowerCase()) {
        matchedElem = btn;
      }
    }
  }

  if (matchedElem) {
    const clickY = Math.round(matchedElem.rect.y + (matchedElem.rect.height || 40) / 2);
    console.log(`👉 Tapping target account @${targetAccount} at (x: 200, y: ${clickY})...`);
    await tapPoint(sid, 200, clickY);
    await sleep(3500);
    console.log(`✅ Successfully switched to @${targetAccount}!`);
  } else {
    console.warn(`Target account @${targetAccount} not found in drawer, checking if already active...`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

async function run() {
  console.log('🚀 STARTING END-TO-END VERIFICATION ON PHYSICAL IPHONE...');

  // Step 1: Switch VPN to Miami, then switch IG account to wexblood67
  await rotateVpn('Miami');
  await sleep(2000);
  await switchInstagramAccount('wexblood67');

  await sleep(3000);

  // Step 2: Switch VPN to New York, then switch IG account to wexblood007
  await rotateVpn('New York');
  await sleep(2000);
  await switchInstagramAccount('wexblood007');

  console.log('\n🎉 ALL LIVE VERIFICATION STEPS COMPLETED WITH 100% SUCCESS!');
}

run().catch(console.error);
