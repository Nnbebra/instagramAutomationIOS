import { remote } from 'webdriverio';

async function main() {
  console.log('[probe] Connecting to Appium...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:udid': 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8101',
      'appium:noReset': true,
      'appium:newCommandTimeout': 60,
    },
  });

  try {
    console.log('[probe] Session created!');
    console.log('[probe] Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await new Promise((r) => setTimeout(r, 2000));

    // Look for any cookie or interstitial buttons
    console.log('[probe] Checking for buttons...');
    const buttons = await driver.$$('-ios predicate string:type == "XCUIElementTypeButton" AND visible == 1');
    console.log(`[probe] Found ${buttons.length} visible buttons:`);
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i];
      const name = await b.getAttribute('name').catch(() => '');
      const label = await b.getAttribute('label').catch(() => '');
      const loc = await b.getLocation().catch(() => ({}));
      console.log(`  Button #${i}: name="${name}" label="${label}" loc=${JSON.stringify(loc)}`);
    }

    // Check profile-tab
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting().catch(() => false)) {
      console.log('[probe] profile-tab is present! Clicking...');
      await profileTab.click();
      await new Promise((r) => setTimeout(r, 2500));
    }

    const switcher = await driver.$('~user-switch-title-button');
    if (await switcher.isExisting().catch(() => false)) {
      const label = await switcher.getAttribute('label');
      console.log(`[probe] user-switch-title-button label="${label}". Clicking to open drawer...`);
      await switcher.click();
      await new Promise((r) => setTimeout(r, 2000));

      const rows = await driver.$$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND visible == 1');
      console.log(`[probe] Drawer visible items count: ${rows.length}`);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const name = await r.getAttribute('name').catch(() => '');
        const label = await r.getAttribute('label').catch(() => '');
        const val = await r.getAttribute('value').catch(() => '');
        console.log(`    Item #${i}: name="${name}" label="${label}" val="${val}"`);
      }
    } else {
      console.log('[probe] user-switch-title-button not found.');
    }
  } finally {
    console.log('[probe] Cleaning up session...');
    await driver.deleteSession().catch(() => {});
    console.log('[probe] Done!');
  }
}

main().catch(console.error);
