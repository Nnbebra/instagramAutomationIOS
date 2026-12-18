/**
 * Configure Physical iPhone Timezone to America/New_York (B0.2 Timezone Alignment)
 *
 * Uses direct WDA HTTP API on http://127.0.0.1:8100 to:
 * 1. Launch iOS Settings (com.apple.Preferences) from root
 * 2. Navigate to Основные (General) -> Дата и время (Date & Time)
 * 3. Disable Автоматически (Set Automatically) if enabled
 * 4. Set Часовой пояс (Time Zone) to Нью-Йорк (New York / America/New_York)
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

async function clickElement(sessionId: string, elementId: string): Promise<void> {
  await wdaRequest(`/session/${sessionId}/element/${elementId}/click`, 'POST', {});
}

async function getElementAttribute(
  sessionId: string,
  elementId: string,
  attr: string,
): Promise<string | null> {
  const res = await wdaRequest(`/session/${sessionId}/element/${elementId}/attribute/${attr}`);
  return typeof res?.value === 'string' ? res.value : null;
}

async function sendKeys(sessionId: string, text: string): Promise<void> {
  await wdaRequest(`/session/${sessionId}/wda/keys`, 'POST', { value: text.split('') });
}

async function swipeUp(sessionId: string): Promise<void> {
  await wdaRequest(`/session/${sessionId}/wda/dragfromtoforduration`, 'POST', {
    fromX: 200,
    fromY: 520,
    toX: 200,
    toY: 220,
    duration: 0.25,
  });
}

async function swipeDown(sessionId: string): Promise<void> {
  await wdaRequest(`/session/${sessionId}/wda/dragfromtoforduration`, 'POST', {
    fromX: 200,
    fromY: 220,
    toX: 200,
    toY: 540,
    duration: 0.25,
  });
}

async function main() {
  console.log(`[TimezoneConfig] Connecting to WDA at ${WDA_BASE}...`);
  const status = await wdaRequest('/status');
  if (!status?.value?.ready) {
    throw new Error(`WDA not ready: ${JSON.stringify(status)}`);
  }

  // Unlock device if locked
  await wdaRequest('/wda/unlock', 'POST', {});

  // Create session attached to Settings
  const sessionRes = await wdaRequest('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.apple.Preferences',
        shouldWaitForQuiescence: false,
      },
    },
  });
  const sessionId = sessionRes?.sessionId || sessionRes?.value?.sessionId;
  if (!sessionId) {
    throw new Error(`Failed to create WDA session: ${JSON.stringify(sessionRes)}`);
  }
  console.log(`[TimezoneConfig] Session created: ${sessionId}`);

  // Terminate and re-launch Settings so we start cleanly at root
  await wdaRequest(`/session/${sessionId}/wda/apps/terminate`, 'POST', {
    bundleId: 'com.apple.Preferences',
  });
  await sleep(600);
  await wdaRequest(`/session/${sessionId}/wda/apps/launch`, 'POST', {
    bundleId: 'com.apple.Preferences',
  });
  await sleep(1500);

  // 1. Find "Основные" or "General"
  let generalEl = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Основные" OR label CONTAINS[c] "Основные" OR name CONTAINS[c] "General" OR label CONTAINS[c] "General")',
  );
  for (let i = 0; i < 4 && !generalEl; i++) {
    await swipeUp(sessionId);
    await sleep(700);
    generalEl = await findElement(
      sessionId,
      'predicate string',
      'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Основные" OR label CONTAINS[c] "Основные" OR name CONTAINS[c] "General" OR label CONTAINS[c] "General")',
    );
  }
  if (!generalEl) {
    for (let i = 0; i < 4 && !generalEl; i++) {
      await swipeDown(sessionId);
      await sleep(700);
      generalEl = await findElement(
        sessionId,
        'predicate string',
        'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Основные" OR label CONTAINS[c] "Основные" OR name CONTAINS[c] "General" OR label CONTAINS[c] "General")',
      );
    }
  }
  if (!generalEl) {
    throw new Error('Could not find "Основные" / "General" cell in Settings');
  }
  console.log('[TimezoneConfig] Tapping "Основные" (General)...');
  await clickElement(sessionId, generalEl);
  await sleep(1200);

  // 2. Find "Дата и время" or "Date & Time"
  let dateTimeEl = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Дата и время" OR label CONTAINS[c] "Дата и время" OR name CONTAINS[c] "Date & Time" OR label CONTAINS[c] "Date & Time")',
  );
  for (let i = 0; i < 3 && !dateTimeEl; i++) {
    await swipeUp(sessionId);
    await sleep(700);
    dateTimeEl = await findElement(
      sessionId,
      'predicate string',
      'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Дата и время" OR label CONTAINS[c] "Дата и время" OR name CONTAINS[c] "Date & Time" OR label CONTAINS[c] "Date & Time")',
    );
  }
  if (!dateTimeEl) {
    throw new Error('Could not find "Дата и время" / "Date & Time" cell');
  }
  console.log('[TimezoneConfig] Tapping "Дата и время" (Date & Time)...');
  await clickElement(sessionId, dateTimeEl);
  await sleep(1500);

  // 3. Check "Автоматически" (Set Automatically) switch
  const autoSwitch = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeSwitch" AND (name CONTAINS[c] "Автоматически" OR label CONTAINS[c] "Автоматически" OR name CONTAINS[c] "Set Automatically" OR label CONTAINS[c] "Set Automatically")',
  );
  if (autoSwitch) {
    const val = await getElementAttribute(sessionId, autoSwitch, 'value');
    console.log(`[TimezoneConfig] "Автоматически" switch value = ${val}`);
    if (val === '1') {
      console.log('[TimezoneConfig] Disabling "Автоматически"...');
      await clickElement(sessionId, autoSwitch);
      await sleep(1200);
    }
  } else {
    console.log('[TimezoneConfig] "Автоматически" switch not found, inspecting cells...');
  }

  // 4. Inspect "Часовой пояс" (Time Zone) cell
  const tzCell = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Часовой пояс" OR label CONTAINS[c] "Часовой пояс" OR name CONTAINS[c] "Time Zone" OR label CONTAINS[c] "Time Zone")',
  );
  if (!tzCell) {
    throw new Error('Could not find "Часовой пояс" (Time Zone) cell');
  }

  const currentTzValue = await getElementAttribute(sessionId, tzCell, 'value');
  const currentTzLabel = await getElementAttribute(sessionId, tzCell, 'label');
  console.log(`[TimezoneConfig] Current Time Zone cell: label="${currentTzLabel}", value="${currentTzValue}"`);

  const alreadyNewYork =
    (currentTzValue && /Нью-Йорк|New York/i.test(currentTzValue)) ||
    (currentTzLabel && /Нью-Йорк|New York/i.test(currentTzLabel));

  if (!alreadyNewYork) {
    console.log('[TimezoneConfig] Tapping "Часовой пояс" to set New York (America/New_York)...');
    await clickElement(sessionId, tzCell);
    await sleep(1800);

    // Find the search field and send text directly to it via /element/:id/value
    const searchField = await findElement(
      sessionId,
      'predicate string',
      'type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField"',
    );
    if (searchField) {
      await clickElement(sessionId, searchField);
      await sleep(500);
      await wdaRequest(`/session/${sessionId}/element/${searchField}/clear`, 'POST', {});
      await sleep(300);
      await wdaRequest(`/session/${sessionId}/element/${searchField}/value`, 'POST', {
        value: 'Нью-Йорк'.split(''),
        text: 'Нью-Йорк',
      });
    } else {
      await sendKeys(sessionId, 'Нью-Йорк');
    }
    await sleep(2000);

    let nyResult = await findElement(
      sessionId,
      'predicate string',
      '(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Нью-Йорк" OR label CONTAINS[c] "Нью-Йорк" OR name CONTAINS[c] "New York" OR label CONTAINS[c] "New York")',
    );

    if (!nyResult) {
      // Dump visible cells from page source to see exact labels
      const srcRes = await wdaRequest(`/session/${sessionId}/source`);
      const xml = String(srcRes?.value || '');
      const cells = [...xml.matchAll(/<XCUIElementTypeCell[^>]*>/g)].map((m) => m[0]);
      console.log('[TimezoneConfig] Visible cells after "Нью-Йорк":', cells.slice(0, 10));
      const allTexts = [...xml.matchAll(/<XCUIElementTypeStaticText[^>]*>/g)].map((m) => m[0]);
      console.log('[TimezoneConfig] Visible StaticTexts:', allTexts.slice(0, 15));
      throw new Error('Could not find New York / Нью-Йорк in Time Zone search results');
    }

    console.log('[TimezoneConfig] Selecting New York / Нью-Йорк...');
    await clickElement(sessionId, nyResult);
    await sleep(1800);
  }

  // Re-verify Time Zone cell value
  const verifiedTzCell = await findElement(
    sessionId,
    'predicate string',
    'type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Часовой пояс" OR label CONTAINS[c] "Часовой пояс" OR name CONTAINS[c] "Time Zone" OR label CONTAINS[c] "Time Zone")',
  );
  const finalValue = verifiedTzCell ? await getElementAttribute(sessionId, verifiedTzCell, 'value') : null;
  const finalLabel = verifiedTzCell ? await getElementAttribute(sessionId, verifiedTzCell, 'label') : null;
  console.log(
    JSON.stringify({
      ok: true,
      timezoneLabel: finalLabel,
      timezoneValue: finalValue,
    }),
  );
}

main().catch((err) => {
  console.error('[TimezoneConfig] ERROR:', err);
  process.exit(1);
});
