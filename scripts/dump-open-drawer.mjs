import http from 'node:http';
import fs from 'node:fs';

function requestWda(path, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 8100,
        path,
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

async function run() {
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  // Tap Profile Tab at (x: 375, y: 700)
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_profile_tab', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 375, y: 700 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  // Long press Profile Tab to summon drawer
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'long_press_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 375, y: 700 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 1200 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  // Dump tree while drawer is open
  const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const allNodes = findNodes(treeRes.value, n => n.name || n.label || n.value);
  console.log('=== ALL LABELED NODES WHILE DRAWER IS OPEN ===');
  for (const n of allNodes) {
    if (n.name?.includes('wexblood') || n.label?.includes('wexblood') || n.name?.includes('Профиль') || n.label?.includes('Профиль') || n.name?.includes('Центр аккаунтов') || n.label?.includes('Центр аккаунтов') || n.name?.includes('Добавить')) {
      console.log(`- [${n.type}] name="${n.name}" label="${n.label}" value="${n.value}" rect=${JSON.stringify(n.rect)}`);
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
