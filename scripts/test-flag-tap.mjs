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

  // Let's test tapping at different x coordinates on y=375:
  // x=100 (flag), x=200 (text), x=300 (text right), x=365 (clear)
  console.log('Testing tap at (x: 100, y: 375)...');
  await requestWda(`/session/${sid}/wda/tap/nil`, 'POST', { x: 100, y: 375 });
  await sleep(1500);

  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  fs.writeFileSync(path.join(outDir, 'cg_test_tap_100.png'), Buffer.from(ss.value, 'base64'));

  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  console.log('Has Стран after tap 100:', JSON.stringify(treeRes).includes('Стран'));

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
