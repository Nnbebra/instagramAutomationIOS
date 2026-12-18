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

  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let treeStr = JSON.stringify(treeRes);

  // 1. If not in table, open it
  if (!treeStr.includes('Стран')) {
    if (treeStr.includes('ic clear white')) {
      console.log('Clearing location first...');
      await requestWda(`/session/${sid}/actions`, 'POST', {
        actions: [{
          type: 'pointer', id: 'clear', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: 362, y: 376 },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      });
      await sleep(1200);
    }
    console.log('Tapping (218, 376) to open table...');
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: 'open_tab', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 218, y: 376 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(2500);
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    treeStr = JSON.stringify(treeRes);
  }

  console.log('Table open state:', treeStr.includes('Стран'));

  // 2. Fast scroll 10 times in table
  console.log('Fast scrolling 10 times...');
  for (let i = 0; i < 10; i++) {
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `fast_scroll_${i}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 620 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 20 },
          { type: 'pointerMove', duration: 120, x: 207, y: 150 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(200);
  }

  // 3. Find visible USA cell
  console.log('Finding visible USA cell...');
  let usaCell = null;
  for (let step = 0; step < 8; step++) {
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const cells = findNodes(treeRes.value, n => n.type === 'XCUIElementTypeCell');
    for (const cell of cells) {
      const isUsa = (cell.name?.includes('Соединенные Штаты') || cell.label?.includes('Соединенные Штаты'))
        || findNodes(cell, cn => (cn.name === 'Соединенные Штаты Америки' || cn.label === 'Соединенные Штаты Америки')).length > 0;
      if (isUsa && cell.rect?.y >= 120 && cell.rect?.y <= 650) {
        usaCell = cell;
        console.log(`Found visible USA cell at y=${cell.rect.y}`);
        break;
      }
    }
    if (usaCell) break;

    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `fine_scroll_${step}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 450 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 30 },
          { type: 'pointerMove', duration: 200, x: 207, y: 250 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(350);
  }

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_usa_scrolled_confirmed_3.png'), Buffer.from(ss.value, 'base64'));

  if (usaCell) {
    const centerY = Math.round(usaCell.rect.y + (usaCell.rect.height || 60) / 2);
    console.log(`Tapping chevron at (x: 374, y: ${centerY})...`);
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: 'tap_chev', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 374, y: centerY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(2500);

    ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
    fs.writeFileSync(path.join(outDir, 'cg_usa_cities_revealed_3.png'), Buffer.from(ss.value, 'base64'));

    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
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
