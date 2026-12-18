import fs from 'node:fs';

async function main() {
  const statusRes = await fetch('http://127.0.0.1:8100/status').then(r => r.json());
  let sid = statusRes.sessionId;
  if (!sid) {
    const sRes = await fetch('http://127.0.0.1:8100/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        capabilities: {
          alwaysMatch: {
            platformName: 'iOS',
            'appium:automationName': 'XCUITest',
            udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c'
          }
        }
      })
    }).then(r => r.json());
    sid = sRes.sessionId || sRes.value?.sessionId;
  }
  console.log('Session ID:', sid);

  // 1. Launch Settings
  await fetch(`http://127.0.0.1:8100/session/${sid}/wda/apps/launch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleId: 'com.apple.Preferences' })
  });
  await new Promise(r => setTimeout(r, 1000));

  // 2. Click "Экран и яркость" via predicate
  const dispElem = await fetch(`http://127.0.0.1:8100/session/${sid}/element`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: 'predicate string',
      value: 'label == "Экран и яркость" OR name == "Экран и яркость"'
    })
  }).then(r => r.json());
  console.log('Display element:', dispElem);

  if (dispElem.value?.ELEMENT) {
    await fetch(`http://127.0.0.1:8100/session/${sid}/element/${dispElem.value.ELEMENT}/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    console.log('Clicked Display & Brightness!');
    await new Promise(r => setTimeout(r, 1200));

    // 3. Find slider
    const sliderElem = await fetch(`http://127.0.0.1:8100/session/${sid}/element`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        using: 'class name',
        value: 'XCUIElementTypeSlider'
      })
    }).then(r => r.json());
    console.log('Slider element:', sliderElem);

    if (sliderElem.value?.ELEMENT) {
      // Set brightness to 0%
      const setVal = await fetch(`http://127.0.0.1:8100/session/${sid}/element/${sliderElem.value.ELEMENT}/value`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: '0%' })
      }).then(r => r.json());
      console.log('Set slider 0% result:', setVal);

      // Check "Тёмное" appearance button
      const darkBtn = await fetch(`http://127.0.0.1:8100/session/${sid}/element`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          using: 'predicate string',
          value: 'label == "Тёмное" OR name == "Тёмное"'
        })
      }).then(r => r.json());
      if (darkBtn.value?.ELEMENT) {
        await fetch(`http://127.0.0.1:8100/session/${sid}/element/${darkBtn.value.ELEMENT}/click`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        console.log('Clicked Dark appearance!');
      }

      await new Promise(r => setTimeout(r, 800));

      // Take screenshot of settings with 0% brightness
      const shot = await fetch('http://127.0.0.1:8100/screenshot').then(r => r.json());
      fs.writeFileSync('/home/manavoid228/traficAutomationSoftware/artifacts/test_eco_0percent.png', Buffer.from(shot.value, 'base64'));
      console.log('Saved test_eco_0percent.png!');

      // Return home
      await fetch(`http://127.0.0.1:8100/session/${sid}/wda/pressButton`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'home' })
      });
      console.log('Returned Home!');
    }
  }
}

main().catch(console.error);
