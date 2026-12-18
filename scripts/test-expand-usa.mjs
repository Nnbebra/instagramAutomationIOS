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
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  // If in cities list (showing Australia or any city), tap < Стран back
  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let treeStr = JSON.stringify(treeRes);
  if (treeStr.includes('Стран') && !treeStr.includes('Все')) {
    console.log('Tapping back button < Стран...');
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: 'tap_back', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 40, y: 56 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(1500);
  }

  // Scroll down until we find exact "Соединенные Штаты Америки"
  console.log('Scrolling down to exact "Соединенные Штаты Америки"...');
  let usaNode = null;
  for (let swipe = 0; swipe < 12; swipe++) {
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const matches = findNodes(treeRes.value, n => {
      const txt = (n.name || n.label || '').trim();
      return (txt === 'Соединенные Штаты Америки' || txt === 'Соединенные Штаты' || txt === 'United States') && n.rect?.y >= 140 && n.rect?.y <= 650;
    });

    if (matches.length > 0) {
      usaNode = matches[0];
      console.log(`Found USA row on swipe ${swipe}:`, JSON.stringify(usaNode.rect));
      break;
    }

    console.log(`Swipe ${swipe}...`);
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `scroll_${swipe}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 550 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 30 },
          { type: 'pointerMove', duration: 150, x: 207, y: 200 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(400);
  }

  if (usaNode) {
    const centerY = Math.round(usaNode.rect.y + usaNode.rect.height / 2);
    console.log(`Tapping USA chevron at (x: 382, y: ${centerY})...`);
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: 'tap_chev', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 382, y: centerY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(2000);

    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const cityTexts = findNodes(treeRes.value, n => (n.type === 'XCUIElementTypeStaticText' || n.type === 'XCUIElementTypeCell') && n.rect?.y >= 100);
    console.log('=== REAL US CITIES FOUND ===');
    for (const ct of cityTexts) {
      const name = ct.name || ct.label;
      if (name && !name.includes('Стран') && !name.includes('MOVISTAR')) {
        console.log(`- "${name}" at y=${ct.rect.y}`);
      }
    }

    // Target New York
    const ny = cityTexts.find(ct => (ct.name || ct.label)?.includes('New York') || (ct.name || ct.label)?.includes('Нью-Йорк'));
    if (ny) {
      const clickY = Math.round(ny.rect.y + 15);
      console.log(`Tapping New York at (x: 180, y: ${clickY})...`);
      await requestWda(`/session/${sid}/actions`, 'POST', {
        actions: [{
          type: 'pointer', id: 'tap_ny', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: 180, y: clickY },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      });
      await sleep(3500);
    }
  }

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_after_ny_connect.png'), Buffer.from(ss.value, 'base64'));

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
