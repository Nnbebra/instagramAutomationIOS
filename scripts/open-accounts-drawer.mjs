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

  // Tap user-switch-title-button at (x: 207, y: 45)
  console.log('Tapping user-switch-title-button at (x: 207, y: 45)...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_user_switch', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 45 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  const ssRes = await requestWda(`/session/${sid}/screenshot`, 'GET');
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  fs.writeFileSync(path.join(outDir, 'accounts_drawer_open.png'), Buffer.from(ssRes.value, 'base64'));

  const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const texts = findNodes(treeRes.value, n => (n.label || n.name) && n.rect);
  console.log('=== ACCOUNTS IN DRAWER ===');
  for (const t of texts) {
    if (t.type === 'XCUIElementTypeButton' || t.type === 'XCUIElementTypeCell' || t.type === 'XCUIElementTypeStaticText') {
      if (t.name?.includes('wexblood') || t.label?.includes('wexblood') || t.name?.includes('Профиль') || t.label?.includes('Профиль') || t.rect.y > 300) {
        console.log(`- [${t.type}] name="${t.name}" label="${t.label}" value="${t.value}" rect=${JSON.stringify(t.rect)}`);
      }
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
