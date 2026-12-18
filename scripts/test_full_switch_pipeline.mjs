import { remote } from 'webdriverio';

async function main() {
  console.log('[Test Switch] Connecting to Appium...');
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
    console.log('[Test Switch] Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await new Promise((r) => setTimeout(r, 2000));

    // 1. Dismiss cookies or dialogs if present
    const cookieBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "cookie" OR label CONTAINS[c] "cookie" OR name CONTAINS[c] "Разрешить все" OR label CONTAINS[c] "Разрешить все") AND visible == 1');
    if (await cookieBtn.isExisting().catch(() => false)) {
      console.log('[Test Switch] Found cookie consent button! Clicking...');
      await cookieBtn.click();
      await new Promise((r) => setTimeout(r, 2000));
    }

    // 2. Navigate to Profile tab
    console.log('[Test Switch] Finding profile-tab...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting().catch(() => false)) {
      console.log('[Test Switch] Clicking profile-tab...');
      await profileTab.click();
      await new Promise((r) => setTimeout(r, 2500));
    }

    // 3. Check current header
    const switcher = await driver.$('~user-switch-title-button');
    if (!(await switcher.isExisting().catch(() => false))) {
      console.log('[Test Switch] user-switch-title-button not immediately visible, retrying profile-tab tap...');
      await profileTab.click();
      await new Promise((r) => setTimeout(r, 2500));
    }

    if (await switcher.isExisting().catch(() => false)) {
      const currentHandle = await switcher.getAttribute('label');
      console.log(`[Test Switch] ✅ Current active profile is: ${currentHandle}`);

      // 4. Test switching to solidmandrill35582
      console.log('[Test Switch] Opening account drawer...');
      await switcher.click();
      await new Promise((r) => setTimeout(r, 2000));

      console.log('[Test Switch] Looking for solidmandrill35582 in drawer...');
      const targetSolid = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "solidmandrill35582" OR label CONTAINS[c] "solidmandrill35582") AND visible == 1');
      if (await targetSolid.isExisting().catch(() => false)) {
        console.log('[Test Switch] Clicking solidmandrill35582...');
        await targetSolid.click();
        await new Promise((r) => setTimeout(r, 3500));

        const newHeader = await driver.$('~user-switch-title-button');
        const newHandle = await newHeader.getAttribute('label');
        console.log(`[Test Switch] 🎯 Switched! Current profile is now: ${newHandle}`);

        // 5. Now switch back to gloomycod13166
        console.log('[Test Switch] Opening drawer again...');
        await newHeader.click();
        await new Promise((r) => setTimeout(r, 2000));

        console.log('[Test Switch] Looking for gloomycod13166 in drawer...');
        const targetGloomy = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "gloomycod13166" OR label CONTAINS[c] "gloomycod13166") AND visible == 1');
        if (await targetGloomy.isExisting().catch(() => false)) {
          console.log('[Test Switch] Clicking gloomycod13166...');
          await targetGloomy.click();
          await new Promise((r) => setTimeout(r, 3500));

          const backHeader = await driver.$('~user-switch-title-button');
          const backHandle = await backHeader.getAttribute('label');
          console.log(`[Test Switch] 🎯 Restored! Current profile is now: ${backHandle}`);
        } else {
          console.error('[Test Switch] ❌ gloomycod13166 not found in drawer!');
        }
      } else {
        console.error('[Test Switch] ❌ solidmandrill35582 not found in drawer!');
      }
    } else {
      console.error('[Test Switch] ❌ user-switch-title-button still not found on profile tab!');
    }
  } finally {
    console.log('[Test Switch] Disconnecting Appium driver...');
    await driver.deleteSession().catch(() => {});
    console.log('[Test Switch] Completed.');
  }
}

main().catch(console.error);
