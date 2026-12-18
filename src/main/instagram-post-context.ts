import { parseXmlNodes } from './dom/fast-xml-index.js';

function mediaBounds(nodes: ReturnType<typeof parseXmlNodes>, cell: { x: number; y: number; width: number; height: number }) {
  const inside = nodes.filter(node => node.type === 'XCUIElementTypeOther' && node.name === 'video-view'
    && node.width > 0 && node.height > 0 && node.x >= cell.x && node.y >= cell.y
    && node.x + node.width <= cell.x + cell.width && node.y + node.height <= cell.y + cell.height);
  const node = inside.length === 1 ? inside[0]! : cell;
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

/** Parse a post opened from a profile tile, including Instagram's contextual
 * feed viewer where the action row can sit below the media cell. */
export function readInstagramGridPost(xml: string) {
  const parsed = parseXmlNodes(xml);
  const nodes = parsed.filter(node => node.visible);
  // WDA can report the active app root as visible=false after an app switch,
  // while its foreground window and interaction controls remain visible.
  const apps = parsed.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  const cells = nodes.filter(node => node.type === 'XCUIElementTypeCell' && node.name === 'media-cell');
  if (apps.length !== 1 || cells.length !== 1 || nodes.some(node => node.type === 'XCUIElementTypeAlert')) return null;
  const viewport = apps[0]!;
  const cell = cells[0]!;
  const buttons = nodes.filter(node => node.type === 'XCUIElementTypeButton');
  const author = buttons.filter(node => node.name === 'feed-item-header-user-button'
    && node.y >= cell.y && node.y + node.height <= cell.y + Math.min(cell.height, 80)
    && node.x >= cell.x && node.x + node.width <= cell.x + cell.width);
  const send = buttons.filter(node => node.name === 'send-button' && node.y >= cell.y + cell.height - 64
    // On iPhone the action row can fall outside both accessibility bounds.
    // Keep it within 128 points of this post's lower edge and within its width.
    && node.y + node.height <= Math.min(viewport.y + viewport.height + 128, cell.y + cell.height + 128)
    && node.x >= cell.x && node.x + node.width <= cell.x + cell.width);
  if (author.length !== 1 || send.length !== 1) return null;
  const accountHandle = author[0]!.label.trim().replace(/^@/u, '').toLowerCase();
  if (!/^[a-z0-9_.]{1,30}$/u.test(accountHandle)) return null;
  return { accountHandle, viewport, contentRect: mediaBounds(parsed, cell) };
}

/** Parse the post identity exposed by Instagram's Reel viewer after an iOS app
 * switch turns its accessibility role into a contextual post view. */
export function readInstagramOpenedPostContext(xml: string) {
  const parsed = parseXmlNodes(xml);
  const nodes = parsed.filter(node => node.visible);
  const apps = parsed.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  const contextualCells = nodes.filter(node => node.type === 'XCUIElementTypeCell' && node.name === 'media-cell');
  const landscapeHeaders = nodes.flatMap(node => {
    if (node.type !== 'XCUIElementTypeStaticText') return [];
    const match = /^Публикации\.\s+([a-z0-9_.]{1,30})$/iu.exec(node.label.trim());
    return match ? [{ node, handle: match[1]!.toLowerCase() }] : [];
  });
  const contextualBack = nodes.filter(node => node.type === 'XCUIElementTypeButton' && ['back-button', 'Back', 'Назад'].includes(node.name));
  if (apps.length === 1 && contextualCells.length === 1 && landscapeHeaders.length === 1 && contextualBack.length === 1) {
    const handle = landscapeHeaders[0]!.handle;
    const cell = contextualCells[0]!;
    const author = nodes.filter(node => node.type === 'XCUIElementTypeButton'
      && node.name === 'feed-item-header-user-button'
      && node.label.trim().replace(/^@/u, '').toLowerCase() === handle
      && node.x >= cell.x && node.x + node.width <= cell.x + cell.width
      && node.y >= cell.y && node.y <= cell.y + Math.min(cell.height, 80));
    const options = nodes.filter(node => node.type === 'XCUIElementTypeButton'
      && node.name === 'more_options' && node.x >= cell.x && node.x + node.width <= cell.x + cell.width
      && node.y >= cell.y && node.y <= cell.y + Math.min(cell.height, 80));
    if (/^[a-z0-9_.]{1,30}$/u.test(handle) && author.length === 1 && options.length === 1
        && !nodes.some(node => node.type === 'XCUIElementTypeAlert')) {
      return { accountHandle: handle, viewport: apps[0]!, contentRect: mediaBounds(parsed, cell) };
    }
  }
  const candidates = nodes.flatMap(node => {
    const text = `${node.name} ${node.label} ${node.value}`.replace(/\s+/gu, ' ');
    const match = /\bPost by\s+([a-z0-9_.]{1,30})(?:\b|,)/iu.exec(text);
    return match ? [{ node, handle: match[1]!.toLowerCase() }] : [];
  });
  const uniqueHandles = new Set(candidates.map(({ handle }) => handle));
  const send = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'send-button');
  const back = nodes.filter(node => node.type === 'XCUIElementTypeButton' && ['back-button', 'Back', 'Назад'].includes(node.name));
  if (apps.length !== 1 || uniqueHandles.size !== 1 || send.length !== 1 || back.length !== 1) return null;
  const contentCells = nodes.filter(node => node.type === 'XCUIElementTypeCell' && node.name === 'media-cell'
    && node.width > 0 && node.height > 0);
  // Some iPhone contextual viewers omit media-cell after WDA returns, but
  // still expose the selected video-view. Use it only when there is exactly
  // one visible video surface inside the verified Instagram viewport.
  const standaloneVideo = contentCells.length === 0 ? nodes.filter(node => node.type === 'XCUIElementTypeOther'
    && node.name === 'video-view' && node.width > 0 && node.height > 0
    && node.x >= apps[0]!.x && node.y >= apps[0]!.y
    && node.x + node.width <= apps[0]!.x + apps[0]!.width
    && node.y + node.height <= apps[0]!.y + apps[0]!.height) : [];
  const contentRect = contentCells.length === 1 ? mediaBounds(parsed, contentCells[0]!)
    : standaloneVideo.length === 1 ? { x: standaloneVideo[0]!.x, y: standaloneVideo[0]!.y,
      width: standaloneVideo[0]!.width, height: standaloneVideo[0]!.height } : undefined;
  return { accountHandle: [...uniqueHandles][0]!, viewport: apps[0]!, ...(contentRect ? { contentRect } : {}) };
}
