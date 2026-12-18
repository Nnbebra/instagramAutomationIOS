import fs from 'node:fs/promises';

async function main() {
  const base = 'http://127.0.0.1:8100';

  // 1. Session
  const statusRes = await fetch(`${base}/status`).then(r => r.json());
  let sid = statusRes.sessionId || statusRes.value?.sessionId;
  if (!sid) {
    const s = await fetch(`${base}/session`, {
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
    }).then(r => r.json());
    sid = s.sessionId || s.value?.sessionId;
  }
  console.log('Session ID:', sid);

  // We are currently on Display & Text Size screen (from previous step)
  // Let's find "Понижение точки белого" switch
  const wpCell = await fetch(`${base}/session/${sid}/element`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: 'predicate string',
      value: 'label CONTAINS[c] "Понижение точки белого" OR name CONTAINS[c] "Понижение точки белого"',
    }),
  }).then(r => r.json());

  console.log('WP Cell:', wpCell.value);

  // Let's find switches on this screen
  const switches = await fetch(`${base}/session/${sid}/elements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: 'class name',
      value: 'XCUIElementTypeSwitch',
    }),
  }).then(r => r.json());

  console.log(`Found ${switches.value?.length || 0} switches:`);
  for (const sw of switches.value || []) {
    const elId = sw.ELEMENT;
    const name = await fetch(`${base}/session/${sid}/element/${elId}/attribute/name`).then(r => r.json());
    const val = await fetch(`${base}/session/${sid}/element/${elId}/attribute/value`).then(r => r.json());
    console.log(`- Switch "${name.value}": value=${val.value}`);
  }

  // Find specifically the "Понижение точки белого" switch
  const targetSwitch = await fetch(`${base}/session/${sid}/element`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: 'predicate string',
      value: 'type == "XCUIElementTypeSwitch" AND (name CONTAINS[c] "Понижение точки белого" OR label CONTAINS[c] "Понижение точки белого")',
    }),
  }).then(r => r.json());

  console.log('Target White Point switch:', targetSwitch.value);

  if (targetSwitch.value?.ELEMENT) {
    const elId = targetSwitch.value.ELEMENT;
    const currentVal = await fetch(`${base}/session/${sid}/element/${elId}/attribute/value`).then(r => r.json());
    console.log('Current value before click:', currentVal.value);

    console.log('Toggling switch...');
    await fetch(`${base}/session/${sid}/element/${elId}/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await new Promise(r => setTimeout(r, 1200));

    const newVal = await fetch(`${base}/session/${sid}/element/${elId}/attribute/value`).then(r => r.json());
    console.log('New value after click:', newVal.value);

    // Save screenshot
    const scr = await fetch(`${base}/screenshot`).then(r => r.json());
    if (scr.value) {
      await fs.writeFile('/tmp/white_point_toggled.png', Buffer.from(scr.value, 'base64'));
      console.log('Saved /tmp/white_point_toggled.png');
    }
  }
}

main().catch(console.error);
