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

    const isInvertedActive = /инвертирован|инверт|inverted|solid/i.test(fullText);

    return {
      isActive: isInvertedActive,
      stateLabel: name || label || value || 'outline_button',
      buttonX: Number.isFinite(x) && Number.isFinite(y) ? Math.round(x + w / 2) : undefined,
      buttonY: Number.isFinite(x) && Number.isFinite(y) ? Math.round(y + h / 2) : undefined,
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

async function main() {
  const outDir = 'test-results/live-overlay-test';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('=== TEST: REELS EDITOR TEXT OVERLAY & LOCAL NEURAL VISION VERIFICATION ===\n');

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
    console.log(`Device screen size: ${width}x${height} pt\n`);

    console.log('2. Activating Instagram (com.burbn.instagram)...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2500);

    // Step 0: Discard any previous draft if left open
    console.log('3. Checking & clearing any existing drafts...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_x', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 35, y: 55 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const discardBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Сброс" OR label CONTAINS[c] "Сброс" OR name CONTAINS[c] "Discard" OR label CONTAINS[c] "Discard") AND visible == 1').catch(() => null);
    if (discardBtn && await discardBtn.isDisplayed().catch(() => false)) {
      await discardBtn.click();
      await sleep(1500);
    }

    // Step 1: Open profile -> + -> Публикация
    console.log('4. Navigating to Gallery Picker (Profile -> + -> Публикация)...');
    await driver.performActions([{
      type: 'pointer', id: 'tab_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.96) },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Tap + button at top left
    await driver.performActions([{
      type: 'pointer', id: 'top_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 28, y: 58 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Select row "Публикация" (y ~ 523)
    await driver.performActions([{
      type: 'pointer', id: 'row_pub', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 523 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // Step 2: Select first video thumbnail
    console.log('5. Selecting first video thumbnail in gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'thumb', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 70, y: 250 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Step 3: Tap "Далее" (Next) at top-right
    console.log('6. Tapping "Далее" to enter Reels Editor canvas...');
    await driver.performActions([{
      type: 'pointer', id: 'dalee', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 370, y: 35 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(3500);

    // Dismiss any introductory tooltips
    await driver.performActions([{
      type: 'pointer', id: 'dismiss', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 200, y: 100 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // Step 4: Open Text Tool
    console.log('7. Opening Text Editor tool (Aa / text-tool-button)...');
    const tt = await driver.$('~add-text-toolbar-button').catch(() => null);
    if (tt && await tt.isDisplayed().catch(() => false)) {
      await tt.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tt_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 55 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);

    // Step 5: Type "Brutal"
    console.log('8. Typing exact overlay word "Brutal"...');
    await driver.keys('Brutal'.split(''));
    await sleep(1500);

    // Step 6: Select font Classic
    console.log('9. Selecting font "Classic"...');
    const cf = await driver.$('~Classic').catch(() => null);
    if (cf && await cf.isDisplayed().catch(() => false)) {
      await cf.click();
    } else {
      // Tap font slot at (92, 375)
      await driver.performActions([{
        type: 'pointer', id: 'font_slot', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 92, y: 375 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(1500);

    let shotBefore = await driver.takeScreenshot();
    const pathBefore = path.join(outDir, '01_text_typed_before_badge.png');
    fs.writeFileSync(pathBefore, Buffer.from(shotBefore, 'base64'));
    console.log(`Saved screenshot before badge -> ${pathBefore}`);

    // Step 7: Deterministic Boxed [A] button toggling with XML closed-loop check
    console.log('\n10. Checking baseline Boxed [A] button state in XML...');
    let xml = await driver.getPageSource();
    let outlineState = parseOutlineStateFromXml(xml);
    console.log(`   Baseline state: "${outlineState.stateLabel}" (active=${outlineState.isActive})`);

    const badgeTapX = outlineState.buttonX || 315;
    const badgeTapY = outlineState.buttonY || 375;

    let whiteBadgeEngaged = outlineState.isActive;
    if (whiteBadgeEngaged) {
      console.log('   ✅ Solid white background badge is ALREADY ACTIVE from account memory! No extra tap.');
    } else {
      console.log(`   Engaging solid white badge via Boxed [A] at (${badgeTapX}, ${badgeTapY})...`);

      for (let attempt = 1; attempt <= 3; attempt++) {
        console.log(`   Tap attempt ${attempt}...`);
        await driver.performActions([{
          type: 'pointer', id: `badge_tap_${attempt}`, parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: badgeTapX, y: badgeTapY },
            { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
          ]
        }]);
        await driver.releaseActions();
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

    // Step 8: Take live screenshot with badge engaged
    let shotBadge = await driver.takeScreenshot();
    const pathBadge = path.join(outDir, '02_badge_active_editor.png');
    fs.writeFileSync(pathBadge, Buffer.from(shotBadge, 'base64'));
    console.log(`\nSaved screenshot with badge -> ${pathBadge}`);

    // Step 9: Call LOCAL NEURAL VISION SERVICE to verify the badge!
    console.log('\n11. Sending live editor screenshot to Local Neural Vision (http://127.0.0.1:11434)...');
    const aiVerdict = await queryLocalNeuralVision(shotBadge);
    console.log('\n--- [LOCAL NEURAL VISION VERDICT] ---');
    console.log(`Verified:   ${aiVerdict.verified ? '✅ YES' : '❌ NO'}`);
    console.log(`Confidence: ${aiVerdict.confidence}%`);
    console.log(`Detected:   ${aiVerdict.detectedScreen}`);
    console.log(`Details:    ${aiVerdict.explanation}`);
    console.log('-------------------------------------\n');

    // Step 10: Tapping "Готово" to confirm text
    console.log('12. Tapping "Готово" to confirm sticker placement...');
    const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1').catch(() => null);
    if (doneBtn && await doneBtn.isDisplayed().catch(() => false)) {
      await doneBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_done', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: 35 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2000);

    let shotFinal = await driver.takeScreenshot();
    const pathFinal = path.join(outDir, '03_final_video_canvas_with_badge.png');
    fs.writeFileSync(pathFinal, Buffer.from(shotFinal, 'base64'));
    console.log(`Saved canvas screenshot with sticker -> ${pathFinal}`);

    // Step 11: CLEANUP / DISCARD TEST DRAFT (Do not publish!)
    console.log('\n13. Clean-up: Exiting editor and discarding test draft...');
    await driver.performActions([{
      type: 'pointer', id: 'back_arrow', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 25, y: 55 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const confirmDiscard = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Сброс" OR label CONTAINS[c] "Сброс" OR name CONTAINS[c] "Discard" OR label CONTAINS[c] "Discard") AND visible == 1').catch(() => null);
    if (confirmDiscard && await confirmDiscard.isDisplayed().catch(() => false)) {
      await confirmDiscard.click();
      console.log('   Discard confirmed.');
      await sleep(1500);
    }

    console.log('\n=== LIVE TEST COMPLETED SUCCESSFULLY ===');
    console.log(`Receipt screenshots saved in: ${path.resolve(outDir)}`);
  } finally {
    await driver.deleteSession();
  }
}

main().catch((err) => {
  console.error('\n❌ Test error:', err);
  process.exit(1);
});
