import fs from 'node:fs';
import path from 'node:path';
import { remote } from 'webdriverio';
import { WdaRelayService } from '../src/main/wda-relay-service.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STEP 1: ENSURING WDA RELAY IS READY ===');
  const wdaRelay = new WdaRelayService();
  await wdaRelay.ensureRunning();

  console.log('=== STEP 2: CONNECTING APPIUM DRIVER ===');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'warn',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:platformVersion': '15.8.5',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:wdaRemotePort': 8100,
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  try {
    console.log('Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2000);

    const { width, height } = await driver.getWindowSize();
    console.log(`Device screen dimensions: ${width}x${height}`);

    // Tap Home or Reels to get a clean state
    await driver.performActions([{
      type: 'pointer', id: 'tap_reels_tab', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.3), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Tap (+) Create button in top-left of Reels (x: 65, y: 65)
    console.log('Tapping (+) Create button at top-left (x: 65, y: 65)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_top_create_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 65, y: 65 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    const shot1 = path.join(outDir, 'direct_01_camera_or_gallery.png');
    await driver.saveScreenshot(shot1);
    console.log(`Saved screenshot -> ${shot1}`);

    // If Camera opened, tap Gallery thumbnail in bottom-left (x: 45, y: 690)
    console.log('Tapping gallery button / first thumbnail...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_gallery_btn', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 45, y: Math.round(height * 0.93) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    const shot2 = path.join(outDir, 'direct_02_gallery_opened.png');
    await driver.saveScreenshot(shot2);
    console.log(`Saved screenshot -> ${shot2}`);

    // Select first video in gallery (x: 20%, y: 35%)
    console.log('Tapping first video in gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_first_vid', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.2), y: Math.round(height * 0.35) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // Tap "Добавить" / "Далее" in top right (x: 360, y: 55) or bottom right (x: 360, y: 700)
    console.log('Tapping Add / Далее button to advance to Editor...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_add_top_right', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Also tap bottom-right Далее if needed
    await driver.performActions([{
      type: 'pointer', id: 'tap_next_bottom_right', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    const shot3 = path.join(outDir, 'direct_03_editor_preview.png');
    await driver.saveScreenshot(shot3);
    console.log(`Saved screenshot -> ${shot3}`);

    // Tap Text Tool (Aa) in top toolbar (x: 298, y: 55)
    console.log('Tapping Text Tool (Aa) in top toolbar...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_text_tool', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const shot4 = path.join(outDir, 'direct_04_text_editor_open.png');
    await driver.saveScreenshot(shot4);
    console.log(`Saved screenshot -> ${shot4}`);

    // Dump page source of text editor
    const textEditorXml = await driver.getPageSource();
    fs.writeFileSync(path.join(outDir, 'text_editor_tree.xml'), textEditorXml, 'utf8');

    console.log('Typing "Brutal"...');
    await driver.keys('Brutal'.split(''));
    await sleep(1500);

    const shot5 = path.join(outDir, 'direct_05_text_typed.png');
    await driver.saveScreenshot(shot5);
    console.log(`Saved screenshot -> ${shot5}`);

    // Tap the Highlight Background button (the [A] in square icon circled in red in user screenshot)
    // On 414x736 screen, it is in the top toolbar around x: 207 (middle), y: 55
    console.log('Tapping Highlight Background [A] button 1st time...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_highlight_btn_1', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot6 = path.join(outDir, 'direct_06_highlight_tapped_1.png');
    await driver.saveScreenshot(shot6);
    console.log(`Saved screenshot -> ${shot6}`);

    // Tap Highlight Background button 2nd time if needed to toggle white card style
    console.log('Tapping Highlight Background [A] button 2nd time...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_highlight_btn_2', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot7 = path.join(outDir, 'direct_07_highlight_tapped_2.png');
    await driver.saveScreenshot(shot7);
    console.log(`Saved screenshot -> ${shot7}`);

    // Tap "Готово" in top right (x: 370, y: 55)
    console.log('Tapping "Готово" / Done button...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_done', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const shot8 = path.join(outDir, 'direct_08_text_placed_center.png');
    await driver.saveScreenshot(shot8);
    console.log(`Saved screenshot -> ${shot8}`);

    // Drag text sticker from center (x: 50%, y: 45%) to bottom (x: 50%, y: 74%)
    console.log('Dragging text sticker to bottom area (x: 50%, y: 74%)...');
    await driver.performActions([{
      type: 'pointer', id: 'drag_sticker_to_bottom', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 150 },
        { type: 'pointerMove', duration: 500, x: Math.round(width * 0.5), y: Math.round(height * 0.74) },
        { type: 'pause', duration: 150 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const shot9 = path.join(outDir, 'direct_09_sticker_at_bottom.png');
    await driver.saveScreenshot(shot9);
    console.log(`Saved screenshot -> ${shot9}`);

    console.log('=== DIRECT REELS EDITOR TEST COMPLETED ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch(console.error);
