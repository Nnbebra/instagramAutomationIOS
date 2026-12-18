import { describe, expect, it, vi } from 'vitest';
import { parseInstagramProfileHeader } from './instagram-profile-header.js';

const xml = (handle: string, count: string) => `<XCUIElementTypeApplication>
  <XCUIElementTypeButton name="user-switch-title-button" label="${handle}" visible="true" />
  <XCUIElementTypeButton name="user-detail-header-media-button" label="Количество публикаций" value="${count}" visible="true" />
</XCUIElementTypeApplication>`;

describe('Instagram own-profile header', () => {
  it('reads the exact local username rather than the display name', () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const own = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
        <XCUIElementTypeButton name="user-switch-title-button" label="Wexblood" visible="true" x="123" y="109" width="122" height="25"/>
        <XCUIElementTypeStaticText name="target_3" label="target_3" visible="true" x="123" y="141" width="75" height="18"/>
        <XCUIElementTypeButton name="user-detail-header-media-button" label="Posts count" value="9 posts" visible="true" x="123" y="158" width="75" height="65"/>
        <XCUIElementTypeButton name="profile-action-bar-button" label="Edit profile" visible="true" x="16" y="395" width="170" height="33"/>
      </XCUIElementTypeApplication>`;
      expect(parseInstagramProfileHeader(own)).toEqual({ handle: 'target_3', exactPostCount: 9 });
      expect(parseInstagramProfileHeader(own.replace('Edit profile', 'Follow'))).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });
  it('reads the real iPad-style exact count and normalized account', () => {
    expect(parseInstagramProfileHeader(xml('GloomyCod13166', '0 публикации'))).toEqual({ handle: 'gloomycod13166', exactPostCount: 0 });
    expect(parseInstagramProfileHeader(xml('User.name', '127 posts'))).toEqual({ handle: 'user.name', exactPostCount: 127 });
    expect(parseInstagramProfileHeader(xml('target', '0  '))).toEqual({ handle: 'target', exactPostCount: 0 });
    expect(parseInstagramProfileHeader(xml('target', '0').replace('Количество публикаций', 'Подписчики'))).toBeNull();
  });
  it('rejects abbreviated counts, missing or ambiguous headers, and foreign text', () => {
    expect(parseInstagramProfileHeader(xml('target', '1.2K posts'))).toBeNull();
    expect(parseInstagramProfileHeader(xml('target', '0 followers'))).toBeNull();
    expect(parseInstagramProfileHeader(xml('invalid name', '0 posts'))).toBeNull();
    expect(parseInstagramProfileHeader(xml('target', '0 posts').replace('user-switch-title-button" label="target" visible="true"', 'user-switch-title-button" label="target" visible="false"'))).toBeNull();
    expect(parseInstagramProfileHeader(xml('target', '15 posts').replace('user-detail-header-media-button" label="Количество публикаций" value="15 posts" visible="true"', 'user-detail-header-media-button" label="Количество публикаций" value="15 posts" visible="false"')))
      .toEqual({ handle: 'target', exactPostCount: 15 });
    expect(parseInstagramProfileHeader(xml('target', '0 posts').replace('</XCUIElementTypeApplication>', '<XCUIElementTypeButton name="user-switch-title-button" label="other" visible="true" /></XCUIElementTypeApplication>'))).toBeNull();
  });
  it('recovers a scrolled one-post profile only from its exact visible video owner label', () => {
    const scrolled = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeButton name="profile-tab" label="Профиль" visible="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" label="Количество публикаций" value="1 публикация" visible="false" />
      <XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" visible="true" />
      <XCUIElementTypeCollectionView name="self_profile" x="174" y="0" width="676" height="768">
        <XCUIElementTypeButton name="media-thumbnail-cell" label="Автор видео: gloomycod13166." x="174" y="397" width="225" height="300" visible="true" />
      </XCUIElementTypeCollectionView>
    </XCUIElementTypeApplication>`;
    expect(parseInstagramProfileHeader(scrolled)).toEqual({ handle: 'gloomycod13166', exactPostCount: 1 });
    expect(parseInstagramProfileHeader(scrolled.replace('Автор видео: gloomycod13166.', 'Автор видео: another.user.')))
      .toEqual({ handle: 'another.user', exactPostCount: 1 });
    expect(parseInstagramProfileHeader(scrolled.replace('value="1 публикация"', 'value="2 публикации"'))).toBeNull();
    expect(parseInstagramProfileHeader(scrolled.replace('x="174" y="397" width="225"', 'x="900" y="397" width="225"'))).toBeNull();
    expect(parseInstagramProfileHeader(scrolled.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeAlert visible="true" /></XCUIElementTypeApplication>'))).toBeNull();
  });
  it('recovers a scrolled one-post Reels surface only from its single owned Reel tile', () => {
    const scrolledReels = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeButton name="profile-tab" label="Профиль" visible="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" label="Количество публикаций" value="1 публикация" visible="false" />
      <XCUIElementTypeButton name="ig_icon_reels_pano_prism_filled_24" visible="true" />
      <XCUIElementTypeButton name="reels-grid-view" x="174" y="350" width="676" height="400" visible="true">
        <XCUIElementTypeCell name="reels-video-thumbnail" label="Reel by gloomycod13166" x="174" y="350" width="225" height="300" visible="true" />
      </XCUIElementTypeButton>
    </XCUIElementTypeApplication>`;
    expect(parseInstagramProfileHeader(scrolledReels)).toEqual({ handle: 'gloomycod13166', exactPostCount: 1 });
    expect(parseInstagramProfileHeader(scrolledReels.replace('Reel by gloomycod13166', 'Reel by another.user')))
      .toEqual({ handle: 'another.user', exactPostCount: 1 });
  });
});
