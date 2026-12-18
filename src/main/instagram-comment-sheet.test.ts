import { describe, expect, it } from 'vitest';
import { findCommentSheetFromXml, findReelsSheetFromXml } from './instagram-comment-sheet.js';
import { classifyInstagramScreenFromXml } from './screen-classifier.js';

const commentSheet = `<XCUIElementTypeApplication>
  <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="false" x="0" y="0" width="414" height="813"/>
  <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="358" width="414" height="938"/>
  <XCUIElementTypeTextView label="Add a comment" visible="true" x="30" y="750" width="300" height="45"/>
</XCUIElementTypeApplication>`;

describe('comment sheet recognition', () => {
  it('recognizes the observed comment composer and does not classify the hidden player as active', () => {
    expect(findCommentSheetFromXml(commentSheet)?.name).toBe('ig-partial-modal-sheet-view-controller-content');
    expect(classifyInstagramScreenFromXml(commentSheet).screen).toBe('overlay-sheet');
  });
  it('rejects generic sheets, hidden sheets and comment controls outside the sheet', () => {
    expect(findCommentSheetFromXml(commentSheet.replace('Add a comment', 'Search'))).toBeNull();
    expect(findCommentSheetFromXml(commentSheet.replace('visible="true" x="0" y="358"', 'visible="false" x="0" y="358"'))).toBeNull();
    expect(findCommentSheetFromXml(commentSheet.replace('y="750"', 'y="100"'))).toBeNull();
  });
  it('does not classify a hidden legacy comment sheet over a visible Reels player', () => {
    const xml = `<XCUIElementTypeApplication>
      <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="813"/>
      <XCUIElementTypeSheet name="comment_sheet" visible="false" x="0" y="358" width="414" height="538"/>
    </XCUIElementTypeApplication>`;
    expect(findCommentSheetFromXml(xml)).toBeNull();
    expect(classifyInstagramScreenFromXml(xml).screen).toBe('reels-player');
  });
  it('distinguishes a visible share sheet from comments while allowing safe dismissal', () => {
    const share = commentSheet.replace('<XCUIElementTypeTextView label="Add a comment"', '<XCUIElementTypeCell name="supershare-v3-cell"');
    expect(findCommentSheetFromXml(share)).toBeNull();
    expect(findReelsSheetFromXml(share)?.name).toBe('ig-partial-modal-sheet-view-controller-content');
  });
  it('recognizes the observed saved-collection sheet only with its selected Saved row', () => {
    const saved = `<XCUIElementTypeApplication>
      <XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" visible="true" x="0" y="460" width="414" height="836"/>
      <XCUIElementTypeButton name="Saved" label="Saved" visible="true" x="84" y="504" width="278" height="17"/>
      <XCUIElementTypeButton name="ig_icon_circle_check_filled_24" label="Saved" visible="true" x="374" y="510" width="24" height="24"/>
    </XCUIElementTypeApplication>`;
    expect(findCommentSheetFromXml(saved)).toBeNull();
    expect(findReelsSheetFromXml(saved)).not.toBeNull();
    expect(findReelsSheetFromXml(saved.replace('ig_icon_circle_check_filled_24', 'other'))).toBeNull();
  });
  it('recognizes visible localized comment input and legacy comment sheet', () => {
    expect(findCommentSheetFromXml(commentSheet.replace('Add a comment', 'Добавить комментарий'))).not.toBeNull();
    expect(findCommentSheetFromXml('<XCUIElementTypeSheet name="comment_sheet" visible="true"/>')).not.toBeNull();
    expect(findCommentSheetFromXml('<XCUIElementTypeSheet name="comment_sheet" visible="false"/>')).toBeNull();
  });
});
