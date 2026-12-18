import { parseXmlNodes } from './dom/fast-xml-index.js';
import { readExactOwnProfileIdentity } from './local-account-identity.js';

/** Extract only an exact own-profile header, never counts from captions or suggestions. */
export function parseInstagramProfileHeader(xml: string): { handle: string; exactPostCount: number } | null {
  const nodes = parseXmlNodes(xml);
  const handles = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeButton'
    && node.name === 'user-switch-title-button');
  // Instagram keeps the exact post-count button in its accessibility tree while
  // a scrolled profile header is offscreen. The visible own-profile title still
  // anchors this value to the active profile; require exactly one count control.
  const counters = nodes.filter(node => node.type === 'XCUIElementTypeButton'
    && node.name === 'user-detail-header-media-button');
  if (handles.length > 1 || counters.length !== 1) return null;
  const countText = counters[0]!.value.trim();
  // Abbreviated counts such as 1.2K are not proof of an exact post count.
  const match = /^(\d{1,7})\s*(?:публикаци[\p{L}]*|posts?)$/iu.exec(countText)
    ?? (/^(?:Количество публикаций|Number of posts|Post count)$/iu.test(counters[0]!.label.trim())
      ? /^(\d{1,7})$/u.exec(countText) : null);
  if (!match) return null;
  const exactPostCount = Number(match[1]);
  if (!Number.isSafeInteger(exactPostCount)) return null;
  // On the local iPhone this title can be a display name. Require the exact
  // own-profile username instead of treating the title as an account handle.
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    const handle = readExactOwnProfileIdentity(xml);
    return handle ? { handle, exactPostCount } : null;
  }
  let handle = handles[0]?.label.replace(/^@+/u, '').trim().toLowerCase() ?? '';
  if (!handle) {
    // In landscape Instagram can remove the scrolled-off profile title from
    // the accessibility tree. Recover identity only from a one-post own
    // profile surface with one explicit video owner label and the exact count.
    if (exactPostCount !== 1) return null;
    if (nodes.some(node => node.visible && node.type === 'XCUIElementTypeAlert')
        || !nodes.some(node => node.visible && node.type === 'XCUIElementTypeButton' && node.name === 'profile-tab')) return null;
    const gridRoots = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeCollectionView'
      && ['profile', 'self_profile'].includes(node.name));
    const reelsRoots = nodes.filter(node => node.visible && node.type === 'XCUIElementTypeButton' && node.name === 'reels-grid-view');
    const selectedGrid = nodes.some(node => node.visible && node.type === 'XCUIElementTypeButton'
      && node.name === 'ig_icon_photo_grid_tall_filled_24');
    const selectedReels = nodes.some(node => node.visible && node.type === 'XCUIElementTypeButton'
      && node.name === 'ig_icon_reels_pano_prism_filled_24');
    const root = selectedGrid && gridRoots.length === 1 ? gridRoots[0]
      : selectedReels && reelsRoots.length === 1 ? reelsRoots[0] : null;
    if (!root) return null;
    const tiles = nodes.filter(node => node.visible && node.width > 0 && node.height > 0
      && (selectedGrid && node.type === 'XCUIElementTypeButton' && node.name === 'media-thumbnail-cell'
        || selectedReels && node.type === 'XCUIElementTypeCell' && node.name === 'reels-video-thumbnail')
      && node.x >= root.x && node.y >= root.y && node.x + node.width <= root.x + root.width
      && node.y + node.height <= root.y + root.height);
    if (tiles.length !== 1) return null;
    const label = tiles[0]!.label.trim();
    const owner = /^(?:Автор видео|Видео от|Video by|Reel by)\s*:\s*@?([a-z0-9_.]{1,30})[.,]?$/iu.exec(label)?.[1]
      ?? /^(?:Video by|Reel by)\s+@?([a-z0-9_.]{1,30})[.,]?$/iu.exec(label)?.[1];
    if (!owner) return null;
    handle = owner.replace(/[.,]$/u, '').toLowerCase();
  }
  return /^[a-z0-9_.]{1,30}$/u.test(handle) ? { handle, exactPostCount } : null;
}
