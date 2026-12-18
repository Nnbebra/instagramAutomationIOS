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

async function findUsaRow(sid) {
  // First search scrolling down up to 8 swipes
  for (let s = 0; s < 8; s++) {
    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const matches = findNodes(treeRes.value, n => {
      const txt = (n.name || n.label || '').trim();
      return (txt === 'Соединенные Штаты Америки' || txt === 'Соединенные Штаты')
        && n.rect?.x > 20
        && n.rect?.y >= 168
        && n.rect?.y <= 650;
    });
    if (matches.length > 0) {
      console.log(`Found USA row scrolling down (swipe ${s}) at y=${matches[0].rect.y}`);
      return matches[0];
    }
    await swipe(sid, 207, 580, 207, 200, 150);
    await sleep(350);
  }

  // If not found, scroll all the way up and try again
  console.log('USA not found scrolling down, scrolling to top...');
  for (let u = 0; u < 8; u++) {
    await swipe(sid, 207, 200, 207, 580, 100);
    await sleep(150);
  }
  await sleep(500);

  for (let s = 0; s < 8; s++) {
    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const matches = findNodes(treeRes.value, n => {
      const txt = (n.name || n.label || '').trim();
      return (txt === 'Соединенные Штаты Америки' || txt === 'Соединенные Штаты')
        && n.rect?.x > 20
        && n.rect?.y >= 168
        && n.rect?.y <= 650;
    });
    if (matches.length > 0) {
      console.log(`Found USA row after rewind (swipe ${s}) at y=${matches[0].rect.y}`);
      return matches[0];
    }
    await swipe(sid, 207, 580, 207, 200, 150);
    await sleep(350);
  }
  return null;
}

async function selectVpnCity(sid, cityTarget) {
  console.log(`\n========================================`);
  console.log(`🎯 SELECTING VPN CITY: ${cityTarget}`);
  console.log(`========================================`);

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
    // Disconnect if active
    if (treeStr.includes('ПОДКЛЮЧЕНО') || treeStr.includes('Защищено') || treeStr.includes('Отключить')) {
      console.log('Currently connected -> Disconnecting first at (207, 209)...');
      await tapPoint(sid, 207, 209);
      await sleep(3000);
      treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
      treeStr = JSON.stringify(treeRes);
    }

    if (treeStr.includes('ic clear white')) {
      console.log('Clearing location with [X] at (362, 376)...');
      await tapPoint(sid, 362, 376);
      await sleep(1200);
    }

    console.log('Opening countries table from main screen at (218, 376)...');
    await tapPoint(sid, 218, 376);
    await sleep(2500);
  }

  const usaRow = await findUsaRow(sid);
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
  console.log('=== US CITIES ON SCREEN ===');
  for (const cn of cityNodes) {
    const txt = (cn.name || cn.label || '').trim();
    if (txt && !txt.includes('Стран') && !txt.includes('MOVISTAR') && !txt.includes('Соединенные Штаты')) {
      console.log(`- [${cn.type}] "${txt}" at rect=${JSON.stringify(cn.rect)}`);
    }
  }

  // Find target city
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

  // Check state on main screen
  treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const mainNodes = findNodes(treeRes.value, n => n.rect && n.rect.y >= 300);
  console.log('=== MAIN SCREEN AFTER SELECTION ===');
  for (const mn of mainNodes) {
    if (mn.name || mn.label) {
      console.log(`- [${mn.type}] "${mn.name || mn.label}"`);
    }
  }
}

async function run() {
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  await selectVpnCity(sid, 'Miami');
  await sleep(3000);
  await selectVpnCity(sid, 'New York');
  await sleep(3000);
  await selectVpnCity(sid, 'Washington');

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
