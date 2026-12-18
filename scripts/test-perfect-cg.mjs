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

async function tapPoint(sid, x, y, dur = 80) {
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `tap_${Date.now()}_${Math.random()}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: dur },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function swipe(sid, fromX, fromY, toX, toY, dur = 150) {
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `swipe_${Date.now()}_${Math.random()}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 20 },
        { type: 'pointerMove', duration: dur, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function ensureCountriesTable(sid) {
  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let treeStr = JSON.stringify(treeRes);

  if (treeStr.includes('Стран') && !treeStr.includes('Все')) {
    console.log('Returning back from cities list to countries table...');
    await tapPoint(sid, 40, 56);
    await sleep(1500);
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    treeStr = JSON.stringify(treeRes);
  }

  if (treeStr.includes('Все') && treeStr.includes('Стран')) {
    console.log('Already in countries table!');
    return;
  }

  if (treeStr.includes('ic clear white')) {
    console.log('Clearing location with [X]...');
    await tapPoint(sid, 362, 376);
    await sleep(1000);
  }
  console.log('Tapping location pill at (218, 376)...');
  await tapPoint(sid, 218, 376);
  await sleep(2500);
}

async function selectUsServer(targetCityKeyword) {
  console.log(`\n=== SELECTING US SERVER: ${targetCityKeyword} ===`);
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  await ensureCountriesTable(sid);

  // Step-by-step scroll down to USA
  console.log('Searching for visible USA row...');
  let usaRow = null;
  for (let s = 0; s < 15; s++) {
    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const matches = findNodes(treeRes.value, n => {
      const txt = (n.name || n.label || '').trim();
      return (txt === 'Соединенные Штаты Америки' || txt === 'Соединенные Штаты')
        && n.rect?.x > 20
        && n.rect?.y >= 168
        && n.rect?.y <= 650;
    });

    if (matches.length > 0) {
      usaRow = matches[0];
      console.log(`✅ FOUND VISIBLE USA row on swipe ${s} at x=${usaRow.rect.x}, y=${usaRow.rect.y}`);
      break;
    }

    console.log(`Swipe down ${s}...`);
    await swipe(sid, 207, 580, 207, 200, 150);
    await sleep(350);
  }

  if (usaRow) {
    const centerY = Math.round(usaRow.rect.y + (usaRow.rect.height || 20) / 2);
    console.log(`Tapping chevron arrow at (x: 382, y: ${centerY})...`);
    await tapPoint(sid, 382, centerY);
    await sleep(2500);

    const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const cityTexts = findNodes(treeRes.value, n => n.type === 'XCUIElementTypeStaticText' && n.rect?.y >= 100);
    console.log('=== REAL US CITIES REVEALED ===');
    for (const ct of cityTexts) {
      const name = ct.name || ct.label;
      if (name && !name.includes('Стран') && !name.includes('MOVISTAR')) {
        console.log(`- "${name}" at y=${ct.rect.y}`);
      }
    }

    // Match target city
    const target = cityTexts.find(ct => (ct.name || ct.label)?.toLowerCase().includes(targetCityKeyword.toLowerCase()));
    if (target) {
      const clickY = Math.round(target.rect.y + 15);
      console.log(`Tapping "${target.name || target.label}" at (x: 180, y: ${clickY})...`);
      await tapPoint(sid, 180, clickY);
      await sleep(4000);
      console.log(`✅ Successfully selected and initiated connection to ${targetCityKeyword}!`);
    } else {
      console.error(`❌ Target city ${targetCityKeyword} not found in cities list!`);
    }
  }

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, `cg_selected_${targetCityKeyword}.png`), Buffer.from(ss.value, 'base64'));

  await requestWda(`/session/${sid}`, 'DELETE');
}

async function run() {
  await selectUsServer('Miami');
  await sleep(2000);
  await selectUsServer('New York');
}

run().catch(console.error);
