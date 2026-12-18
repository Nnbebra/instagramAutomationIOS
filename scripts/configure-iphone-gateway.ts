/**
 * Configure Physical iPhone Wi-Fi Gateway to Ubuntu FarmGateway (192.168.1.41)
 *
 * Uses WDA over USB (http://127.0.0.1:8100) so Wi-Fi re-association never interrupts WDA.
 */

const WDA_BASE = process.env.WDA_URL || 'http://127.0.0.1:8100';

async function wdaRequest(path: string, method = 'GET', body?: unknown): Promise<any> {
  const res = await fetch(`${WDA_BASE}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function findElement(
  sessionId: string,
  using: 'predicate string' | 'class chain',
  value: string,
): Promise<string | null> {
  const res = await wdaRequest(`/session/${sessionId}/element`, 'POST', { using, value });
  const el = res?.value?.ELEMENT || res?.value?.['element-6066-11e4-a52e-4f735466cecf'];
  if (el && !res?.value?.error) return el;
  return null;
}

async function findElements(
  sessionId: string,
  using: 'predicate string' | 'class chain',
  value: string,
): Promise<string[]> {
  const res = await wdaRequest(`/session/${sessionId}/elements`, 'POST', { using, value });
  const arr = Array.isArray(res?.value) ? res.value : [];
  return arr
    .map((item: any) => item?.ELEMENT || item?.['element-6066-11e4-a52e-4f735466cecf'])
    .filter(Boolean);
}

async function clickElement(sessionId: string, elementId: string): Promise<void> {
  await wdaRequest(`/session/${sessionId}/element/${elementId}/click`, 'POST', {});
}

async function setFieldValue(sessionId: string, elementId: string, text: string): Promise<void> {
  await clickElement(sessionId, elementId);
  await sleep(300);
  await wdaRequest(`/session/${sessionId}/element/${elementId}/clear`, 'POST', {});
  await sleep(200);
  await wdaRequest(`/session/${sessionId}/element/${elementId}/value`, 'POST', {
    value: text.split(''),
    text,
  });
  await sleep(300);
}

async function swipeUp(sessionId: string): Promise<void> {
  await wdaRequest(`/session/${sessionId}/wda/dragfromtoforduration`, 'POST', {
    fromX: 200,
    fromY: 540,
    toX: 200,
    toY: 200,
    duration: 0.25,
  });
}

async function main() {
  const sessionRes = await wdaRequest('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.apple.Preferences',
        shouldWaitForQuiescence: false,
      },
    },
  });
  const sessionId = sessionRes?.sessionId || sessionRes?.value?.sessionId;
  if (!sessionId) throw new Error('No WDA session');

  await wdaRequest(`/session/${sessionId}/wda/apps/terminate`, 'POST', {
    bundleId: 'com.apple.Preferences',
  });
  await sleep(800);
  await wdaRequest(`/session/${sessionId}/wda/apps/launch`, 'POST', {
    bundleId: 'com.apple.Preferences',
  });
  await sleep(1800);

  const wifiCell = await findElement(
    sessionId,
    'predicate string',
    'name == "WIFI" OR label CONTAINS[c] "MOVISTAR"',
  );
  if (!wifiCell) {
    throw new Error('Wi-Fi cell not found');
  }
  console.log('[GatewayConfig] Tapping Wi-Fi...');
  await clickElement(sessionId, wifiCell);
  await sleep(1800);

  const infoBtn = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Подробнее" OR label CONTAINS[c] "Подробнее" OR name CONTAINS[c] "More Info" OR label CONTAINS[c] "More Info")',
  );
  if (!infoBtn) {
    throw new Error('Info button not found on Wi-Fi screen');
  }
  console.log('[GatewayConfig] Tapping Wi-Fi More Info (i)...');
  await clickElement(sessionId, infoBtn);
  await sleep(1800);

  // Scroll down to IPv4 section
  await swipeUp(sessionId);
  await sleep(1000);

  // Tap "Настройка IP"
  const ipConfigEl = await findElement(
    sessionId,
    'predicate string',
    'name == "Настройка IP" OR label == "Настройка IP" OR name == "Configure IP"',
  );
  if (!ipConfigEl) {
    throw new Error('Настройка IP element not found');
  }
  console.log('[GatewayConfig] Tapping "Настройка IP"...');
  await clickElement(sessionId, ipConfigEl);
  await sleep(1500);

  // Tap "Вручную" (Manual)
  const manualEl = await findElement(
    sessionId,
    'predicate string',
    'name == "Вручную" OR label == "Вручную" OR name == "Manual"',
  );
  if (!manualEl) {
    throw new Error('Вручную (Manual) option not found');
  }
  console.log('[GatewayConfig] Selecting "Вручную" (Manual)...');
  await clickElement(sessionId, manualEl);
  await sleep(1000);

  // Find the 3 text fields: IP-адрес, Маска подсети, Маршрутизатор
  const textFields = await findElements(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeTextField"',
  );
  console.log(`[GatewayConfig] Found ${textFields.length} text fields on Manual IP screen`);
  if (textFields.length < 3) {
    const src = await wdaRequest(`/session/${sessionId}/source`);
    console.log('Manual IP screen XML:', String(src?.value || '').slice(0, 4000));
    throw new Error(`Expected >= 3 text fields, got ${textFields.length}`);
  }

  console.log('[GatewayConfig] Entering IP: 192.168.1.36, Mask: 255.255.255.0, Router: 192.168.1.41...');
  await setFieldValue(sessionId, textFields[0], '192.168.1.36');
  await setFieldValue(sessionId, textFields[1], '255.255.255.0');
  await setFieldValue(sessionId, textFields[2], '192.168.1.41');

  // Tap "Сохранить" (Save) in the top-right navigation bar
  const saveBtn = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeButton" AND (name == "Сохранить" OR label == "Сохранить" OR name == "Save")',
  );
  if (!saveBtn) {
    throw new Error('Save (Сохранить) button not found');
  }
  console.log('[GatewayConfig] Tapping "Сохранить" (Save)...');
  await clickElement(sessionId, saveBtn);
  await sleep(2500);

  // Also check DNS — make sure DNS has 1.1.1.1 or 8.8.8.8 when Manual IP is enabled!
  const dnsConfigEl = await findElement(
    sessionId,
    'predicate string',
    'name == "Настройка DNS" OR label == "Настройка DNS" OR name == "Configure DNS"',
  );
  if (dnsConfigEl) {
    console.log('[GatewayConfig] Checking DNS configuration...');
    await clickElement(sessionId, dnsConfigEl);
    await sleep(1200);
    const manualDnsEl = await findElement(
      sessionId,
      'predicate string',
      'name == "Вручную" OR label == "Вручную" OR name == "Manual"',
    );
    if (manualDnsEl) {
      await clickElement(sessionId, manualDnsEl);
      await sleep(800);
      // Check if 1.1.1.1 or 8.8.8.8 is already present, else add 1.1.1.1
      const existingDns = await findElement(
        sessionId,
        'predicate string',
        'value CONTAINS "1.1.1.1" OR value CONTAINS "8.8.8.8" OR value CONTAINS "192.168.1.1"',
      );
      if (!existingDns) {
        const addServerEl = await findElement(
          sessionId,
          'predicate string',
          'name CONTAINS[c] "Добавить сервер" OR label CONTAINS[c] "Добавить сервер" OR name CONTAINS[c] "Add Server"',
        );
        if (addServerEl) {
          await clickElement(sessionId, addServerEl);
          await sleep(600);
          const dnsFields = await findElements(sessionId, 'predicate string', 'type == "XCUIElementTypeTextField"');
          if (dnsFields.length > 0) {
            await setFieldValue(sessionId, dnsFields[dnsFields.length - 1], '1.1.1.1');
          }
        }
      }
      const saveDnsBtn = await findElement(
        sessionId,
        'predicate string',
        'type == "XCUIElementTypeButton" AND (name == "Сохранить" OR label == "Сохранить" OR name == "Save")',
      );
      if (saveDnsBtn) {
        await clickElement(sessionId, saveDnsBtn);
        await sleep(1500);
      }
    }
  }

  // Dump final Wi-Fi Info texts to confirm Router == 192.168.1.41
  const src = await wdaRequest(`/session/${sessionId}/source`);
  const xml = String(src?.value || '');
  const texts = [...xml.matchAll(/<XCUIElementTypeStaticText[^>]*>/g)].map((m) => m[0]);
  console.log('[GatewayConfig] Final Wi-Fi Info Texts:', texts);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
