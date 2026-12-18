import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';

/** Locate only a visible, identifiable comment sheet; generic Instagram sheets are not enough. */
export function findCommentSheetFromXml(xml: string): IndexedXmlNode | null {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const legacy = nodes.find(node => /^(?:comment_sheet|comments_sheet|reels_comment|sundial_comment_sheet)(?:[_.-].*)?$/iu.test(node.name));
  if (legacy) return legacy;
  const modal = nodes.find(node => node.name === 'ig-partial-modal-sheet-view-controller-content' && node.width > 0 && node.height > 0);
  if (!modal) return null;
  const within = (node: IndexedXmlNode) => node.width > 0 && node.height > 0
    && node.centerX >= modal.x && node.centerX <= modal.x + modal.width
    && node.centerY >= modal.y && node.centerY <= modal.y + modal.height;
  const hasCommentEvidence = nodes.some(node => within(node) && (
    node.name === 'comment-like-button' || node.name === 'Reply to This Comment'
    || (/TextField|TextView/u.test(node.type) && /(?:add (?:a )?comment|добав(?:ить|ьте) комментар)/iu.test(`${node.name} ${node.label}`))
  ));
  return hasCommentEvidence ? modal : null;
}

/** Recognize the observed comment or share sheet before using its backdrop. */
export function findReelsSheetFromXml(xml: string): IndexedXmlNode | null {
  const comment = findCommentSheetFromXml(xml);
  if (comment) return comment;
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const modal = nodes.find(node => node.name === 'ig-partial-modal-sheet-view-controller-content' && node.width > 0 && node.height > 0);
  if (!modal) return null;
  const within = (node: IndexedXmlNode) => node.width > 0 && node.height > 0
    && node.centerX >= modal.x && node.centerX <= modal.x + modal.width
    && node.centerY >= modal.y && node.centerY <= modal.y + modal.height;
  const shareCell = nodes.some(node => node.name === 'supershare-v3-cell' && within(node));
  const savedLabel = (node: IndexedXmlNode) => /^(?:saved|сохранено)$/iu.test(node.label.trim());
  const savedRow = nodes.some(node => node.type === 'XCUIElementTypeButton' && savedLabel(node)
    && /^(?:saved|сохранено)$/iu.test(node.name.trim()) && within(node));
  const selectedSaved = nodes.some(node => node.type === 'XCUIElementTypeButton' && savedLabel(node)
    && node.name === 'ig_icon_circle_check_filled_24' && within(node));
  return shareCell || (savedRow && selectedSaved) ? modal : null;
}
