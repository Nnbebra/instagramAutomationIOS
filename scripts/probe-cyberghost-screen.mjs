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

async function run() {
  console.log('Starting probe session...');
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  // Let's dump current screen elements
  const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const texts = findNodes(treeRes.value, n => (n.type === 'XCUIElementTypeStaticText' || n.type === 'XCUIElementTypeCell') && (n.label || n.name));
  console.log('=== ELEMENTS ON SCREEN ===');
  for (const t of texts) {
    console.log(`- [${t.type}] "${t.label || t.name}" rect=${JSON.stringify(t.rect)}`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
