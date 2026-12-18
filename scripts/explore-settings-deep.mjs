import fs from 'node:fs/promises';

async function main() {
  const base = 'http://127.0.0.1:8100';

  // 1. Create session
  console.log('Creating session...');
  const sessRes = await fetch(`${base}/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          platformName: 'iOS',
          'appium:automationName': 'XCUITest',
          udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
        },
      },
    }),
  });
  const sessData = await sessRes.json();
  const sid = sessData.sessionId || sessData.value?.sessionId;
  console.log('Session ID:', sid);

  // 2. Terminate Preferences first to guarantee fresh root state
  await fetch(`${base}/session/${sid}/wda/apps/terminate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleId: 'com.apple.Preferences' }),
  });
  await new Promise(r => setTimeout(r, 600));

  // 3. Launch Preferences
  await fetch(`${base}/session/${sid}/wda/apps/launch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleId: 'com.apple.Preferences' }),
  });
  await new Promise(r => setTimeout(r, 1200));

  // 4. Save screenshot of root Preferences
  const scr1 = await fetch(`${base}/screenshot`).then(r => r.json());
  if (scr1.value) {
    await fs.writeFile('/tmp/pref_root.png', Buffer.from(scr1.value, 'base64'));
    console.log('Saved /tmp/pref_root.png');
  }

  // 5. Look for "Универсальный доступ"
  let accElem = await fetch(`${base}/session/${sid}/element`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: 'predicate string',
      value: 'label CONTAINS[c] "Универсальный доступ" OR name CONTAINS[c] "Универсальный доступ"',
    }),
  }).then(r => r.json());

  console.log('Accessibility element query 1:', accElem.value ? 'FOUND' : 'NOT FOUND');

  if (!accElem.value?.ELEMENT) {
    // Scroll down
    console.log('Scrolling down to find Accessibility...');
    await fetch(`${base}/session/${sid}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actions: [{
          type: 'pointer',
          id: 'scroll1',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: 207, y: 550 },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerMove', duration: 300, x: 207, y: 250 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      }),
    });
    await new Promise(r => setTimeout(r, 800));

    accElem = await fetch(`${base}/session/${sid}/element`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        using: 'predicate string',
        value: 'label CONTAINS[c] "Универсальный доступ" OR name CONTAINS[c] "Универсальный доступ"',
      }),
    }).then(r => r.json());
    console.log('Accessibility element query 2:', accElem.value ? 'FOUND' : 'NOT FOUND');
  }

  if (accElem.value?.ELEMENT) {
    console.log('Clicking Accessibility...');
    await fetch(`${base}/session/${sid}/element/${accElem.value.ELEMENT}/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await new Promise(r => setTimeout(r, 1200));

    // Screenshot of Accessibility page
    const scr2 = await fetch(`${base}/screenshot`).then(r => r.json());
    if (scr2.value) {
      await fs.writeFile('/tmp/pref_acc.png', Buffer.from(scr2.value, 'base64'));
      console.log('Saved /tmp/pref_acc.png');
    }

    // Find "Дисплей и размер текста"
    const dispTextElem = await fetch(`${base}/session/${sid}/element`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        using: 'predicate string',
        value: 'label CONTAINS[c] "Дисплей и размер текста" OR name CONTAINS[c] "Дисплей и размер текста"',
      }),
    }).then(r => r.json());
    console.log('Display & Text Size element:', dispTextElem.value ? 'FOUND' : 'NOT FOUND');

    if (dispTextElem.value?.ELEMENT) {
      console.log('Clicking Display & Text Size...');
      await fetch(`${base}/session/${sid}/element/${dispTextElem.value.ELEMENT}/click`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      await new Promise(r => setTimeout(r, 1200));

      // Screenshot of Display & Text Size page
      const scr3 = await fetch(`${base}/screenshot`).then(r => r.json());
      if (scr3.value) {
        await fs.writeFile('/tmp/pref_disp_text.png', Buffer.from(scr3.value, 'base64'));
        console.log('Saved /tmp/pref_disp_text.png');
      }

      // Scroll down to find "Понижение точки белого"
      console.log('Scrolling down inside Display & Text Size...');
      for (let s = 1; s <= 2; s++) {
        await fetch(`${base}/session/${sid}/actions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            actions: [{
              type: 'pointer',
              id: 'scroll-dt-' + s,
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: 207, y: 550 },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 100 },
                { type: 'pointerMove', duration: 300, x: 207, y: 200 },
                { type: 'pointerUp', button: 0 },
              ],
            }],
          }),
        });
        await new Promise(r => setTimeout(r, 800));
      }

      const scr4 = await fetch(`${base}/screenshot`).then(r => r.json());
      if (scr4.value) {
        await fs.writeFile('/tmp/pref_white_point.png', Buffer.from(scr4.value, 'base64'));
        console.log('Saved /tmp/pref_white_point.png');
      }

      // Look for White Point switch
      const wpSwitch = await fetch(`${base}/session/${sid}/element`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          using: 'predicate string',
          value: 'label CONTAINS[c] "Понижение точки белого" OR name CONTAINS[c] "Понижение точки белого"',
        }),
      }).then(r => r.json());
      console.log('White Point element:', wpSwitch.value ? JSON.stringify(wpSwitch.value) : 'NOT FOUND');
    }
  }

  // Finally press Home
  await fetch(`${base}/session/${sid}/wda/pressButton`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'home' }),
  });
}

main().catch(console.error);
