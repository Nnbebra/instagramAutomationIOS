import { describe, expect, it } from 'vitest';
import { hasExactOwnProfileIdentity, readExactOwnProfileIdentity, readSelectedAccountFromDrawer } from './local-account-identity.js';

const own = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
  <XCUIElementTypeButton name="user-switch-title-button" label="Shared display name" visible="true" x="123" y="109" width="122" height="25"/>
  <XCUIElementTypeStaticText name="Wexblood" label="Wexblood" visible="true" x="123" y="109" width="122" height="25"/>
  <XCUIElementTypeStaticText name="target_3" label="target_3" visible="true" x="123" y="141" width="75" height="18"/>
  <XCUIElementTypeButton name="user-detail-header-media-button" visible="true" x="123" y="158" width="75" height="65"/>
  <XCUIElementTypeButton name="profile-action-bar-button" label="Edit profile" visible="true" x="16" y="395" width="170" height="33"/>
</XCUIElementTypeApplication>`;
describe('local own-profile identity', () => {
  it('accepts the exact username under the own-profile title even when the display name differs', () => {
    expect(readExactOwnProfileIdentity(own)).toBe('target_3');
    expect(hasExactOwnProfileIdentity(own, '@TARGET_3')).toBe(true);
    expect(hasExactOwnProfileIdentity(own, 'target')).toBe(false);
    expect(hasExactOwnProfileIdentity(own, 'target_30')).toBe(false);
  });
  it('requires both the title and own-grid attribution for an account without a second header line', () => {
    const titleOnly = own.replace('Shared display name', 'target_3').replaceAll('Wexblood', 'target_3')
      .split('\n').filter(line => !line.includes('y="141"')).join('\n');
    const withGrid = titleOnly.replace('</XCUIElementTypeApplication>',
      '<XCUIElementTypeButton name="media-thumbnail-cell" label="Video by target_3" visible="true" x="0" y="730" width="138" height="184"/></XCUIElementTypeApplication>');
    expect(readExactOwnProfileIdentity(titleOnly)).toBeNull();
    expect(readExactOwnProfileIdentity(withGrid)).toBe('target_3');
    expect(readExactOwnProfileIdentity(withGrid.replace('Video by target_3', 'Video by target_30'))).toBeNull();
    expect(readExactOwnProfileIdentity(withGrid.replace('media-thumbnail-cell', 'suggested-video'))).toBeNull();
  });
  it('detects own identity on iOS 15.8.5 when the nav-bar user-switch-title-button reports visible="false" with valid screen bounds', () => {
    const ios15Profile = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="736">
      <XCUIElementTypeButton name="user-switch-title-button" label="wexblood67" visible="false" enabled="true" x="129" y="20" width="156" height="50"/>
      <XCUIElementTypeStaticText name="wexblood67" label="wexblood67" value="wexblood67" visible="false" enabled="true" x="129" y="30" width="140" height="30"/>
      <XCUIElementTypeButton name="user-detail-header-media-button" visible="true" x="123" y="116" width="75" height="79"/>
      <XCUIElementTypeButton name="profile-action-bar-button" label="Edit profile" visible="true" x="16" y="313" width="170" height="33"/>
      <XCUIElementTypeButton name="media-thumbnail-cell" label="Video by wexblood67" visible="true" x="0" y="655" width="138" height="184"/>
    </XCUIElementTypeApplication>`;
    expect(readExactOwnProfileIdentity(ios15Profile)).toBe('wexblood67');
    expect(hasExactOwnProfileIdentity(ios15Profile, '@wexblood67')).toBe(true);
  });
  it('accepts a 0-post own profile on iOS 15.8.5 and iOS 27.2.1 when user-switch-title-button holds the handle and counter is 0 posts', () => {
    const zeroPostProfile = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="736">
      <XCUIElementTypeButton name="user-switch-title-button" label="wexblood4" visible="true" enabled="true" x="136" y="20" width="142" height="50"/>
      <XCUIElementTypeStaticText name="wexblood4" label="wexblood4" value="wexblood4" visible="true" enabled="true" x="136" y="30" width="126" height="30"/>
      <XCUIElementTypeButton value="0 posts" name="user-detail-header-media-button" label="Posts count" visible="true" x="123" y="116" width="75" height="78"/>
      <XCUIElementTypeButton name="profile-action-bar-button" label="Edit profile" visible="true" x="16" y="214" width="170" height="32"/>
    </XCUIElementTypeApplication>`;
    expect(readExactOwnProfileIdentity(zeroPostProfile)).toBe('wexblood4');
    expect(hasExactOwnProfileIdentity(zeroPostProfile, '@wexblood4')).toBe(true);
    // Reject if counter is not zero and there are no grid thumbnails proving ownership
    expect(readExactOwnProfileIdentity(zeroPostProfile.replace('value="0 posts"', 'value="3 posts"'))).toBeNull();
  });
  it('accepts own-grid attribution when Discover people pushes media-thumbnail-cell to the fold with visible="false"', () => {
    const discoverFoldProfile = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="736">
      <XCUIElementTypeButton name="user-switch-title-button" label="wexblood6" visible="true" enabled="true" x="136" y="20" width="142" height="50"/>
      <XCUIElementTypeStaticText name="wexblood6" label="wexblood6" value="wexblood6" visible="true" enabled="true" x="136" y="30" width="126" height="30"/>
      <XCUIElementTypeButton value="2 posts" name="user-detail-header-media-button" label="Posts count" visible="true" x="123" y="118" width="75" height="79"/>
      <XCUIElementTypeButton name="profile-action-bar-button" label="Edit profile" visible="true" x="16" y="333" width="170" height="33"/>
      <XCUIElementTypeButton name="media-thumbnail-cell" label="Video by wexblood6" enabled="true" visible="false" x="0" y="673" width="138" height="184"/>
    </XCUIElementTypeApplication>`;
    expect(readExactOwnProfileIdentity(discoverFoldProfile)).toBe('wexblood6');
    expect(hasExactOwnProfileIdentity(discoverFoldProfile, '@wexblood6')).toBe(true);
  });
  it('rejects a display-name match, another profile, or a lookalike suggestion', () => {
    expect(hasExactOwnProfileIdentity(own.replace('Shared display name', 'target_3').replaceAll('target_3', 'other'), 'target_3')).toBe(false);
    expect(hasExactOwnProfileIdentity(own.replace('Edit profile', 'Follow'), 'target_3')).toBe(false);
    expect(hasExactOwnProfileIdentity(own.replace('y="141"', 'y="550"'), 'target_3')).toBe(false);
    expect(hasExactOwnProfileIdentity(own.replace('x="123" y="141"', 'x="250" y="141"'), 'target_3')).toBe(false);
  });
  it('rejects hidden, duplicated or covered identity', () => {
    expect(hasExactOwnProfileIdentity(own.replace('label="target_3" visible="true"', 'label="target_3" visible="false"'), 'target_3')).toBe(false);
    expect(hasExactOwnProfileIdentity(own.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeStaticText name="target_3" visible="true" x="125" y="145" width="70" height="15"/></XCUIElementTypeApplication>'), 'target_3')).toBe(false);
    expect(hasExactOwnProfileIdentity(own.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeOther name="bottom_sheet_background" visible="true"/></XCUIElementTypeApplication>'), 'target_3')).toBe(false);
  });
});

describe('selected account drawer', () => {
  const backdrop = '<XCUIElementTypeButton name="bottom_sheet_background" visible="true" x="0" y="0" width="414" height="428"/>';
  const row = (name: string, value: string, visible = 'true') => `<XCUIElementTypeButton name="INSTAGRAM profile, ${name}" label="INSTAGRAM profile, ${name}, 2 notifications" value="${value}" visible="${visible}"/>`;
  it('reads only one explicitly selected exact account row', () => {
    expect(readSelectedAccountFromDrawer(backdrop + row('example3', '1') + row('example30', ''))).toBe('example3');
    expect(readSelectedAccountFromDrawer(backdrop + row('example3', '0'))).toBeNull();
    expect(readSelectedAccountFromDrawer(backdrop + row('example3', '1') + row('other', '1'))).toBeNull();
  });
  it('does not trust hidden rows or an account-like label outside the drawer', () => {
    expect(readSelectedAccountFromDrawer(backdrop + row('example3', '1', 'false'))).toBeNull();
    expect(readSelectedAccountFromDrawer(row('example3', '1'))).toBeNull();
    expect(readSelectedAccountFromDrawer(backdrop + '<XCUIElementTypeButton label="example3" value="1" visible="true"/>')).toBeNull();
  });
  it('accepts XCUIElementTypeCell account rows and PopoverDismissRegion/Other sheet backdrops', () => {
    const otherBackdrop = '<XCUIElementTypeOther name="bottom_sheet_background" visible="true" x="0" y="0" width="414" height="428"/>';
    const cellRow = '<XCUIElementTypeCell name="INSTAGRAM profile, wexbloodsoftware" label="INSTAGRAM profile, wexbloodsoftware" value="1" visible="true"/>';
    expect(readSelectedAccountFromDrawer(otherBackdrop + cellRow)).toBe('wexbloodsoftware');
  });
});
