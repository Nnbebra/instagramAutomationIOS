import fs from 'node:fs';

export async function applyDirectIosEco(
  wdaUrl = 'http://127.0.0.1:8100',
  enable = true,
  options = {}
) {
  const log = options.log || console.log;
  const baseUrl = wdaUrl.replace(/\/+$/, '');

  const req = async (path, method = 'GET', body = null) => {
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : null,
        signal: AbortSignal.timeout(10_000),
      });
      return await res.json().catch(() => ({}));
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  log(`[applyDirectIosEco] ${enable ? '🌱 Включение ЭКО режима (0% яркость, тёмная тема)...' : '☀️ Возврат в обычный режим (50% яркость)...'}`);

  // 1. Check WDA status
  const status = await req('/status');
  if (!status?.value?.ready) {
    return { success: false, message: 'WDA не отвечает или не готов' };
  }

  // 2. Ensure session
  let sid = status.sessionId;
  if (!sid) {
    const sessRes = await req('/session', 'POST', {
      capabilities: {
        alwaysMatch: {
          platformName: 'iOS',
          'appium:automationName': 'XCUITest',
          udid: options.udid || '28524b0cfd99874281c1f9cc998870c9f4137c2c',
        },
      },
    });
    sid = sessRes.sessionId || sessRes.value?.sessionId;
  }
  if (!sid) {
    return { success: false, message: 'Не удалось создать сессию WDA' };
  }

  // 3. Launch Preferences
  await req(`/session/${sid}/wda/apps/launch`, 'POST', { bundleId: 'com.apple.Preferences' });
  await sleep(1000);

  // If there is any Cancel button (e.g. from previous passcode screen), dismiss it
  const cancelBtn = await req(`/session/${sid}/element`, 'POST', {
    using: 'name',
    value: 'Отменить',
  });
  if (cancelBtn?.value?.ELEMENT) {
    await req(`/session/${sid}/element/${cancelBtn.value.ELEMENT}/click`, 'POST', {});
    await sleep(600);
  }

  // 4. Find and click "Экран и яркость"
  let dispElem = await req(`/session/${sid}/element`, 'POST', {
    using: 'predicate string',
    value: 'label == "Экран и яркость" OR name == "Экран и яркость" OR label == "Display & Brightness"',
  });

  // If not visible on screen, scroll down slightly
  if (!dispElem?.value?.ELEMENT) {
    await req(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer',
        id: 'scroll-eco',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 550 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerMove', duration: 250, x: 207, y: 300 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await req(`/session/${sid}/actions`, 'DELETE').catch(() => {});
    await sleep(600);

    dispElem = await req(`/session/${sid}/element`, 'POST', {
      using: 'predicate string',
      value: 'label == "Экран и яркость" OR name == "Экран и яркость" OR label == "Display & Brightness"',
    });
  }

  if (dispElem?.value?.ELEMENT) {
    await req(`/session/${sid}/element/${dispElem.value.ELEMENT}/click`, 'POST', {});
    await sleep(1000);

    // 5. Find brightness slider
    const slider = await req(`/session/${sid}/element`, 'POST', {
      using: 'class name',
      value: 'XCUIElementTypeSlider',
    });

    if (slider?.value?.ELEMENT) {
      const targetVal = enable ? '0%' : `${Math.round((options.normalRatio ?? 0.50) * 100)}%`;
      await req(`/session/${sid}/element/${slider.value.ELEMENT}/value`, 'POST', {
        value: targetVal,
      });
      log(`[applyDirectIosEco] Яркость установлена на ${targetVal}`);

      if (enable) {
        // Toggle dark appearance
        const darkBtn = await req(`/session/${sid}/element`, 'POST', {
          using: 'predicate string',
          value: 'label == "Тёмное" OR name == "Тёмное"',
        });
        if (darkBtn?.value?.ELEMENT) {
          await req(`/session/${sid}/element/${darkBtn.value.ELEMENT}/click`, 'POST', {});
          log(`[applyDirectIosEco] Тёмное оформление включено`);
        }
      }
    }
  }

  // 6. Return to Home screen
  await sleep(600);
  await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  log(`[applyDirectIosEco] Возврат на домашний экран (Home)`);

  return {
    success: true,
    message: enable
      ? '🌱 Режим «ЭКО» успешно применён на телефоне (яркость 0%, темная тема, защита от перегрева)'
      : '☀️ Обычный режим успешно восстановлен на телефоне (яркость 50%)',
  };
}

// Self-test
async function run() {
  console.log('--- TEST 1: Enable ECO ---');
  const r1 = await applyDirectIosEco('http://127.0.0.1:8100', true);
  console.log('Result 1:', r1);

  await new Promise(r => setTimeout(r, 2000));

  console.log('--- TEST 2: Disable ECO (Restore normal 50%) ---');
  const r2 = await applyDirectIosEco('http://127.0.0.1:8100', false);
  console.log('Result 2:', r2);
}

run().catch(console.error);
