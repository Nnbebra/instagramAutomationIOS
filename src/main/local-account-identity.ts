import { parseXmlNodes } from './dom/fast-xml-index.js';

function isHeaderRectOnScreen(node: { visible: boolean; enabled: boolean; x: number; y: number; width: number; height: number }): boolean {
  return node.visible || (node.enabled && node.x >= 0 && node.y >= 0 && node.width > 0 && node.height > 0 && node.y < 140);
}

/** Read the username from the visible own-profile header, never from a display name or suggestion. */
export function readExactOwnProfileIdentity(xml: string): string | null {
  const allNodes = parseXmlNodes(xml);
  const nodes = allNodes.filter(node => node.visible);
  if (nodes.some(node => node.type === 'XCUIElementTypeAlert'
    || node.name === 'ig-partial-modal-sheet-view-controller-content'
    || node.name === 'bottom_sheet_background')) return null;
  const titles = allNodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'user-switch-title-button'
    && node.width > 0 && node.height > 0 && isHeaderRectOnScreen(node));
  const counters = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'user-detail-header-media-button'
    && node.width > 0 && node.height > 0);
  const editButtons = nodes.filter(node => node.type === 'XCUIElementTypeButton'
    && node.name === 'profile-action-bar-button'
    && /^(?:edit profile|редактировать профиль)$/iu.test(node.label.trim()));
  if (titles.length !== 1 || counters.length !== 1 || editButtons.length !== 1) return null;
  const title = titles[0]!, counter = counters[0]!, edit = editButtons[0]!;
  if (counter.y < title.y || edit.y <= counter.y || edit.width <= 0 || edit.height <= 0) return null;
  const usernames = nodes.filter(node => node.type === 'XCUIElementTypeStaticText' && node.width > 0 && node.height > 0
    && node.y >= title.y + title.height && node.y <= counter.y + 8 && Math.abs(node.x - title.x) <= 24)
    .map(node => ({ name: node.name.trim().replace(/^@+/u, '').toLowerCase(), label: node.label.trim().replace(/^@+/u, '').toLowerCase() }))
    .filter(node => /^[a-z0-9._]{1,30}$/u.test(node.name) && (!node.label || node.label === node.name));
  if (usernames.length === 1) return usernames[0]!.name;
  if (usernames.length > 1) return null;

  // On iOS Instagram, user-switch-title-button displays the exact handle when
  // no separate username StaticText appears under the header (e.g. modern profile layout).
  // Verify via own-grid attribution OR an explicit "0 posts" / "0 публикаций" counter on the own profile.
  const titleHandle = title.label.trim().replace(/^@/u, '').toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/u.test(titleHandle)) return null;
  const titleText = allNodes.filter(node => node.type === 'XCUIElementTypeStaticText' && isHeaderRectOnScreen(node)
    && node.centerX >= title.x && node.centerX < title.x + title.width
    && node.centerY >= title.y && node.centerY < title.y + title.height
    && node.name.trim().replace(/^@/u, '').toLowerCase() === titleHandle
    && (!node.label || node.label.trim().replace(/^@/u, '').toLowerCase() === titleHandle));
  if (titleText.length !== 1) return null;
  const extractOwners = (sourceNodes: typeof allNodes) => new Set(sourceNodes.filter(node => node.type === 'XCUIElementTypeButton'
    && (node.name === 'media-thumbnail-cell' || node.name === 'reels-video-thumbnail')
    && node.enabled && node.width > 0 && node.height > 0 && node.y >= edit.y + edit.height)
    .flatMap(node => {
      const match = /^(?:video by|photo by|reel by|видео от|видео reels от|фото от)\s+@?([a-z0-9._]{1,30})$/iu.exec(node.label.trim());
      return match ? [match[1]!.toLowerCase()] : [];
    }));
  const owners = extractOwners(nodes);
  if (owners.size === 1 && owners.has(titleHandle)) return titleHandle;
  // When "Discover people" pushes the profile grid to the bottom fold on 414x736,
  // WDA marks the peeking media-thumbnail-cell tiles visible="false".
  if (owners.size === 0) {
    const foldOwners = extractOwners(allNodes);
    if (foldOwners.size === 1 && foldOwners.has(titleHandle)) return titleHandle;
  }

  const countValue = counter.value.trim();
  const countLabel = counter.label.trim();
  const provesZeroPosts = /^0\s*(?:публикаци[\p{L}]*|posts?)$/iu.test(countValue)
    || (/^(?:количество публикаций|number of posts|post count|posts count)$/iu.test(countLabel) && countValue === '0');
  return provesZeroPosts && owners.size === 0 ? titleHandle : null;
}

export function hasExactOwnProfileIdentity(xml: string, target: string): boolean {
  const normalized = target.trim().replace(/^@+/u, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/u.test(normalized) && readExactOwnProfileIdentity(xml) === normalized;
}

/** Confirm exactly one selected account row in the observed iPhone account drawer. */
export function readSelectedAccountFromDrawer(xml: string): string | null {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const backdrop = nodes.filter(node =>
    (node.name === 'bottom_sheet_background' || node.name === 'PopoverDismissRegion' || node.name === 'ig-partial-modal-sheet-view-controller-content')
    && node.width > 0 && node.height > 0);
  if (backdrop.length === 0) return null;
  const selected = nodes.filter(node =>
    (node.type === 'XCUIElementTypeButton' || node.type === 'XCUIElementTypeCell')
    && ['1', 'true'].includes(node.value.toLowerCase()))
    .flatMap(node => {
      const text = (node.label || node.name).trim();
      const match = /^(?:instagram profile|profile \(instagram\)|профиль \(instagram\)|профиль instagram),\s*@?([a-z0-9._]{1,30})(?:\s*,|\s*$)/iu.exec(text);
      return match ? [match[1]!.toLowerCase()] : [];
    });
  const uniqueSelected = [...new Set(selected)];
  return uniqueSelected.length === 1 ? uniqueSelected[0]! : null;
}
