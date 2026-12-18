import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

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

  // Tap Profile Tab at bottom right (x: 375, y: 700)
  console.log('Tapping Profile Tab...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 375, y: 700 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  // Take screenshot of Profile tab
  const ss1 = await requestWda(`/session/${sid}/screenshot`, 'GET');
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  fs.writeFileSync(path.join(outDir, 'profile_tab.png'), Buffer.from(ss1.value, 'base64'));

  // Dump elements on Profile tab
  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let texts = findNodes(treeRes.value, n => (n.label || n.name) && n.rect);
  console.log('=== PROFILE TAB TOP ELEMENTS ===');
  for (const t of texts) {
    if (t.rect.y < 120) {
      console.log(`- [${t.type}] name="${t.name}" label="${t.label}" value="${t.value}" rect=${JSON.stringify(t.rect)}`);
    }
  }

  // Open account switcher (tap top-left user switcher button or long press profile tab)
  console.log('Tapping account switcher button at top left...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_switcher', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 80, y: 45 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  // Take screenshot of Account Switcher Drawer
  const ss2 = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'account_drawer.png'), Buffer.from(ss2.value, 'base64'));

  treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  texts = findNodes(treeRes.value, n => (n.label || n.name) && n.rect);
  console.log('=== DRAWER ELEMENTS ===');
  for (const t of texts) {
    console.log(`- [${t.type}] name="${t.name}" label="${t.label}" value="${t.value}" rect=${JSON.stringify(t.rect)}`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
