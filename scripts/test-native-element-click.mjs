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

async function run() {
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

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

  // 1. Find element "Лучшее местоположение" using predicate
  const findRes = await requestWda(`/session/${sid}/element`, 'POST', {
    using: '-ios predicate string',
    value: 'name == "Лучшее местоположение" OR label == "Лучшее местоположение"',
  });

  console.log('Find element result:', findRes);
  const elemId = findRes.value?.ELEMENT || Object.values(findRes.value || {})[0];

  if (elemId) {
    console.log(`Clicking element ID ${elemId}...`);
    await requestWda(`/session/${sid}/element/${elemId}/click`, 'POST', {});
    await sleep(2500);
  }

  // Check if table opened
  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let tabNodes = findNodes(tree.value, n => n.type === 'XCUIElementTypeButton' && (n.name === 'Все' || n.name === 'Избранное'));
  console.log('Tab buttons after click:', tabNodes.map(t => ({ name: t.name, rect: t.rect })));

  // Click "Избранное" tab element
  const favElemRes = await requestWda(`/session/${sid}/element`, 'POST', {
    using: '-ios predicate string',
    value: 'name == "Избранное" OR label == "Избранное"',
  });
  const favElemId = favElemRes.value?.ELEMENT || Object.values(favElemRes.value || {})[0];
  if (favElemId) {
    console.log(`Clicking "Избранное" tab element ID ${favElemId}...`);
    await requestWda(`/session/${sid}/element/${favElemId}/click`, 'POST', {});
    await sleep(2000);
  }

  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_favorites_opened_native.png'), Buffer.from(ss.value, 'base64'));

  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let textNodes = findNodes(tree.value, n => n.type === 'XCUIElementTypeStaticText' && n.rect && n.rect.y >= 180);
  console.log('=== CITIES IN FAVORITES ===');
  for (const t of textNodes) {
    console.log(`- ${t.name || t.label} at y=${t.rect.y}`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
