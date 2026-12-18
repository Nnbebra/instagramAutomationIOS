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

  // Let's scroll back to top first (5 swipes down)
  console.log('Scrolling back up to top of table...');
  for (let i = 0; i < 8; i++) {
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `scroll_up_${i}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 200 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 20 },
          { type: 'pointerMove', duration: 120, x: 207, y: 620 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(150);
  }

  await sleep(1000);

  // Now step-by-step scroll down and check for USA row on EACH swipe
  console.log('Searching for USA row with per-swipe detection...');
  let usaRow = null;
  for (let swipe = 0; swipe < 15; swipe++) {
    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const matches = findNodes(treeRes.value, n => {
      const txt = (n.name || n.label || '').trim();
      return (txt === 'Соединенные Штаты Америки' || txt === 'Соединенные Штаты') && n.rect?.y >= 168 && n.rect?.y <= 650;
    });

    if (matches.length > 0) {
      usaRow = matches[0];
      console.log(`✅ FOUND USA row on swipe ${swipe} at y=${usaRow.rect.y}`);
      break;
    }

    console.log(`Swipe ${swipe}...`);
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `scroll_down_${swipe}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 550 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 20 },
          { type: 'pointerMove', duration: 150, x: 207, y: 220 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(350);
  }

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_usa_scrolled_exact.png'), Buffer.from(ss.value, 'base64'));

  if (usaRow) {
    const centerY = Math.round(usaRow.rect.y + (usaRow.rect.height || 20) / 2);
    // In the row, star is at x ~330, right arrow is at x ~382
    console.log(`Tapping chevron arrow at (x: 382, y: ${centerY})...`);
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
    await sleep(2500);

    ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
    fs.writeFileSync(path.join(outDir, 'cg_usa_cities_exact.png'), Buffer.from(ss.value, 'base64'));

    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const cityTexts = findNodes(treeRes.value, n => n.type === 'XCUIElementTypeStaticText' && n.rect?.y >= 100);
    console.log('=== REAL US CITIES REVEALED ===');
    for (const ct of cityTexts) {
      const name = ct.name || ct.label;
      if (name && !name.includes('Стран') && !name.includes('MOVISTAR')) {
        console.log(`- "${name}" at y=${ct.rect.y}`);
      }
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
