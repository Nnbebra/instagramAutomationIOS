import { parseTextSizeSliderFromXml } from './reels-text-size.js';
import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';
import { activeAppInfo } from './target-app-activator.js';
import { dismissSystemAlertSafely } from './device-unlock.js';
import { delay, dragPoint, tapPoint, type ScenarioContext } from './scenarios/context.js';
import { captionTypingChunks, humanPauseMs } from './publication-human-pause.js';
import { PNG } from 'pngjs';

const textLabel = /^(?:Text on your story|Текст в вашей истории)$/iu;
const visible = (node: IndexedXmlNode) => node.visible && node.width > 0 && node.height > 0;
const field = (node: IndexedXmlNode) => node.type === 'XCUIElementTypeTextView' && textLabel.test(node.label || node.name);
const exactStickers = (xml: string, text: string) => parseXmlNodes(xml).filter(node => visible(node) && field(node) && node.value === text);

export function readExactReelsSticker(xml: string, text: string): IndexedXmlNode | undefined {
  const matches = exactStickers(xml, text);
  return matches.length === 1 ? matches[0] : undefined;
}

export function hasSolidWhiteReelsBadge(screenshot: string, sticker: IndexedXmlNode, viewport: { width: number; height: number }): boolean {
  const png = PNG.sync.read(Buffer.from(screenshot, 'base64'));
  const scaleX = png.width / viewport.width;
  const scaleY = png.height / viewport.height;
  const x = sticker.centerX;
  const y = sticker.centerY;
  const pixel = (offsetX: number, offsetY: number) => {
    const px = Math.max(0, Math.min(png.width - 1, Math.round((x + offsetX) * scaleX)));
    const py = Math.max(0, Math.min(png.height - 1, Math.round((y + offsetY) * scaleY)));
    const offset = (py * png.width + px) * 4;
    return [png.data[offset]!, png.data[offset + 1]!, png.data[offset + 2]!];
  };
  const whiteBand = (sign: number) => [12, 14, 16, 18, 20, 22].some(offsetY =>
    Array.from({ length: 19 }, (_, i) => pixel((i - 9) * 3.5, sign * offsetY))
      .filter(rgb => rgb.every(value => value >= 239)).length >= 17);
  const blackLetters = [-7, 0, 7].some(offsetY =>
    Array.from({ length: 19 }, (_, i) => pixel(i * 4 - 36, offsetY))
      .filter(rgb => rgb.every(value => value <= 40)).length >= 3);
  return whiteBand(-1) && whiteBand(1) && blackLetters;
}

export function hasExactLocalReelsCaption(xml: string, expected: string): boolean {
  const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
  const matches = parseXmlNodes(xml).filter(node => visible(node) && node.type === 'XCUIElementTypeTextView'
    && ['caption-cell-text-view', 'caption-input'].includes(node.name));
  return matches.length === 1 && normalize(matches[0]!.value || matches[0]!.label) === normalize(expected);
}

export async function applyLocalReelsCaption(context: ScenarioContext, caption: string): Promise<void> {
  const { driver, signal } = context;
  const read = async () => {
    signal.throwIfAborted();
    if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
      const dismissed = await dismissSystemAlertSafely(driver, { log: context.log }).catch(() => false);
      if (dismissed) {
        await driver.pause(600);
      }
      if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
        throw new Error('Instagram left the foreground during caption editing.');
      }
    }
    return parseXmlNodes(await driver.getPageSource()).filter(visible);
  };
  const share = (nodes: IndexedXmlNode[]) => nodes.some(node => node.enabled && node.name === 'share-sheet-share-button');
  const editorConfirmation = (nodes: IndexedXmlNode[]) => {
    if (share(nodes) || !nodes.some(node => node.type === 'XCUIElementTypeStaticText'
      && /^(?:Caption|Подпись)$/iu.test(node.label))) return undefined;
    const buttons = nodes.filter(node => node.enabled && node.type === 'XCUIElementTypeButton'
      && /^(?:OK|Done|ОК|Готово)$/u.test(node.name) && node.centerY < 120);
    return buttons.length === 1 ? buttons[0] : undefined;
  };
  const selector = '-ios predicate string:type == "XCUIElementTypeTextView" AND name == "caption-cell-text-view" AND visible == 1';
  const initial = await read();
  if (share(initial)) {
    await (await driver.$(selector)).click();
  } else if (!editorConfirmation(initial)) {
    throw new Error('Instagram did not expose a verified Reel caption screen.');
  }
  await driver.waitUntil(async () => Boolean(editorConfirmation(await read())), {
    timeout: 10_000, interval: 500, timeoutMsg: 'Instagram did not open the dedicated caption editor.',
  });
  // Sending the caption in chunks triggers Instagram's live hashtag completion.
  const captionField = await driver.$(selector);
  await captionField.clearValue();
  for (const chunk of captionTypingChunks(caption)) {
    signal.throwIfAborted();
    await captionField.addValue(chunk);
    const computeMs = 0;
    const pauseMs = humanPauseMs('captionTyping', context.random);
    context.log('info', `[HumanPause] captionTyping computeMs=${computeMs} pauseMs=${pauseMs}`);
    await delay(pauseMs, signal);
  }
  let confirmation: IndexedXmlNode | undefined;
  await driver.waitUntil(async () => {
    const nodes = await read();
    confirmation = editorConfirmation(nodes);
    return Boolean(confirmation && nodes.some(node => node.name === 'caption-cell-text-view' && node.value === caption));
  }, { timeout: 10_000, interval: 500, timeoutMsg: 'Instagram did not retain the exact caption while editing.' });
  await (await driver.$(`~${confirmation!.name}`)).click();
  await driver.waitUntil(async () => {
    const nodes = await read();
    return share(nodes) && nodes.some(node => node.name === 'caption-cell-text-view' && node.value === caption);
  }, { timeout: 10_000, interval: 500, timeoutMsg: 'Instagram did not retain the exact caption after confirmation.' });
}

export async function applyLocalReelsTextOverlays(
  context: ScenarioContext, overlays: { topText: string; bottomText: string },
): Promise<void> {
  const { driver, signal } = context;
  const { width, height } = await driver.getWindowSize();
  if (!overlays.topText.trim() || !overlays.bottomText.trim() || overlays.topText === overlays.bottomText) {
    throw new Error('Two different non-empty Reel overlays are required.');
  }
  const requireInstagram = async () => {
    signal.throwIfAborted();
    if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
      const dismissed = await dismissSystemAlertSafely(driver, { log: context.log }).catch(() => false);
      if (dismissed) {
        await driver.pause(600);
      }
      if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
        throw new Error('Instagram left the foreground during text editing.');
      }
    }
  };
  const read = async () => {
    await requireInstagram();
    return driver.getPageSource();
  };
  const wait = async (label: string, check: (xml: string) => boolean, timeout = 9_000) => {
    let xml = '';
    await driver.waitUntil(async () => { xml = await read(); return check(xml); }, { timeout, interval: 500, timeoutMsg: label });
    return xml;
  };
  const buttons = (xml: string, name: string) => parseXmlNodes(xml).filter(node => visible(node)
    && node.enabled && node.type === 'XCUIElementTypeButton' && node.name === name);
  const matchingButtons = (xml: string, matcher: (node: IndexedXmlNode) => boolean) => parseXmlNodes(xml)
    .filter(node => visible(node) && node.enabled && node.type === 'XCUIElementTypeButton' && matcher(node));
  const isFontButton = (node: IndexedXmlNode) => node.name === 'text_tool_font' || /^(?:Font|Шрифт)\s*,/iu.test(node.name);
  const isKeyboardButton = (node: IndexedXmlNode) => node.name === 'text_tool_keyboard' || /^(?:Keyboard|Клавиатура)\s*,/iu.test(node.name);
  const isEmphasisButton = (node: IndexedXmlNode) => node.name === 'text_tool_emphasis' || /\boutline\b|\bemphasis\b|обводк/iu.test(node.name);
  const tap = async (node: IndexedXmlNode) => {
    await requireInstagram();
    if (node.centerX < 0 || node.centerX >= width || node.centerY < 0 || node.centerY >= height) throw new Error('Text control is outside the viewport.');
    // W3C coordinate tap is 1 RPC and reliable on iOS 15.8 editor toolbars,
    // where element.click() frequently no-ops on iPhone 7 Plus.
    await tapPoint(driver, node.centerX, node.centerY);
  };
  const clickUnique = async (xml: string, name: string) => {
    const matches = buttons(xml, name);
    if (matches.length !== 1) throw new Error(`The text control ${name} is missing or ambiguous.`);
    await tap(matches[0]!);
  };
  const clickUniqueMatch = async (xml: string, label: string, matcher: (node: IndexedXmlNode) => boolean) => {
    const matches = matchingButtons(xml, matcher);
    if (matches.length !== 1) throw new Error(`The text control ${label} is missing or ambiguous.`);
    await tap(matches[0]!);
  };
  const done = 'text-entry-done-button';
  const requireWhiteBadge = async (xml: string, text: string) => {
    // Instagram can reuse the same accessibility label for distinct styles.
    for (let attempt = 0; attempt <= 5; attempt += 1) {
      const options = matchingButtons(xml, isEmphasisButton);
      if (options.length !== 1) break;
      const sticker = readExactReelsSticker(xml, text);
      if (!sticker) throw new Error('Instagram lost the exact text while setting its background.');
      if (hasSolidWhiteReelsBadge(await driver.takeScreenshot(), sticker, { width, height })) return xml;
      if (attempt === 5) break;
      await tap(options[0]!);
      await driver.pause(400);
      xml = await read();
    }
    throw new Error('Instagram did not confirm the white text badge.');
  };
  const onPreview = (xml: string) => buttons(xml, 'sundial-right-chevron-next-button').length === 1
    && buttons(xml, done).length === 0;
  const bottomRatio = height <= 750 ? 0.68 : 0.74;
  const zones = [{ text: overlays.topText, ratio: 0.18 }, { text: overlays.bottomText, ratio: bottomRatio }];
  const inZone = (xml: string, text: string, ratio: number) => {
    const node = readExactReelsSticker(xml, text);
    return Boolean(node && Math.abs(node.centerY / height - ratio) <= 0.055);
  };
  for (const { text, ratio } of zones) {
    let preview = await wait('The Reel preview was unavailable before editing.', onPreview);
    if (inZone(preview, text, ratio)) continue;
    if (exactStickers(preview, text).length > 1) throw new Error('Instagram exposed duplicate overlays for the same text.');
    if (!readExactReelsSticker(preview, text)) {
      await clickUnique(preview, 'add-text-toolbar-button');
      const empty = await wait('No unique empty text editor opened.', xml => buttons(xml, done).length === 1
        && parseXmlNodes(xml).filter(node => visible(node) && node.enabled && field(node) && !node.value).length === 1);
      await clickUniqueMatch(empty, 'text_tool_font', isFontButton);
      const classic = (xml: string) => {
        const nodes = parseXmlNodes(xml).filter(node => visible(node) && node.enabled);
        const cells = nodes.filter(node => node.name.startsWith('text_tool_font_cell_')
          && /^(?:Classic|Классический|Классика)$/iu.test(node.label));
        if (cells.length > 0) return cells;
        return nodes.filter(node => (node.type === 'XCUIElementTypeStaticText' || node.type === 'XCUIElementTypeButton')
          && /^(?:Classic|Классический|Классика)$/iu.test(node.label || node.name));
      };
      let styled = await read();
      if (classic(styled).length !== 1) {
        const offscreenClassic = parseXmlNodes(styled).find(node => node.enabled
          && (node.type === 'XCUIElementTypeStaticText' || node.type === 'XCUIElementTypeButton')
          && /^(?:Classic|Классический|Классика)$/iu.test(node.label || node.name)
          && !node.visible);
        if (offscreenClassic) {
          // Font sheet can open scrolled past the top row on iOS 15; swipe down gently to reveal Classic.
          await dragPoint(driver, Math.round(width * 0.5), Math.round(height * 0.62), Math.round(width * 0.5), Math.round(height * 0.85));
          await driver.pause(450);
        }
      }
      styled = await wait('Instagram did not expose a unique Classic font.', xml => classic(xml).length === 1);
      const classicNode = classic(styled)[0]!;
      if (classicNode.name.startsWith('text_tool_font_cell_')) {
        if (classicNode.value !== '1') {
          await tap(classicNode);
          styled = await wait('Instagram did not select the Classic font.', xml => classic(xml).some(node => node.value === '1'));
        }
      } else {
        await tap(classicNode);
        await driver.pause(400);
        styled = await read();
      }
      await clickUniqueMatch(styled, 'text_tool_keyboard', isKeyboardButton);
      const ready = await wait('The styled overlay no longer has a unique empty text field.', xml =>
        buttons(xml, done).length === 1 && parseXmlNodes(xml).filter(node => visible(node) && node.enabled && field(node) && !node.value).length === 1);
      const input = parseXmlNodes(ready).find(node => visible(node) && node.enabled && field(node) && !node.value)!;
      const safeLabel = input.label === 'Text on your story' ? 'Text on your story' : 'Текст в вашей истории';
      const editable = await driver.$(`-ios predicate string:type == "XCUIElementTypeTextView" AND label == "${safeLabel}" AND (value == nil OR value == "") AND visible == 1`);
      await editable.setValue(text);
      const typed = await wait('Instagram did not retain the exact overlay text.', xml => Boolean(readExactReelsSticker(xml, text))
        && buttons(xml, done).length === 1);
      let sized = typed;
      const slider = parseTextSizeSliderFromXml(typed, width, height, true);
      // Instagram may carry the last size into the second sticker. Do not shrink it twice.
      const currentSize = Number(slider.value);
      if (slider.found && !(currentSize > 0 && currentSize <= 27)) {
        await requireInstagram();
        await dragPoint(driver, slider.x, slider.fromY, slider.x, slider.toY);
        await driver.pause(350);
        sized = await wait('Text did not survive the size adjustment.', xml =>
          Boolean(readExactReelsSticker(xml, text)) && buttons(xml, done).length === 1);
        const after = parseTextSizeSliderFromXml(sized, width, height, true);
        context.log('info', `[Reels text] Size ${slider.value ?? '?'} -> ${after.value ?? '?'} (${width}x${height})`);
      } else if (!slider.found) {
        context.log('warn', '[Reels text] Ползунок размера не найден, оставлен размер редактора.');
      }
      const confirmedStyle = await requireWhiteBadge(sized, text);
      await clickUnique(confirmedStyle, done);
      preview = await wait('Instagram did not retain the committed overlay.',
        xml => onPreview(xml) && Boolean(readExactReelsSticker(xml, text)), 20_000);
    }
    const targetY = Math.round(height * ratio);
    for (let moveAttempt = 0; moveAttempt < 3; moveAttempt += 1) {
      const current = readExactReelsSticker(preview, text);
      if (!current) throw new Error('Instagram lost the overlay before positioning.');
      if (inZone(preview, text, ratio)) break;
      const deltaY = targetY - current.centerY;
      const slopCompensation = Math.sign(deltaY) * Math.min(28, Math.round(Math.abs(deltaY) * 0.15));
      const clampedEndY = Math.max(Math.round(height * 0.12), Math.min(Math.round(height * 0.80), targetY + slopCompensation));
      await requireInstagram();
      await dragPoint(driver, current.centerX, current.centerY, current.centerX, clampedEndY);
      await driver.pause(500);
      preview = await read();
      if (inZone(preview, text, ratio)) break;
    }
    await wait('The overlay did not move to its intended position.', xml => onPreview(xml) && inZone(xml, text, ratio));
    context.log('info', `[Reels text] Verified ${ratio < 0.5 ? 'top' : 'bottom'} overlay: ${text}`);
  }
  const final = await read();
  if (!onPreview(final) || zones.some(({ text, ratio }) => !inZone(final, text, ratio))) {
    throw new Error('Both exact text overlays must remain visible in their intended positions.');
  }
  const screenshot = await driver.takeScreenshot();
  if (zones.some(({ text }) => !hasSolidWhiteReelsBadge(screenshot, readExactReelsSticker(final, text)!, { width, height }))) {
    throw new Error('Both white text backgrounds must remain visible in the Reel preview.');
  }
}
