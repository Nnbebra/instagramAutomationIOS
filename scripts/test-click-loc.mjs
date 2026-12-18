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
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  // Find element with predicate: type == "XCUIElementTypeButton" AND name CONTAINS "Штаты"
  const findRes = await requestWda(`/session/${sid}/elements`, 'POST', {
    using: '-ios predicate string',
    value: 'type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Штаты" OR name CONTAINS[c] "States" OR name CONTAINS[c] "Лучшее")',
  });
  console.log('Find button result:', findRes);
  if (findRes.value && findRes.value.length > 0) {
    const elId = findRes.value[0].ELEMENT || Object.values(findRes.value[0])[0];
    console.log('Clicking element ID:', elId);
    await requestWda(`/session/${sid}/element/${elId}/click`, 'POST', {});
  } else {
    console.log('Tapping (x: 200, y: 376)...');
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: 'tap_btn', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 200, y: 376 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
  }

  await sleep(1500);

  const ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  fs.writeFileSync(path.join(outDir, 'cg_after_click_loc_btn.png'), Buffer.from(ss.value, 'base64'));
  console.log('Saved screenshot to cg_after_click_loc_btn.png');

  const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const allNodes = findNodes(treeRes.value, n => n.type === 'XCUIElementTypeTable' || n.type === 'XCUIElementTypeCell' || n.type === 'XCUIElementTypeNavigationBar');
  console.log('Nodes after click:', allNodes.map(n => ({ type: n.type, name: n.name, label: n.label, rect: n.rect })));

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
