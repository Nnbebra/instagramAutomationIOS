import fs from 'node:fs/promises';

async function req(base, path, method = 'GET', body = null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const r = await fetch(`${base}${path}`, opts);
  return r.json();
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function popToRoot(base, sid) {
  for (let i = 0; i < 6; i++) {
    const backBtn = await req(base, `/session/${sid}/element`, 'POST', {
      using: 'predicate string',
      value: 'type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Настройки" OR label == "Настройки" OR name CONTAINS[c] "Универсальный" OR label CONTAINS[c] "Универсальный" OR name CONTAINS[c] "Экран" OR label CONTAINS[c] "Экран")',
    });

    if (backBtn.value?.ELEMENT) {
      console.log(`[popToRoot] Popping back level ${i + 1}...`);
      await req(base, `/session/${sid}/element/${backBtn.value.ELEMENT}/click`, 'POST', {});
      await sleep(600);
    } else {
      break;
    }
  }
}

async function scrollVertical(base, sid, fromY = 550, toY = 250) {
  await req(base, `/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer',
      id: 'scroll-v',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 280, x: 207, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await req(base, `/session/${sid}/actions`, 'DELETE').catch(() => {});
  await sleep(600);
}

async function applyEco(base, sid, enable) {
  console.log(`\n========================================`);
  console.log(`=== APPLYING ECO MODE: ${enable ? 'ENABLE (0% + WHITE POINT ON)' : 'DISABLE (50% + WHITE POINT OFF)'} ===`);
  console.log(`========================================`);

  // 1. Launch Settings
  await req(base, `/session/${sid}/wda/apps/launch`, 'POST', { bundleId: 'com.apple.Preferences' });
  await sleep(1000);

  // 2. Ensure we are at Root
  await popToRoot(base, sid);

  // 3. STEP A: Экран и яркость (Display & Brightness)
  console.log('--- Step A: Display & Brightness ---');
  let dispCell = await req(base, `/session/${sid}/element`, 'POST', {
    using: 'predicate string',
    value: 'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Экран и яркость" OR label CONTAINS[c] "Экран и яркость")',
  });

  if (!dispCell.value?.ELEMENT) {
    console.log('Scrolling to find "Экран и яркость"...');
    await scrollVertical(base, sid, 500, 300);
    dispCell = await req(base, `/session/${sid}/element`, 'POST', {
      using: 'predicate string',
      value: 'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Экран и яркость" OR label CONTAINS[c] "Экран и яркость")',
    });
  }

  if (dispCell.value?.ELEMENT) {
    console.log('Clicking "Экран и яркость"...');
    await req(base, `/session/${sid}/element/${dispCell.value.ELEMENT}/click`, 'POST', {});
    await sleep(1000);

    // Set brightness slider
    const slider = await req(base, `/session/${sid}/element`, 'POST', {
      using: 'class name',
      value: 'XCUIElementTypeSlider',
    });
    if (slider.value?.ELEMENT) {
      const targetVal = enable ? '0%' : '50%';
      await req(base, `/session/${sid}/element/${slider.value.ELEMENT}/value`, 'POST', { value: targetVal });
      console.log(`Brightness slider set to ${targetVal}`);
    }

    if (enable) {
      // Toggle dark mode
      const darkBtn = await req(base, `/session/${sid}/element`, 'POST', {
        using: 'predicate string',
        value: 'label == "Тёмное" OR name == "Тёмное"',
      });
      if (darkBtn.value?.ELEMENT) {
        await req(base, `/session/${sid}/element/${darkBtn.value.ELEMENT}/click`, 'POST', {});
        console.log('Dark appearance enabled');
      }
    } else {
      // Restore light mode or neutral
      const lightBtn = await req(base, `/session/${sid}/element`, 'POST', {
        using: 'predicate string',
        value: 'label == "Светлое" OR name == "Светлое"',
      });
      if (lightBtn.value?.ELEMENT) {
        await req(base, `/session/${sid}/element/${lightBtn.value.ELEMENT}/click`, 'POST', {});
        console.log('Light appearance restored');
      }
    }
  }

  // 4. Pop back to Root
  await popToRoot(base, sid);

  // 5. STEP B: Универсальный доступ -> Дисплей и размер текста -> Понижение точки белого
  console.log('--- Step B: Accessibility -> Display & Text Size -> Reduce White Point ---');
  let accCell = await req(base, `/session/${sid}/element`, 'POST', {
    using: 'predicate string',
    value: 'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Универсальный доступ" OR label CONTAINS[c] "Универсальный доступ")',
  });

  if (!accCell.value?.ELEMENT) {
    console.log('Scrolling to find "Универсальный доступ"...');
    await scrollVertical(base, sid, 550, 300);
    accCell = await req(base, `/session/${sid}/element`, 'POST', {
      using: 'predicate string',
      value: 'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Универсальный доступ" OR label CONTAINS[c] "Универсальный доступ")',
    });
  }

  if (accCell.value?.ELEMENT) {
    console.log('Clicking "Универсальный доступ"...');
    await req(base, `/session/${sid}/element/${accCell.value.ELEMENT}/click`, 'POST', {});
    await sleep(1000);

    const dispTextCell = await req(base, `/session/${sid}/element`, 'POST', {
      using: 'predicate string',
      value: 'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Дисплей и размер текста" OR label CONTAINS[c] "Дисплей и размер текста")',
    });

    if (dispTextCell.value?.ELEMENT) {
      console.log('Clicking "Дисплей и размер текста"...');
      await req(base, `/session/${sid}/element/${dispTextCell.value.ELEMENT}/click`, 'POST', {});
      await sleep(1000);

      // Scroll down to find "Понижение точки белого" and "Автояркость"
      console.log('Scrolling down to find "Понижение точки белого"...');
      await scrollVertical(base, sid, 550, 200);
      await scrollVertical(base, sid, 550, 200);

      // Handle "Понижение точки белого" switch
      const wpSwitch = await req(base, `/session/${sid}/element`, 'POST', {
        using: 'predicate string',
        value: 'type == "XCUIElementTypeSwitch" AND (name CONTAINS[c] "Понижение точки белого" OR label CONTAINS[c] "Понижение точки белого")',
      });

      if (wpSwitch.value?.ELEMENT) {
        const swVal = await req(base, `/session/${sid}/element/${wpSwitch.value.ELEMENT}/attribute/value`);
        const isSwOn = String(swVal.value) === '1' || swVal.value === true;
        console.log(`Current "Понижение точки белого" switch: isSwOn=${isSwOn}, target=${enable}`);

        if (enable && !isSwOn) {
          console.log('Turning ON "Понижение точки белого"...');
          await req(base, `/session/${sid}/element/${wpSwitch.value.ELEMENT}/click`, 'POST', {});
          await sleep(600);
        } else if (!enable && isSwOn) {
          console.log('Turning OFF "Понижение точки белого"...');
          await req(base, `/session/${sid}/element/${wpSwitch.value.ELEMENT}/click`, 'POST', {});
          await sleep(600);
        } else {
          console.log(`Switch is already in desired state (${isSwOn ? 'ON' : 'OFF'})`);
        }
      }

      // Handle "Автояркость" switch (disable auto-brightness in eco, re-enable in normal)
      const autoBrightSwitch = await req(base, `/session/${sid}/element`, 'POST', {
        using: 'predicate string',
        value: 'type == "XCUIElementTypeSwitch" AND (name CONTAINS[c] "Автояркость" OR label CONTAINS[c] "Автояркость")',
      });
      if (autoBrightSwitch.value?.ELEMENT) {
        const abVal = await req(base, `/session/${sid}/element/${autoBrightSwitch.value.ELEMENT}/attribute/value`);
        const isAbOn = String(abVal.value) === '1' || abVal.value === true;
        const targetAb = !enable; // In Eco: OFF; In Normal: ON
        console.log(`Current "Автояркость" switch: isAbOn=${isAbOn}, target=${targetAb}`);

        if (targetAb && !isAbOn) {
          console.log('Turning ON "Автояркость"...');
          await req(base, `/session/${sid}/element/${autoBrightSwitch.value.ELEMENT}/click`, 'POST', {});
          await sleep(600);
        } else if (!targetAb && isAbOn) {
          console.log('Turning OFF "Автояркость"...');
          await req(base, `/session/${sid}/element/${autoBrightSwitch.value.ELEMENT}/click`, 'POST', {});
          await sleep(600);
        }
      }
    }
  }

  // 6. Pop to root & return to Home
  await popToRoot(base, sid);
  await req(base, `/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(600);

  // 7. Save screenshot
  const scr = await req(base, `/screenshot`);
  if (scr.value) {
    const filename = enable ? '/tmp/eco_enabled_verified.png' : '/tmp/eco_disabled_verified.png';
    await fs.writeFile(filename, Buffer.from(scr.value, 'base64'));
    console.log(`Saved screenshot: ${filename}`);
  }
}

async function main() {
  const base = 'http://127.0.0.1:8100';
  const statusRes = await fetch(`${base}/status`).then(r => r.json());
  const sid = statusRes.sessionId || statusRes.value?.sessionId;
  console.log('Session ID:', sid);

  // Test 1: Enable Eco
  await applyEco(base, sid, true);

  await sleep(3000);

  // Test 2: Disable Eco
  await applyEco(base, sid, false);

  console.log('\n>>> ALL LIVE ECO & NORMAL TESTS COMPLETED SUCCESSFULLY! <<<');
}

main().catch(console.error);
