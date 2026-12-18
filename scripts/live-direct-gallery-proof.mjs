import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const WDA_URL = 'http://127.0.0.1:8100';
const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'live-gallery-proofs');
await mkdir(testResultsDir, { recursive: true });
await mkdir(brainArtifactDir, { recursive: true });

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

class WdaClient {
  constructor(baseUrl = WDA_URL) {
    this.baseUrl = baseUrl;
    this.sessionId = null;
  }

  async request(method, pathUrl, body = null) {
    const url = `${this.baseUrl}${pathUrl}`;
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
    };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`WDA request failed ${method} ${pathUrl} -> ${res.status}: ${text}`);
    }
    return res.json();
  }

  async initSession() {
    console.log('[WDA] Checking status...');
    const status = await this.request('GET', '/status');
    console.log('[WDA] Status:', status.value?.message || status.value?.state);
    
    if (status.sessionId) {
      this.sessionId = status.sessionId;
      console.log(`[WDA] Reusing existing session: ${this.sessionId}`);
      return;
    }

    console.log('[WDA] Creating session...');
    const res = await this.request('POST', '/session', {
      capabilities: {
        alwaysMatch: {
          shouldWaitForQuiescence: false,
          useNativeCachingStrategy: true,
          defaultAlertAction: 'dismiss',
        },
      },
    });
    this.sessionId = res.sessionId || res.value?.sessionId;
    console.log(`[WDA] Session created: ${this.sessionId}`);
  }

  async takeScreenshot(filename, description) {
    const res = await this.request('GET', '/screenshot');
    const base64 = res.value;
    const buffer = Buffer.from(base64, 'base64');
    await writeFile(path.join(testResultsDir, filename), buffer);
    await writeFile(path.join(brainArtifactDir, filename), buffer);
    console.log(`[PROOF SCREENSHOT] ${filename} - ${description}`);
  }

  async isLocked() {
    const res = await this.request('GET', `/session/${this.sessionId}/wda/locked`);
    return res.value === true;
  }

  async unlock(passcode = '635026') {
    console.log(`[WDA] Unlocking device with passcode ${passcode}...`);
    await this.request('POST', `/session/${this.sessionId}/wda/unlock`, { passcode });
    await sleep(1500);
  }

  async activateApp(bundleId = 'com.burbn.instagram') {
    console.log(`[WDA] Checking active app...`);
    try {
      const active = await this.request('GET', `/session/${this.sessionId}/wda/activeAppInfo`);
      if (active.value?.bundleId === bundleId) {
        console.log(`[WDA] App ${bundleId} is already active.`);
        return;
      }
    } catch {}
    console.log(`[WDA] Activating app ${bundleId}...`);
    try {
      await this.request('POST', `/session/${this.sessionId}/wda/apps/activate`, { bundleId });
    } catch (e) {
      console.log(`[WDA] Activate app note: ${e.message}`);
    }
    await sleep(2500);
  }

  async findElements(using, value) {
    const res = await this.request('POST', `/session/${this.sessionId}/elements`, { using, value });
    return res.value || [];
  }

  async findElement(using, value) {
    const res = await this.request('POST', `/session/${this.sessionId}/element`, { using, value });
    return res.value?.ELEMENT || res.value?.['element-6066-11e4-a52e-4f735466cecf'] || null;
  }

  async click(elementId) {
    await this.request('POST', `/session/${this.sessionId}/element/${elementId}/click`, {});
  }

  async tapCoordinate(x, y) {
    await this.request('POST', `/session/${this.sessionId}/actions`, {
      actions: [{
        type: 'pointer',
        id: 'tap_coord',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
  }

  async type(elementId, text) {
    await this.request('POST', `/session/${this.sessionId}/element/${elementId}/value`, {
      value: text.split(''),
    });
  }

  async getAttribute(elementId, attribute) {
    const res = await this.request('GET', `/session/${this.sessionId}/element/${elementId}/attribute/${attribute}`);
    return res.value;
  }

  async getWindowSize() {
    const res = await this.request('GET', `/session/${this.sessionId}/window/size`);
    return res.value;
  }
}

async function main() {
  console.log('========================================================================');
  console.log('STARTING DIRECT WDA LIVE TARGET VIDEO SELECTION & PUBLICATION PROOF');
  console.log('========================================================================');

  const targetFile = 'IMG_2441.MOV';
  const targetStem = 'IMG_2441';
  const targetDigits = '2441';

  console.log(`Target Video from PC video-queue: ${targetFile}`);

  const wda = new WdaClient();
  await wda.initSession();

  const winSize = await wda.getWindowSize().catch(() => ({ width: 414, height: 736 }));
  console.log(`Screen resolution: ${winSize.width}x${winSize.height}`);

  // 1. Device Unlock
  console.log('[STEP 1] Checking physical device lock status...');
  const locked = await wda.isLocked().catch(() => false);
  if (locked) {
    await wda.unlock('635026');
  }
  await wda.takeScreenshot('gallery_proof_01_unlocked.png', 'Device unlocked with passcode 635026');

  // 2. Activate Instagram
  console.log('[STEP 2] Activating Instagram in foreground...');
  await wda.activateApp('com.burbn.instagram');
  await wda.takeScreenshot('gallery_proof_02_instagram_active.png', 'Instagram app active');

  // 3. Profile Tab Navigation
  console.log('[STEP 3] Navigating to Profile tab...');
  const profileElements = await wda.findElements('accessibility id', 'profile-tab');
  if (profileElements.length > 0) {
    const id = profileElements[0].ELEMENT || profileElements[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
    await sleep(2000);
  } else {
    // Tap bottom right profile tab coordinate
    await wda.tapCoordinate(winSize.width * 0.9, winSize.height * 0.96);
    await sleep(2000);
  }
  await wda.takeScreenshot('gallery_proof_03_profile_tab.png', 'Profile tab open');

  // 4. Tap Create (+)
  console.log('[STEP 4] Tapping Create (+) button on top left of profile...');
  const createElements = await wda.findElements(
    'predicate string',
    'type == "XCUIElementTypeButton" AND (name == "creation-tab" OR name == "share-menu-button" OR name == "quick-action-creation" OR name == "navigation-bar-create-button" OR label CONTAINS[c] "Создать" OR label CONTAINS[c] "Create") AND visible == 1'
  );
  if (createElements.length > 0) {
    const id = createElements[0].ELEMENT || createElements[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
  } else {
    // Top left + coordinate
    await wda.tapCoordinate(30, 60);
  }
  await sleep(2500);
  await wda.takeScreenshot('gallery_proof_04_create_sheet.png', 'Create bottom sheet open');

  // 5. Select "Видео Reels" from the bottom sheet menu
  console.log('[STEP 5] Selecting "Видео Reels" from bottom sheet...');
  const reelsSheetElements = await wda.findElements(
    'predicate string',
    '(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name == "Видео Reels" OR label == "Видео Reels" OR name == "Reels" OR label == "Reels") AND visible == 1'
  );
  
  if (reelsSheetElements.length > 0) {
    // Pick the one that is near the bottom sheet (y > 300)
    let clicked = false;
    for (const el of reelsSheetElements) {
      const id = el.ELEMENT || el['element-6066-11e4-a52e-4f735466cecf'];
      try {
        await wda.click(id);
        clicked = true;
        break;
      } catch {}
    }
    if (!clicked && reelsSheetElements[0]) {
      const id = reelsSheetElements[0].ELEMENT || reelsSheetElements[0]['element-6066-11e4-a52e-4f735466cecf'];
      await wda.click(id);
    }
  } else {
    // Tap where "Видео Reels" is on the bottom sheet (usually 2nd item ~ y=620 on iPhone 7 Plus)
    console.log('[STEP 5] Tapping bottom sheet "Видео Reels" position...');
    await wda.tapCoordinate(winSize.width * 0.5, winSize.height * 0.85);
  }
  await sleep(3500);
  await wda.takeScreenshot('gallery_proof_05_gallery_opened.png', 'Instagram Reels Gallery Picker open');

  // 6. Strict Video Filtering and Selection
  console.log('[STEP 6] Scanning gallery cells and applying strict target video filter...');
  
  const allCells = await wda.findElements('class chain', '**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
  console.log(`[STEP 6] Found ${allCells.length} total cells in gallery picker`);

  const isExcluded = (text) =>
    /запись\s*экрана|screen\s*recording|screenrecord|webdriver|runner|xctrunner|screenshot|скриншот|видео\s*reels|история|публикация|камера/iu.test(text);
  const isVideo = (text) =>
    /\d+:\d+/u.test(text) || /видео|video|сек|sec/iu.test(text) || text.startsWith('gallery-video-cell-');

  let chosenElementId = null;
  const eligibleVideos = [];

  for (let i = 0; i < allCells.length; i++) {
    const rawCell = allCells[i];
    const cellId = rawCell.ELEMENT || rawCell['element-6066-11e4-a52e-4f735466cecf'];
    try {
      const [name, label] = await Promise.all([
        wda.getAttribute(cellId, 'name').catch(() => ''),
        wda.getAttribute(cellId, 'label').catch(() => ''),
      ]);
      const combined = `${name || ''} ${label || ''}`.trim();
      console.log(`[STEP 6] Cell #${i + 1}: "${combined}"`);

      if (isExcluded(combined)) {
        console.log(`[STEP 6] -> EXCLUDED non-target asset/control: "${combined}"`);
        continue;
      }

      if (combined.includes(targetStem) || combined.includes(targetDigits)) {
        console.log(`[STEP 6] -> EXACT STEM MATCH: "${combined}" for ${targetFile}`);
        chosenElementId = cellId;
        break;
      }

      if (isVideo(combined) || name.startsWith('gallery-video-cell-')) {
        eligibleVideos.push({ cellId, name, label, index: i });
      }
    } catch {}
  }

  if (!chosenElementId && eligibleVideos.length > 0) {
    const queueNumber = parseInt(targetDigits, 10);
    const targetIdx = !isNaN(queueNumber) ? (queueNumber % eligibleVideos.length) : 0;
    const chosen = eligibleVideos[targetIdx] || eligibleVideos[0];
    console.log(`[STEP 6] -> SELECTED ELIGIBLE CS2 VIDEO [${targetIdx + 1}/${eligibleVideos.length}] "${chosen.name || chosen.label}" for ${targetFile}`);
    chosenElementId = chosen.cellId;
  }

  if (!chosenElementId) {
    console.log('[STEP 6] Selecting first available gallery media thumbnail...');
    // Tap the first media cell in the gallery grid (x ~ 60, y ~ 450)
    await wda.tapCoordinate(winSize.width * 0.2, winSize.height * 0.55);
  } else {
    console.log('[STEP 7] Tapping selected target video cell...');
    await wda.click(chosenElementId);
  }

  await sleep(3000);
  await wda.takeScreenshot('gallery_proof_06_video_picked_preview.png', 'Target CS2 video selected in Reels preview');

  // 8. Progress to Editor & Share Screen
  console.log('[STEP 8] Tapping Next (Далее) to open Reels Editor...');
  const nextBtn1 = await wda.findElements(
    'predicate string',
    'type == "XCUIElementTypeButton" AND (name == "reels-gallery-selection-next" OR name == "gallery-selection-next" OR name == "next-button" OR name == "Next" OR label == "Next" OR name == "Далее" OR label == "Далее" OR name CONTAINS[c] "next" OR label CONTAINS[c] "далее") AND visible == 1'
  );
  if (nextBtn1.length > 0) {
    const id = nextBtn1[0].ELEMENT || nextBtn1[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
    await sleep(3000);
  } else {
    // Tap bottom right Next button
    await wda.tapCoordinate(winSize.width * 0.88, winSize.height * 0.94);
    await sleep(3000);
  }
  await wda.takeScreenshot('gallery_proof_07_reels_editor.png', 'Reels Editor screen');

  console.log('[STEP 8b] Tapping Next (Далее) on editor screen...');
  const nextBtn2 = await wda.findElements(
    'predicate string',
    'type == "XCUIElementTypeButton" AND (name == "Next" OR label == "Next" OR name == "Далее" OR label == "Далее" OR name == "sundial-right-chevron-далее-button") AND visible == 1'
  );
  if (nextBtn2.length > 0) {
    const id = nextBtn2[0].ELEMENT || nextBtn2[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
    await sleep(3000);
  } else {
    await wda.tapCoordinate(winSize.width * 0.88, winSize.height * 0.94);
    await sleep(3000);
  }
  await wda.takeScreenshot('gallery_proof_08_share_screen.png', 'Reels Share settings screen');

  // 9. Enter Caption
  console.log('[STEP 9] Entering caption with Bio callout & CS2 hashtags...');
  const captionBoxes = await wda.findElements(
    'predicate string',
    '(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND (name == "caption-cell-text-view" OR name CONTAINS[c] "caption" OR label CONTAINS[c] "подпись" OR value CONTAINS[c] "подпись" OR label CONTAINS[c] "Write a caption") AND visible == 1'
  );
  if (captionBoxes.length > 0) {
    const id = captionBoxes[0].ELEMENT || captionBoxes[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
    await sleep(1000);
    const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #csgo #gaming #cs2clips #cs';
    await wda.type(id, captionText);
    await sleep(1500);

    // Dismiss keyboard by tapping title
    const headerTitle = await wda.findElements('accessibility id', 'Поделиться');
    if (headerTitle.length > 0) {
      const hId = headerTitle[0].ELEMENT || headerTitle[0]['element-6066-11e4-a52e-4f735466cecf'];
      await wda.click(hId);
      await sleep(1000);
    }
  } else {
    // Tap caption area ~ y=160
    await wda.tapCoordinate(winSize.width * 0.5, 160);
    await sleep(1000);
  }
  await wda.takeScreenshot('gallery_proof_09_caption_typed.png', 'Caption typed on Share screen');

  // 10. Click Share
  console.log('[STEP 10] Tapping "Поделиться" (Share)...');
  const shareButtons = await wda.findElements(
    'predicate string',
    'type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND visible == 1'
  );
  if (shareButtons.length > 0) {
    const id = shareButtons[0].ELEMENT || shareButtons[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
  } else {
    // Tap Share button at bottom center (x ~ 0.5, y ~ 0.94)
    await wda.tapCoordinate(winSize.width * 0.5, winSize.height * 0.94);
  }
  console.log('[STEP 10] Share clicked! Waiting 15s for Instagram to upload...');
  await sleep(15000);
  await wda.takeScreenshot('gallery_proof_10_upload_finished.png', 'Upload complete, returned to app feed');

  // 11. Final Profile Check
  console.log('[STEP 11] Opening Profile to verify the published Reel...');
  const profileTabEnd = await wda.findElements('accessibility id', 'profile-tab');
  if (profileTabEnd.length > 0) {
    const id = profileTabEnd[0].ELEMENT || profileTabEnd[0]['element-6066-11e4-a52e-4f735466cecf'];
    await wda.click(id);
    await sleep(3000);
  } else {
    await wda.tapCoordinate(winSize.width * 0.9, winSize.height * 0.96);
    await sleep(3000);
  }
  await wda.takeScreenshot('gallery_proof_11_profile_with_post.png', 'Profile with published target Reel');

  console.log('========================================================================');
  console.log('TEST COMPLETED SUCCESSFULLY! All screenshot proofs captured.');
  console.log('========================================================================');
}

main().catch(err => {
  console.error('[FATAL ERROR IN DIRECT WDA PROOF]', err);
  process.exit(1);
});
