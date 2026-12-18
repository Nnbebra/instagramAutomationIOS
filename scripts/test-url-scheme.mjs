async function main() {
  const base = 'http://127.0.0.1:8100';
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

  console.log('Testing URL scheme: App-Prefs:DISPLAY ...');
  const res = await fetch(`${base}/session/${sid}/url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'App-Prefs:DISPLAY' }),
  });
  console.log('Result:', await res.json());

  await new Promise(r => setTimeout(r, 1000));
  const appInfo = await fetch(`${base}/session/${sid}/wda/activeAppInfo`).then(r => r.json());
  console.log('Active app:', appInfo);
}

main().catch(console.error);
