/**
 * Fast XML Indexer for iOS WDA pageSource.
 *
 * Provides sub-millisecond in-memory parsing of WDA XML dumps without heavy external DOM dependencies.
 * Extracts element coordinates, labels, visibility, and state for rapid single-RPC taps and verifications.
 */

export interface IndexedXmlNode {
  type: string;
  name: string;
  label: string;
  value: string;
  traits?: string;
  visible: boolean;
  enabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export function hasVisibleStoriesViewer(nodes: readonly IndexedXmlNode[]): boolean {
  return nodes.some(node => node.visible && (
    /^(?:story[-_]viewer|reel[-_]viewer|story_reel_viewer|reel-item-decoration)(?:$|[-_])/iu.test(node.name)
    || (node.type === 'XCUIElementTypeButton'
      && [node.name, node.label].some(label => /^(?:story-close-button|Close story|Закрыть историю)$/iu.test(label)))
  ));
}

export function hasSavedCollectionSheet(nodes: readonly IndexedXmlNode[]): boolean {
  return nodes.some(node => node.visible && [node.name, node.label].some(label =>
    /^(?:Add to collection|Organi[sz]e posts you save|Start a collection|Collect the posts you love|Добавить в подборку|Новая подборка)$/iu.test(label.trim())));
}

function decodeXmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Only reuse an identical hierarchy. Callers may sort or modify the returned nodes.
let lastFrame: { xml: string; nodes: IndexedXmlNode[] } | undefined;

const TAG_REGEX = /<(XCUIElementType[a-zA-Z0-9_]+)\s+([^>]*)\/?>/g;
const ATTR_REGEX = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;

/**
 * Fast regex-based parser that indexes all XCUIElement nodes in WDA XML pageSource.
 * Benchmarked at < 1.5ms for a 150KB WDA hierarchy.
 */
export function parseXmlNodes(xml: string): IndexedXmlNode[] {
  if (!xml || typeof xml !== 'string') {
    return [];
  }

  if (lastFrame?.xml === xml) return lastFrame.nodes.map(n => ({ ...n }));
  const nodes: IndexedXmlNode[] = [];
  TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TAG_REGEX.exec(xml)) !== null) {
    const tagName = match[1];
    const attrBlock = match[2];
    if (!tagName || !attrBlock) continue;

    let type: string = tagName;
    let name = '';
    let label = '';
    let value = '';
    let traits = '';
    let visible = true;
    let enabled = true;
    let x = 0;
    let y = 0;
    let width = 0;
    let height = 0;

    ATTR_REGEX.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = ATTR_REGEX.exec(attrBlock)) !== null) {
      const attrKey = attrMatch[1];
      const attrVal = attrMatch[2];
      if (!attrKey || attrVal === undefined) continue;

      switch (attrKey) {
        case 'type':
          type = attrVal || tagName || 'XCUIElementTypeOther';
          break;
        case 'name':
          name = decodeXmlEntities(attrVal);
          break;
        case 'label':
          label = decodeXmlEntities(attrVal);
          break;
        case 'value':
          value = decodeXmlEntities(attrVal);
          break;
        case 'traits':
          traits = decodeXmlEntities(attrVal);
          break;
        case 'visible':
          visible = attrVal === 'true' || attrVal === '1';
          break;
        case 'enabled':
          enabled = attrVal === 'true' || attrVal === '1';
          break;
        case 'x':
          x = parseInt(attrVal, 10) || 0;
          break;
        case 'y':
          y = parseInt(attrVal, 10) || 0;
          break;
        case 'width':
          width = parseInt(attrVal, 10) || 0;
          break;
        case 'height':
          height = parseInt(attrVal, 10) || 0;
          break;
      }
    }

    const centerX = Math.round(x + width / 2);
    const centerY = Math.round(y + height / 2);

    nodes.push({
      type,
      name,
      label,
      value,
      traits,
      visible,
      enabled,
      x,
      y,
      width,
      height,
      centerX,
      centerY,
    });
  }

  lastFrame = xml.length <= 2_000_000 ? { xml, nodes: nodes.map(n => ({ ...n })) } : undefined;
  return nodes;
}

/**
 * Returns the first visible and interactable node matching the predicate.
 */
export function findFirstVisibleNode(
  nodes: IndexedXmlNode[],
  matcher: (node: IndexedXmlNode) => boolean
): IndexedXmlNode | null {
  for (const node of nodes) {
    if (node.visible && node.enabled && node.width > 0 && node.height > 0) {
      if (matcher(node)) {
        return node;
      }
    }
  }
  return null;
}

/**
 * Case-insensitive search across visible nodes for any of the supplied substrings in name, label, or value.
 */
export function hasAnyVisibleText(
  nodes: IndexedXmlNode[],
  substrings: string[]
): IndexedXmlNode | null {
  if (!substrings.length) return null;
  const lowerSubstrings = substrings.map((s) => s.toLowerCase());

  for (const node of nodes) {
    if (!node.visible || (node.width <= 0 && node.height <= 0)) {
      continue;
    }
    const combined = `${node.name} ${node.label} ${node.value}`.toLowerCase();
    for (const sub of lowerSubstrings) {
      if (combined.includes(sub)) {
        return node;
      }
    }
  }

  return null;
}

const UNLIKE_PATTERNS = /(?:не нравится|отменить отметку|отметка «нравится» поставлена|unlike)/i;

/**
 * Rapid zero-RPC check if the current reel on screen is already liked.
 */
export function isReelLikedInXml(nodes: IndexedXmlNode[], rawXml?: string): boolean {
  if (rawXml) {
    if (
      /name="unlike-button"/iu.test(rawXml) ||
      /label="[^"]*(?:не нравится|отменить отметку|отметка «нравится» поставлена|unlike)[^"]*"/iu.test(rawXml) ||
      /name="like-button"[^>]*(?:value="1"|selected="true"|selected="1")/iu.test(rawXml)
    ) {
      return true;
    }
  }

  for (const node of nodes) {
    if (node.name === 'unlike-button' && node.visible) {
      return true;
    }
    if (node.name === 'like-button' && node.visible) {
      if (node.value === '1') return true;
      if (UNLIKE_PATTERNS.test(node.label)) return true;
    }
    if (node.type === 'XCUIElementTypeButton' && node.visible) {
      if (UNLIKE_PATTERNS.test(node.label) || UNLIKE_PATTERNS.test(node.name)) {
        return true;
      }
    }
  }

  return false;
}
