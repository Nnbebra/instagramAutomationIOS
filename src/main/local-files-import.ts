import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';
import { activeAppInfo } from './target-app-activator.js';
import { invalidatePageSourceCache, tapPoint, type ScenarioContext } from './scenarios/context.js';
import { newestLocalVideo } from './local-photos-asset-hash.js';
import { transferFilesVideo } from './local-mediaseeder-usb.js';
import type { MediaSeederImportRequest } from './mediaseeder-inventory-upload.js';

const files = 'com.apple.DocumentsApp';
type Match = (node: IndexedXmlNode) => boolean;
const button = (label: RegExp): Match => n => n.type === 'XCUIElementTypeButton' && label.test(n.label || n.name);
const local = /^(On My iPhone|На iPhone|На моем iPhone|На моём iPhone)$/iu;
const save = button(/^(Save Video|Сохранить видео)$/iu);

export async function importThroughFiles(context: ScenarioContext, source: string, request: MediaSeederImportRequest) {
  const { driver, config, signal } = context;
  const udid = config.deviceUdid;
  if (!udid || config.localDeviceTarget !== 'iphone-7-plus') throw new Error('Unexpected Files target.');
  const before = await newestLocalVideo(udid);
  signal.throwIfAborted();
  const filename = await transferFilesVideo(config.mediaSeederBundleId, udid, request, source);
  const title = filename.slice(0, filename.lastIndexOf('.'));
  const check = async () => {
    signal.throwIfAborted();
    if ((await activeAppInfo(driver)).bundleId !== files) throw new Error('Files is not in the foreground.');
  };
  const read = async () => {
    await check();
    invalidatePageSourceCache(driver);
    const nodes = parseXmlNodes(await driver.getPageSource());
    if (nodes.some(n => n.visible && n.type === 'XCUIElementTypeAlert')) throw new Error('Files is showing an alert.');
    return nodes;
  };
  const unique = (nodes: IndexedXmlNode[], match: Match) => {
    const found = nodes.filter(n => n.visible && n.enabled && match(n));
    return found.length === 1 ? found[0] : undefined;
  };
  const tap = async (n: IndexedXmlNode | undefined, label: string) => {
    if (!n) throw new Error(`Required Files control is missing or ambiguous (${label}).`);
    context.log?.('info', `[Files] tap ${label} @ (${n.centerX}, ${n.centerY})`);
    await check();
    await tapPoint(driver, n.centerX, n.centerY);
    await driver.pause(800);
  };
  try {
    await driver.activateApp(files);
    await driver.pause(1200);
    let nodes = await read();
    const cancel = unique(nodes, button(/^(Cancel|Отменить|Отмена)$/iu));
    if (cancel && nodes.some(n => n.visible && n.type === 'XCUIElementTypeSearchField')) {
      await tap(cancel, 'cancel');
      nodes = await read();
    }
    const search = unique(nodes, n => n.type === 'XCUIElementTypeSearchField');
    await tap(search, 'search');
    nodes = await read();
    const scope = unique(nodes, button(local));
    if (scope?.value !== '1') await tap(scope, 'scope');
    nodes = await read();
    if (unique(nodes, button(local))?.value !== '1') throw new Error('Local Files search scope not confirmed.');
    await (await driver.$('-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1')).setValue(title);
    const expectedCellName = title.toLowerCase() + ', ' + (filename.split('.').pop() ?? '').toLowerCase();
    const cellMatch: Match = n => n.type === 'XCUIElementTypeCell' && n.name.toLowerCase() === expectedCellName;
    let cell: IndexedXmlNode | undefined;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await driver.pause(attempt === 0 ? 1500 : 1200);
      nodes = await read();
      cell = unique(nodes, cellMatch);
      if (!cell) {
        // iOS 15 Files sometimes reports visible="false" on on-screen search result cells.
        const { width, height } = await driver.getWindowSize();
        const onScreen = nodes.filter(n => n.enabled && n.width > 0 && n.height > 0
          && n.centerX > 0 && n.centerX < width && n.centerY > 110 && n.centerY < height && cellMatch(n));
        if (onScreen.length === 1) cell = onScreen[0];
      }
      if (cell) break;
      context.log?.('info', `[Files] waiting for search result "${expectedCellName}" (attempt ${attempt + 1}/6)`);
    }
    await tap(cell, 'result-cell');
    await driver.pause(600);
    nodes = await read();
    if (!unique(nodes, n => n.type === 'XCUIElementTypeNavigationBar' && n.name === title)) throw new Error('Wrong file preview.');
    await tap(unique(nodes, n => n.name === 'QLOverlayDefaultActionButtonAccessibilityIdentifier'), 'preview-share');
    nodes = await read();
    if (!unique(nodes, save) && nodes.some(save)) {
      const { width, height } = await driver.getWindowSize();
      const x = Math.round(width / 2);
      await check();
      await driver.performActions([{ type: 'pointer', id: 'files-sheet', parameters: { pointerType: 'touch' }, actions: [
        { type: 'pointerMove', duration: 0, x, y: Math.round(height * 0.93) },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 450, x, y: Math.round(height * 0.375) },
        { type: 'pointerUp', button: 0 },
      ] }]);
      await driver.pause(800);
      nodes = await read();
    }
    if (!nodes.some(n => n.type === 'XCUIElementTypeNavigationBar' && n.name === title)) throw new Error('File preview changed.');
    await tap(unique(nodes, save), 'save-video');
    await driver.pause(1800);
    const after = await newestLocalVideo(udid);
    if (after.index <= before.index || !after.assetId) throw new Error('No new Photos video after Save Video.');
    const doneButton = unique(await read(), n => n.name === 'QLOverlayDoneButtonAccessibilityIdentifier');
    if (doneButton) await tap(doneButton, 'preview-done');
    // The caller verifies the exact new Photos resource over USB before opening Instagram.
    return { ...request, status: 'success' as const, localIdentifier: after.assetId };
  } finally {
    await transferFilesVideo(config.mediaSeederBundleId, udid, request).catch(() =>
      context.log('warn', '[Files] Could not remove temporary copy ' + filename));
  }
}
