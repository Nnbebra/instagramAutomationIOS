import { describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import { instagramProfileTileViewport, isScrolledOwnProfileSurface, matchProfileTileByPixels, profileAnchorSearchGesture, profilePaginationGesture, swipeProfileContentDown, tapInstagramPostBack } from './instagram-wda-inventory.js';
import { compatibleInstagramReelHandoffGeometry, prepareInstagramClipboardMarker, sameLocalInstagramMediaGeometry } from './instagram-wda-reel-link.js';

describe('local profile tile re-anchoring', () => {
  it('lets an in-flight recovery swipe settle and releases the pointer before reporting cancellation', async () => {
    const controller = new AbortController();
    let finishSwipe!: () => void;
    const performActions = vi.fn(() => new Promise<void>(resolve => { finishSwipe = resolve; }));
    const releaseActions = vi.fn(async () => {});
    const result = swipeProfileContentDown({ performActions, releaseActions } as never,
      { x: 0, y: 0, width: 414, height: 896 }, controller.signal);
    controller.abort(new Error('Deadline elapsed'));
    expect(releaseActions).not.toHaveBeenCalled();
    finishSwipe();
    await expect(result).rejects.toThrow('Deadline elapsed');
    expect(performActions).toHaveBeenCalledTimes(1);
    expect(releaseActions).toHaveBeenCalledTimes(1);
  });
  it('includes the rightmost iPhone tile when WDA rounds its edge one point outward', () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const xml = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
        <XCUIElementTypeButton name="ig_icon_reels_tall_ufi_filled_24" visible="true" x="0" y="100" width="100" height="40"/>
        <XCUIElementTypeButton name="reels-grid-view" visible="true" x="0" y="140" width="414" height="756">
          <XCUIElementTypeCell name="reels-video-thumbnail" label="Reel from target – 1 plays" visible="true" x="276" y="200" width="139" height="244"/>
          <XCUIElementTypeCell name="reels-video-thumbnail" label="Out of screen" visible="true" x="276" y="444" width="141" height="244"/>
        </XCUIElementTypeButton>
      </XCUIElementTypeApplication>`;
      expect(instagramProfileTileViewport(xml, 'profile-reels-tab').tiles.map(tile => tile.label)).toEqual(['Reel from target – 1 plays']);
    } finally { vi.unstubAllEnvs(); }
  });
  it('allows a one-point media rounding shift while keeping the viewport exact', () => {
    const before = { viewport: { x: 0, y: 0, width: 414, height: 896 }, rect: { x: 0, y: 1, width: 414, height: 813 } };
    expect(sameLocalInstagramMediaGeometry(before, { ...before, rect: { ...before.rect, y: 0 } })).toBe(true);
    expect(sameLocalInstagramMediaGeometry(before, { ...before, rect: { ...before.rect, y: 3 } })).toBe(false);
    expect(sameLocalInstagramMediaGeometry(before, { ...before, viewport: { ...before.viewport, height: 895 } })).toBe(false);
  });
  it('moves a tall header before searching for a previously verified tile', () => {
    const screen = { y: 0, height: 896 };
    const tallHeader = profileAnchorSearchGesture(screen, 800, 245);
    expect(tallHeader).toEqual({ startY: 537, endY: 358 });
    expect(tallHeader.startY).toBeLessThan(screen.height - 81);
    expect(profileAnchorSearchGesture(screen, 300, 245)).toEqual(profilePaginationGesture(screen, 300, 245));
  });
  it('accepts only one pixel-identical thumbnail in each view', () => {
    const make = (blocks: Array<{ x: number; value: number }>) => {
      const image = new PNG({ width: 200, height: 100 });
      for (const block of blocks) for (let y = 0; y < 60; y++) for (let x = block.x; x < block.x + 60; x++) {
        const i = (y * image.width + x) * 4;
        image.data[i] = block.value; image.data[i + 3] = 255;
      }
      return PNG.sync.write(image);
    };
    const tile = (x: number) => ({ x, y: 0, width: 60, height: 60, type: 'XCUIElementTypeCell', name: 'reels-video-thumbnail', label: 'Reel from target' });
    const first = tile(0), other = tile(80), moved = tile(80), duplicate = tile(0);
    const screen = { x: 0, y: 0, width: 200, height: 100 };
    const before = { screen, top: 0, tiles: [first, other] } as never;
    const after = { screen, top: 0, tiles: [moved] } as never;
    const original = make([{ x: 0, value: 100 }, { x: 80, value: 200 }]);
    expect(matchProfileTileByPixels(original, make([{ x: 80, value: 100 }]), before, after, first as never)).toEqual(moved);
    const almostIdentical = PNG.sync.read(make([{ x: 80, value: 100 }]));
    const changedPixel = (10 * almostIdentical.width + 110) * 4;
    almostIdentical.data[changedPixel] = almostIdentical.data[changedPixel]! + 3;
    expect(matchProfileTileByPixels(original, PNG.sync.write(almostIdentical), before, after, first as never)).toEqual(moved);
    expect(matchProfileTileByPixels(original, make([{ x: 80, value: 101 }]), before, after, first as never)).toBeNull();
    expect(matchProfileTileByPixels(original, make([{ x: 0, value: 100 }, { x: 80, value: 100 }]), before,
      { screen, top: 0, tiles: [duplicate, moved] } as never, first as never)).toBeNull();
    expect(matchProfileTileByPixels(make([{ x: 0, value: 100 }, { x: 80, value: 100 }]),
      make([{ x: 80, value: 100 }]), before, after, first as never)).toBeNull();
    expect(matchProfileTileByPixels(original, make([{ x: 80, value: 100 }]), before,
      { screen, top: 0, tiles: [{ ...moved, label: 'Reel from another' }] } as never, first as never)).toBeNull();
  });
  it('accepts iPhone contextual-feed to full-screen Reel handoff geometry and BackButton', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      expect(compatibleInstagramReelHandoffGeometry(
        { x: 0, y: 98, width: 414, height: 716 },
        { x: 0, y: 0, width: 414, height: 896 },
      )).toBe(true);
      expect(compatibleInstagramReelHandoffGeometry(
        { x: 5.625, y: 98, width: 402.75, height: 716 },
        { x: 0, y: 0, width: 414, height: 813 },
      )).toBe(true);
      expect(compatibleInstagramReelHandoffGeometry(
        { x: 0, y: 98, width: 414, height: 716 },
        { x: 0, y: 0, width: 390, height: 844 },
      )).toBe(false);
    } finally { vi.unstubAllEnvs(); }
    const execute = vi.fn().mockResolvedValue(undefined);
    const xml = '<XCUIElementTypeButton type="XCUIElementTypeButton" name="BackButton" label="Back" enabled="true" visible="true" x="20" y="44" width="44" height="44"/>';
    await tapInstagramPostBack({ execute } as never, xml, 'profile-video-grid');
    expect(execute).toHaveBeenCalledWith('mobile: tap', { x: 42, y: 66, duration: 0.15 });
  });
  it('unlocks a locked iPhone before activating the WDA runner for clipboard preparation', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      let locked = false;
      let active = 'com.burbn.instagram';
      let clipboard = Buffer.from('prior').toString('base64');
      const runner = 'com.iphone11local.wda.xctrunner';
      let activeCalls = 0;
      const driver = {
        executeScript: vi.fn(async (cmd: string, args: unknown[]) => {
          if (cmd === 'mobile: activeAppInfo') {
            activeCalls += 1;
            if (activeCalls === 2) locked = true;
            return { bundleId: locked ? 'com.apple.springboard' : active };
          }
          if (cmd === 'mobile: isLocked') return locked;
          if (cmd === 'mobile: unlock') { locked = false; return undefined; }
          if (cmd === 'mobile: activateApp') {
            if (!locked) active = (args[0] as { bundleId: string }).bundleId;
            return undefined;
          }
          if (cmd === 'mobile: getClipboard') return clipboard;
          if (cmd === 'mobile: setClipboard') { clipboard = (args[0] as { content: string }).content; return undefined; }
          return undefined;
        }),
        waitUntil: vi.fn(async (cond: () => Promise<boolean>) => {
          if (!(await cond())) throw new Error('waitUntil timed out');
          return true;
        }),
      };
      const prepared = await prepareInstagramClipboardMarker(driver as never, runner);
      expect(prepared.previous).toBe(Buffer.from('prior').toString('base64'));
      expect(active).toBe('com.burbn.instagram');
      expect(driver.executeScript).toHaveBeenCalledWith('mobile: unlock', []);
    } finally { vi.unstubAllEnvs(); }
  });
  it('excludes iPhone Grid tiles that extend behind the bottom profile tab bar', () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const xml = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
        <XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" visible="true" x="39" y="702" width="25" height="25"/>
        <XCUIElementTypeCollectionView name="profile" visible="true" x="0" y="0" width="414" height="896">
          <XCUIElementTypeButton name="media-thumbnail-cell" label="Video by wexblood3" visible="true" x="0" y="737" width="138" height="184"/>
        </XCUIElementTypeCollectionView>
        <XCUIElementTypeButton name="profile-tab" visible="true" x="330" y="813" width="82" height="49"/>
      </XCUIElementTypeApplication>`;
      expect(instagramProfileTileViewport(xml, 'profile-video-grid').tiles).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });
  it('accepts scrolled own-profile grid return only when own-profile chrome and selected tab are visible', () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const scrolledOwnXml = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
        <XCUIElementTypeButton name="profile-add-button" visible="true" x="16" y="47" width="24" height="44"/>
        <XCUIElementTypeButton name="profile-more-button" visible="true" x="374" y="47" width="24" height="44"/>
        <XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" visible="true" x="39" y="294" width="25" height="25"/>
        <XCUIElementTypeCollectionView name="profile" visible="true" x="0" y="0" width="414" height="896">
          <XCUIElementTypeButton name="media-thumbnail-cell" label="Reel by wexblood3" visible="true" x="0" y="513" width="138" height="184"/>
        </XCUIElementTypeCollectionView>
        <XCUIElementTypeButton name="profile-tab" visible="true" x="330" y="813" width="82" height="49"/>
      </XCUIElementTypeApplication>`;
      expect(isScrolledOwnProfileSurface(scrolledOwnXml, 'profile-video-grid')).toBe(true);
      expect(isScrolledOwnProfileSurface(scrolledOwnXml, 'profile-reels-tab')).toBe(false);
      expect(isScrolledOwnProfileSurface(scrolledOwnXml.replace('profile-add-button', 'back-button'), 'profile-video-grid')).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });
});
