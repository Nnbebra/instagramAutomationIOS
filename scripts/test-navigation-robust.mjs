async function popToRoot(base, sid) {
  for (let i = 0; i < 5; i++) {
    const backBtn = await fetch(`${base}/session/${sid}/element`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        using: 'predicate string',
        value: 'type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Настройки" OR label == "Настройки" OR name CONTAINS[c] "Универсальный" OR label CONTAINS[c] "Универсальный")',
      }),
    }).then(r => r.json());

    if (backBtn.value?.ELEMENT) {
      console.log(`[popToRoot] Popping back level ${i + 1}...`);
      await fetch(`${base}/session/${sid}/element/${backBtn.value.ELEMENT}/click`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      await new Promise(r => setTimeout(r, 600));
    } else {
      console.log('[popToRoot] Reached root settings level!');
      break;
    }
  }
}

async function main() {
  const base = 'http://127.0.0.1:8100';
  const statusRes = await fetch(`${base}/status`).then(r => r.json());
  const sid = statusRes.sessionId || statusRes.value?.sessionId;
  console.log('Using session:', sid);

  // 1. Launch Preferences
  await fetch(`${base}/session/${sid}/wda/apps/launch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleId: 'com.apple.Preferences' }),
  });
  await new Promise(r => setTimeout(r, 1000));

  // 2. Pop to root
  await popToRoot(base, sid);

  // 3. Verify root elements
  const rootTitle = await fetch(`${base}/session/${sid}/element`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: 'predicate string',
      value: 'type == "XCUIElementTypeNavigationBar" AND (name == "Настройки" OR label == "Настройки")',
    }),
  }).then(r => r.json());
  console.log('Root Navigation Bar "Настройки":', rootTitle.value ? 'CONFIRMED AT ROOT' : 'NOT FOUND');
}

main().catch(console.error);
