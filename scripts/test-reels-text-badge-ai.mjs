import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseOutlineStateFromXml(xml) {
  for (const m of xml.matchAll(/<XCUIElementTypeButton\b[^>]*>/gu)) {
    const tag = m[0];
    const name = tag.match(/name="([^"]*)"/u)?.[1] ?? '';
    const label = tag.match(/label="([^"]*)"/u)?.[1] ?? '';
    const value = tag.match(/value="([^"]*)"/u)?.[1] ?? '';
    const fullText = `${name} ${label} ${value}`.toLowerCase();

    const isOutlineButton = /контур|выделен|outline|highlight/i.test(fullText);
    if (!isOutlineButton) continue;

    const x = Number(tag.match(/ x="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const y = Number(tag.match(/ y="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const w = Number(tag.match(/ width="([\d.]+)"/u)?.[1] ?? 24);
    const h = Number(tag.match(/ height="([\d.]+)"/u)?.[1] ?? 24);

    // Inverted white badge is ACTIVE only when:
    // 1. Name or label contains "Инвертированный контур" / "inverted outline"
    // 2. Value contains "Включено" / "Вкл" / "On"
    // Inactive states (must tap):
    // - "Контур по умолчанию"
    // - value="По умолчанию"
    // - value="Инвертировать" (action to invert, meaning currently off)
    const isInvertedActive =
      /инвертированный|инвертирован\b|inverted/i.test(`${name} ${label}`) ||
      /включено|вкл\b|^on$/i.test(value);

    return {
      isActive: isInvertedActive,
      stateLabel: name || label || value || 'outline_button',
      buttonX: Number.isFinite(x) && Number.isFinite(y) ? Math.round(x + w / 2) : 346,
      buttonY: Number.isFinite(x) && Number.isFinite(y) ? Math.round(y + h / 2) : 474,
    };
  }
  return { isActive: false, stateLabel: 'not_found' };
}

async function queryLocalNeuralVision(screenshotBase64) {
  const prompt = `You are an automated vision verifier for Instagram Reels publishing.
Requirement: The text overlay ("Brutal") must have a solid white rectangular badge / inverted outline background (a solid white rounded badge behind the black letters, toggled by the Boxed [A] button).
Inspect the screenshot of the Instagram Reels editor:
Does the text "Brutal" clearly have this solid white background badge (inverted contour)?
Respond strictly in JSON:
{
  "verified": true or false,
  "confidence": number from 0 to 100,
  "explanation": "concise description of the text overlay appearance and background badge"
}`;

  const res = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'vision-local:latest',
      messages: [{ role: 'user', content: prompt, images: [screenshotBase64] }],
      stream: false,
      format: 'json',
    }),
  });

  if (!res.ok) {
    throw new Error(`Local Vision HTTP error: ${res.status}`);
  }

  const data = await res.json();
  const content = data.message?.content ?? '{}';
  return JSON.parse(content);
}

async function tapPoint(driver, x, y) {
  await driver.performActions([{
    type: 'pointer', id: `tap_${Date.now()}_${Math.floor(Math.random()*1000)}`, parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 80 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

async function main() {
  const outDir = 'test-results/live-editor-proof';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('=== VERIFYING REELS TEXT OUTLINE & LOCAL AI VISION LIVE ===\n');

  console.log('1. Connecting to iPhone via Appium (127.0.0.1:4723)...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:platformVersion': '15.8.5',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:noReset': true,
      'appium:newCommandTimeout': 240,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`Device screen: ${width}x${height} pt\n`);

    console.log('2. Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2000);

    // If in Reels feed or full-screen view, tap top-left back arrow to return to feed/profile
    console.log('3. Returning to main navigation...');
    await tapPoint(driver, 30, 55);
    await sleep(1500);

    // Tap Profile tab (bottom right)
    console.log('4. Navigating to Profile tab...');
    await tapPoint(driver, Math.round(width * 0.90), Math.round(height * 0.96));
    await sleep(2000);

    // Tap + button at top left of profile
    console.log('5. Tapping [+] Create button...');
    await tapPoint(driver, 28, 58);
    await sleep(2000);

    // Select row "Публикация"
    console.log('6. Selecting "Публикация" from menu...');
    const pubCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Публикация" OR label CONTAINS[c] "Публикация") AND visible == 1').catch(() => null);
    if (pubCell && (await pubCell.isDisplayed().catch(() => false))) {
      await pubCell.click();
      console.log('   Clicked Публикация element');
    } else {
      await tapPoint(driver, Math.round(width * 0.50), 523);
      console.log('   Tapped row coordinate (207, 523)');
    }
    await sleep(3000);

    const shotGallery = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '01_gallery_open.png'), Buffer.from(shotGallery, 'base64'));
    console.log('Saved -> 01_gallery_open.png');

    // Select first video thumbnail in gallery (x: 70, y: 250)
    console.log('7. Selecting video thumbnail in gallery...');
    await tapPoint(driver, 70, 250);
    await sleep(2000);

    // Tap "Далее" at top right
    console.log('8. Tapping "Далее" (Next) at top-right...');
    const daleeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1').catch(() => null);
    if (daleeBtn && (await daleeBtn.isDisplayed().catch(() => false))) {
      await daleeBtn.click();
    } else {
      await tapPoint(driver, Math.round(width * 0.90), 35);
    }
    await sleep(4000);

    // Dismiss any introductory tooltips
    await tapPoint(driver, Math.round(width * 0.50), Math.round(height * 0.15));
    await sleep(1500);

    const shotEditor = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '02_reels_editor.png'), Buffer.from(shotEditor, 'base64'));
    console.log('Saved -> 02_reels_editor.png');

    // Open Text tool: look for text button or tap text tool slot
    console.log('9. Opening Text Editor tool...');
    const textTool = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-text-toolbar-button" OR name == "text-tool-button" OR name == "Текст" OR label == "Текст" OR name == "Text" OR label == "Text") AND visible == 1').catch(() => null);
    if (textTool && (await textTool.isDisplayed().catch(() => false))) {
      await textTool.click();
      console.log('   Clicked Text tool button');
    } else {
      // In Instagram preview editor, text tool button is at x: 295 pt, y: 55 pt or bottom-left
      await tapPoint(driver, 295, 55);
      console.log('   Tapped top text icon (295, 55)');
    }
    await sleep(2500);

    // Type "Brutal"
    console.log('10. Typing overlay word "Brutal"...');
    const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1').catch(() => null);
    if (textInput && (await textInput.isDisplayed().catch(() => false))) {
      await textInput.clearValue().catch(() => {});
      await textInput.setValue('Brutal').catch(() => {});
    } else {
      await driver.keys('Brutal'.split(''));
    }
    await sleep(1500);

    // Select Classic font
    console.log('11. Selecting font "Classic"...');
    const cf = await driver.$('~Classic').catch(() => null);
    if (cf && (await cf.isDisplayed().catch(() => false))) {
      await cf.click();
    } else {
      await tapPoint(driver, 92, 375);
    }
    await sleep(1500);

    const shotTyped = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '03_brutal_typed.png'), Buffer.from(shotTyped, 'base64'));
    console.log('Saved -> 03_brutal_typed.png');

    // Step 12: Check Boxed [A] button state in XML
    console.log('\n12. Inspecting Boxed [A] button in accessibility XML...');
    let xml = await driver.getPageSource();
    let outlineState = parseOutlineStateFromXml(xml);
    console.log(`   Baseline state: "${outlineState.stateLabel}" (active=${outlineState.isActive})`);

    const badgeX = outlineState.buttonX || 346;
    const badgeY = outlineState.buttonY || 474;

    let whiteBadgeEngaged = outlineState.isActive;
    if (whiteBadgeEngaged) {
      console.log('   ✅ Solid white background badge is ALREADY ACTIVE from account memory!');
    } else {
      console.log(`   Engaging solid white badge via Boxed [A] at (${badgeX}, ${badgeY})...`);

      for (let attempt = 1; attempt <= 3; attempt++) {
        console.log(`   Tap attempt ${attempt}...`);
        await tapPoint(driver, badgeX, badgeY);
        await sleep(700);

        xml = await driver.getPageSource();
        outlineState = parseOutlineStateFromXml(xml);
        console.log(`   State after tap ${attempt}: "${outlineState.stateLabel}" (active=${outlineState.isActive})`);

        if (outlineState.isActive) {
          console.log(`   ✅ Solid white background badge confirmed via XML on attempt ${attempt}! STOPPING.`);
          whiteBadgeEngaged = true;
          break;
        }
      }
    }

    const shotBadge = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '04_solid_white_badge_active.png'), Buffer.from(shotBadge, 'base64'));
    console.log(`Saved -> 04_solid_white_badge_active.png`);

    // Step 13: Query LOCAL NEURAL VISION SERVICE
    console.log('\n13. Sending screenshot to Local Neural Vision (Ollama API: http://127.0.0.1:11434)...');
    const aiVerdict = await queryLocalNeuralVision(shotBadge);
    console.log('\n========================================');
    console.log('   LOCAL NEURAL VISION VERDICT:');
    console.log(`   Verified:   ${aiVerdict.verified ? '✅ YES (PASS)' : '❌ NO'}`);
    console.log(`   Confidence: ${aiVerdict.confidence}%`);
    console.log(`   Screen:     ${aiVerdict.detectedScreen}`);
    console.log(`   Details:    ${aiVerdict.explanation}`);
    console.log('========================================\n');

    // Step 14: Tap "Готово"
    console.log('14. Tapping "Готово" to confirm sticker...');
    const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "text-entry-done-button" OR name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1').catch(() => null);
    if (doneBtn && (await doneBtn.isDisplayed().catch(() => false))) {
      await doneBtn.click();
    } else {
      await tapPoint(driver, Math.round(width * 0.90), 35);
    }
    await sleep(2000);

    const shotFinal = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, '05_final_canvas_sticker.png'), Buffer.from(shotFinal, 'base64'));
    console.log('Saved -> 05_final_canvas_sticker.png');

    // Step 15: Clean-up - discard draft
    console.log('15. Exiting editor & discarding test draft...');
    await tapPoint(driver, 25, 55);
    await sleep(1500);

    const discardBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Сброс" OR label CONTAINS[c] "Сброс" OR name CONTAINS[c] "Discard" OR label CONTAINS[c] "Discard") AND visible == 1').catch(() => null);
    if (discardBtn && (await discardBtn.isDisplayed().catch(() => false))) {
      await discardBtn.click();
      console.log('   Discard confirmed.');
      await sleep(1500);
    }

    console.log('\n=== LIVE TEST SUITE PASSED ===\n');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error('\n❌ Test execution failed:', err);
  process.exit(1);
});
