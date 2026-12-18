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

async function run() {
  console.log('Testing WDA status...');
  const status = await requestWda('/status');
  console.log('WDA Status:', status.value?.state || status.value?.message || status);

  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;
  console.log('Session ID:', sid);

  // Take screenshot
  const ssRes = await requestWda(`/session/${sid}/screenshot`, 'GET');
  if (ssRes.value) {
    const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
    fs.mkdirSync(outDir, { recursive: true });
    const imgPath = path.join(outDir, 'live_test_screen.png');
    fs.writeFileSync(imgPath, Buffer.from(ssRes.value, 'base64'));
    console.log('Saved screenshot to:', imgPath);
  }

  // Dump hierarchy
  const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const texts = findNodes(treeRes.value, n => (n.label || n.name) && n.rect);
  console.log('=== INSTAGRAM SCREEN ELEMENTS ===');
  for (const t of texts) {
    if (t.type === 'XCUIElementTypeButton' || t.type === 'XCUIElementTypeStaticText' || t.type === 'XCUIElementTypeNavigationBar') {
      console.log(`- [${t.type}] name="${t.name}" label="${t.label}" value="${t.value}" rect=${JSON.stringify(t.rect)}`);
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
