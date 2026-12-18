import { describe, expect, it } from 'vitest';
import { readInstagramOpenedPostContext } from './instagram-post-context.js';

const contextual = (videos: string) => `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736" visible="true">
  <XCUIElementTypeOther name="Post by example" label="Post by example" value="Post by example" x="16" y="650" width="190" height="30" visible="true"/>
  <XCUIElementTypeButton name="send-button" x="361" y="591" width="40" height="48" visible="true"/>
  <XCUIElementTypeButton name="back-button" label="Back" x="18" y="36" width="40" height="40" visible="true"/>
  ${videos}
</XCUIElementTypeApplication>`;

describe('contextual Instagram post media bounds', () => {
  it('uses one visible video-view when the contextual viewer omits media-cell', () => {
    const post = readInstagramOpenedPostContext(contextual(
      '<XCUIElementTypeOther name="video-view" x="30" y="100" width="354" height="480" visible="true"/>',
    ));
    expect(post?.accountHandle).toBe('example');
    expect(post?.contentRect).toEqual({ x: 30, y: 100, width: 354, height: 480 });
  });

  it('does not invent media bounds when video views are missing or ambiguous', () => {
    expect(readInstagramOpenedPostContext(contextual(''))?.contentRect).toBeUndefined();
    const twoVideos = '<XCUIElementTypeOther name="video-view" x="30" y="100" width="354" height="480" visible="true"/>'
      + '<XCUIElementTypeOther name="video-view" x="30" y="100" width="354" height="480" visible="true"/>';
    expect(readInstagramOpenedPostContext(contextual(twoVideos))?.contentRect).toBeUndefined();
  });
});
