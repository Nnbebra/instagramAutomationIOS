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

  // Find StaticText with predicate
  const findRes = await requestWda(`/session/${sid}/elements`, 'POST', {
    using: '-ios predicate string',
    value: 'type == "XCUIElementTypeStaticText" AND (name CONTAINS[c] "Штаты" OR name CONTAINS[c] "местоположение" OR name CONTAINS[c] "States")',
  });
  console.log('Find StaticText result:', findRes);

  if (findRes.value && findRes.value.length > 0) {
    const elId = findRes.value[0].ELEMENT || Object.values(findRes.value[0])[0];
    console.log('Clicking StaticText element ID:', elId);
    const clickRes = await requestWda(`/session/${sid}/element/${elId}/click`, 'POST', {});
    console.log('Click result:', clickRes);
  }

  await sleep(2000);

  const ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  fs.writeFileSync(path.join(outDir, 'cg_clicked_static_text.png'), Buffer.from(ss.value, 'base64'));
  console.log('Saved screenshot to cg_clicked_static_text.png');

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
