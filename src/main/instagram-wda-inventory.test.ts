import { describe, expect, it, vi } from 'vitest';
import { bindInstagramGridVideoEvidence, classifyInstagramGridTileLabel, clickInstagramProfileSurfaceTab, clickInstagramProfileTile, createInstagramWdaInventoryAdapter, hasVisibleInstagramDraftEntry, InstagramGridVideoAnchorUnboundError, InstagramGridVideoLinkUnavailableError, instagramProfileScrollAtEnd, instagramProfileTileViewport, isVerifiedInstagramProfileSurface, readInstagramGridPost, readInstagramProfileGridTile, resolveUniqueGridReelAssociation, resolveUniqueGridReelAssociationAfterFailure, resolveUniqueProfileTileAfterAppSwitch, singleProfileTileRevealDistance, tapInstagramOwnProfileTab, tapInstagramPostBack, visibleInstagramProfileTiles } from './instagram-wda-inventory.js';
import { readInstagramOpenedPostContext } from './instagram-post-context.js';
import { collectInstagramProfileInventory } from './instagram-profile-inventory.js';
import { matchCapturedInstagramCycle, profilePaginationGesture } from './instagram-wda-inventory.js';

it('binds a playback cycle only to one matching post from the exact account', () => {
  const anchor = { pHash: '0000000000000000', squarePHash: '0000000000000000' };
  const frame = { ...anchor, informative: true, atSeconds: 0, hash: 'sample' };
  const correct = { postId: 'target', accountHandle: 'exact', frames: [frame] };
  const otherVideo = { ...correct, postId: 'another', frames: [{ ...frame, squarePHash: 'ffffffffffffffff' }] };
  const otherAccount = { ...correct, postId: 'foreign', accountHandle: 'somebody-else' };
  expect(matchCapturedInstagramCycle(anchor, 'exact', [otherVideo, otherAccount, correct])).toBe(correct);
  expect(matchCapturedInstagramCycle(anchor, 'exact', [otherVideo, otherAccount])).toBeUndefined();
  expect(matchCapturedInstagramCycle(anchor, 'exact', [correct, { ...correct, postId: 'ambiguous' }])).toBeUndefined();
});

it('starts the profile scroll above the bottom navigation on the observed iPhone viewport', () => {
  const gesture = profilePaginationGesture({ y: 0, height: 896 }, 565, 245);
  expect(gesture.startY).toBeLessThan(816);
  expect(gesture.startY).toBeGreaterThan(gesture.endY);
  expect(gesture.endY).toBeGreaterThan(565);
});

it('recognizes the selected Reels icon observed on the local iPhone', () => {
  vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
  try {
    const xml = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
      <XCUIElementTypeButton name="ig_icon_reels_tall_ufi_filled_24" visible="true" x="142" y="702" width="25" height="25"/>
      <XCUIElementTypeButton name="reels-grid-view" visible="true" x="0" y="0" width="414" height="896"/>
    </XCUIElementTypeApplication>`;
    expect(() => instagramProfileTileViewport(xml, 'profile-reels-tab')).not.toThrow();
    expect(() => instagramProfileTileViewport(xml.replace('tall_ufi_filled', 'tall_ufi_outline'), 'profile-reels-tab')).toThrow();
  } finally { vi.unstubAllEnvs(); }
});
import type { Driver } from './scenarios/context.js';

function fakeDriver(
  count = 0,
  reelsEmpty = true,
  switchOnTab = false,
  foregroundBundleId = 'com.burbn.instagram',
  sideEffects = { taps: 0, scrolls: 0, touches: 0 },
  headerAfterScroll = false,
  blankReelsContainer = false,
  draftEntryVisible = false,
  initialSurface: 'Grid' | 'Reels' = 'Grid',
  counterYOverride?: number,
): Driver {
  let surface: string = initialSurface;
  let showHeader = true;
  let counterOnScreen = !headerAfterScroll;
  let requestedTab = 'Grid';
  return {
    $: async (selector: string) => ({ isDisplayed: async () => true, click: async () => { sideEffects.taps += 1; surface = selector.slice(1); } }),
    $$: async (selector: string) => {
      requestedTab = selector.includes('name == "Reels"') ? 'Reels' : 'Grid';
      return [{ isDisplayed: async () => true, isEnabled: async () => true,
        getLocation: async () => ({ x: 100, y: 500 }), getSize: async () => ({ width: 60, height: 40 }) }];
    },
    waitUntil: async (condition: () => Promise<boolean>) => { if (!await condition()) throw new Error('condition missing'); },
    performActions: async () => { sideEffects.touches += 1; if (headerAfterScroll) counterOnScreen = true; }, releaseActions: async () => {},
    executeScript: async () => ({ bundleId: foregroundBundleId }),
    execute: async (script: string, options?: { direction?: string }) => {
      if (script === 'mobile: tap') {
        sideEffects.taps += 1;
        const point = options as { x?: number } | undefined;
        if (point?.x === 130) surface = 'Grid';
        else if (point?.x === 230) surface = 'Reels';
        else if (requestedTab) surface = requestedTab;
        return;
      }
      sideEffects.scrolls += 1;
      if (options?.direction === 'down') throw new Error('Profile inventory must scroll upward to expose its header.');
      if (options?.direction === 'up') showHeader = true;
    },
    getPageSource: async () => `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
      ${showHeader ? `<XCUIElementTypeButton name="user-switch-title-button" label="${switchOnTab && surface === 'Reels' ? 'other' : 'target'}" visible="true" />` : ''}
      <XCUIElementTypeButton name="user-detail-header-media-button" value="${count} posts" x="381" y="${counterOnScreen ? counterYOverride ?? 120 : -443}" width="106" height="80" visible="${counterOnScreen}" />
      <XCUIElementTypeCell name="Grid" x="100" y="900" width="60" height="40" visible="true" enabled="true" />
      <XCUIElementTypeCell name="Reels" x="200" y="900" width="60" height="40" visible="true" enabled="true" />
      <XCUIElementTypeButton name="${surface === 'Reels' ? 'ig_icon_reels_pano_prism_filled_24' : 'ig_icon_photo_grid_tall_filled_24'}" visible="true" />
      ${surface === 'Reels' && draftEntryVisible ? '<XCUIElementTypeCell name="open-drafts" label="Черновики" visible="true" />' : ''}
      ${surface === 'Reels' && blankReelsContainer ? '<XCUIElementTypeButton name="reels-grid-view" visible="true" />' : ''}
      ${surface === 'Reels' && reelsEmpty ? '<XCUIElementTypeStaticText name="Создайте свое первое видео Reels" visible="true" />' : ''}
    </XCUIElementTypeApplication>`,
  } as unknown as Driver;
}

describe('WDA Instagram empty profile adapter', () => {
  it('keeps the exact selected profile when the visible counter is clipped by two pixels', async () => {
    const sideEffects = { taps: 0, scrolls: 0, touches: 0 };
    const adapter = createInstagramWdaInventoryAdapter(fakeDriver(0, true, false,
      'com.burbn.instagram', sideEffects, false, false, false, 'Reels', -2));
    const signal = new AbortController().signal;
    expect((await adapter.readProfile(signal)).exactPostCount).toBe(0);
    expect(await adapter.readPage('profile-reels-tab', null, signal)).toEqual({
      items: [], terminalObserved: true, nextCursor: null,
    });
    expect(sideEffects.touches).toBe(0);
  });
  it('recognizes a visible drafts entry without classifying it as a published post', () => {
    expect(hasVisibleInstagramDraftEntry('<XCUIElementTypeCell name="open-drafts" label="Черновики" visible="true"/>')).toBe(true);
    expect(hasVisibleInstagramDraftEntry('<XCUIElementTypeCell name="open-drafts" label="Черновики" visible="false"/>')).toBe(false);
  });
  it('classifies only explicit media labels for the exact profile owner', () => {
    expect(classifyInstagramGridTileLabel('Video by @target.profile', 'target.profile')).toBe('video');
    expect(classifyInstagramGridTileLabel('Reel by target.profile.', 'target.profile')).toBe('video');
    expect(classifyInstagramGridTileLabel('Автор видео: gloomycod13166.', 'gloomycod13166')).toBe('video');
    expect(classifyInstagramGridTileLabel('Видео Reels от gloomycod13166 — 35 воспроизведений', 'gloomycod13166')).toBe('video');
    expect(classifyInstagramGridTileLabel('Видео Reels от other.user — 35 воспроизведений', 'gloomycod13166')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Photo by target.profile', 'target.profile')).toBe('non-video');
    expect(classifyInstagramGridTileLabel('Carousel by @target.profile', 'target.profile')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Карусель от target.profile', 'target.profile')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Photo carousel by target.profile', 'target.profile')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Multiple photos by target.profile', 'target.profile')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Фото от target.profile', 'target.profile')).toBe('non-video');
    expect(classifyInstagramGridTileLabel('Photo by other.profile', 'target.profile')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Post by target.profile', 'target.profile')).toBe('unknown');
    expect(classifyInstagramGridTileLabel('Photo by target.profile', 'invalid handle')).toBe('unknown');
  });
  it('binds a landscape grid video to the sole Reel only when the exact profile has one post', () => {
    const reels = [{ postId: 'DfjN_6Yoq26', accountHandle: 'gloomycod13166' }];
    const input = { exactProfilePostCount: 1, gridTileKind: 'video' as const,
      gridAccountHandle: 'gloomycod13166', targetHandle: 'gloomycod13166', reels };
    expect(resolveUniqueGridReelAssociation(input)).toBe('DfjN_6Yoq26');
    expect(resolveUniqueGridReelAssociation({ ...input, exactProfilePostCount: 2 })).toBeNull();
    expect(resolveUniqueGridReelAssociation({ ...input, gridTileKind: 'unknown' })).toBeNull();
    expect(resolveUniqueGridReelAssociation({ ...input, gridAccountHandle: 'other.user' })).toBeNull();
    expect(resolveUniqueGridReelAssociation({ ...input, reels: [...reels, { postId: 'second', accountHandle: 'gloomycod13166' }] })).toBeNull();
    expect(resolveUniqueGridReelAssociation({ ...input, reels: [{ postId: 'bad/id', accountHandle: 'gloomycod13166' }] })).toBeNull();
    const unbound = new InstagramGridVideoAnchorUnboundError(new Error('paused frame differs'));
    expect(resolveUniqueGridReelAssociationAfterFailure(unbound, input)).toBe('DfjN_6Yoq26');
    expect(resolveUniqueGridReelAssociationAfterFailure(new InstagramGridVideoLinkUnavailableError(new Error('no link')), input))
      .toBe('DfjN_6Yoq26');
    expect(resolveUniqueGridReelAssociationAfterFailure(new Error('player changed'), input)).toBeNull();
    expect(resolveUniqueGridReelAssociationAfterFailure(unbound, { ...input, exactProfilePostCount: 2 })).toBeNull();
    expect(resolveUniqueGridReelAssociationAfterFailure(unbound, { ...input, gridTileKind: 'unknown' })).toBeNull();
    expect(resolveUniqueGridReelAssociationAfterFailure(unbound, { ...input, gridAccountHandle: 'other.user' })).toBeNull();
    expect(resolveUniqueGridReelAssociationAfterFailure(unbound, { ...input, reels: [...reels, ...reels] })).toBeNull();
  });
  it('retains temporal grid-video evidence for the adapter re-verification pass', () => {
    const evidence = { postId: 'DfjN_6Yoq26', accountHandle: 'gloomycod13166', frames: [
      { atSeconds: 0, hash: '0123456789abcdef', pHash: '0123456789abcdef', squarePHash: '123456789abcdef0', informative: true },
      { atSeconds: 1, hash: '1123456789abcdef', pHash: '1123456789abcdef', squarePHash: '223456789abcdef0', informative: true },
      { atSeconds: 2, hash: '2123456789abcdef', pHash: '2123456789abcdef', squarePHash: '323456789abcdef0', informative: true },
    ] };
    const result = bindInstagramGridVideoEvidence(evidence);
    expect(result).toMatchObject({ postId: evidence.postId, accountHandle: evidence.accountHandle, kind: 'video' });
    expect(result.reelEvidence).toBe(evidence);
  });

  it('recognizes a profile tile opened in the contextual feed viewer', () => {
    const post = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736" visible="true"/>
      <XCUIElementTypeButton name="back-button" label="Back" visible="true"/>
      <XCUIElementTypeButton name="send-button" label="Send" visible="true"/>
      <XCUIElementTypeButton name="post-author" label="Post by rosyfairy8" visible="true"/>`;
    expect(readInstagramOpenedPostContext(post)?.accountHandle).toBe('rosyfairy8');
    expect(readInstagramOpenedPostContext(post.replace('Post by rosyfairy8', 'Post by another.user'))?.accountHandle).toBe('another.user');
    expect(readInstagramOpenedPostContext(post.replace('name="back-button"', 'name="missing-back"'))).toBeNull();
  });
  it('provides media bounds for an exact portrait contextual-post anchor', () => {
    const post = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736" visible="true">
      <XCUIElementTypeCell name="media-cell" x="16" y="70" width="382" height="520" visible="true">
        <XCUIElementTypeOther name="video-view" x="16" y="70" width="382" height="520" visible="true"/>
      </XCUIElementTypeCell>
      <XCUIElementTypeButton name="back-button" label="Back" visible="true"/>
      <XCUIElementTypeButton name="send-button" label="Send" visible="true"/>
      <XCUIElementTypeButton name="post-author" label="Post by rosyfairy8" visible="true"/>
    </XCUIElementTypeApplication>`;
    expect(readInstagramOpenedPostContext(post)?.contentRect).toEqual({ x: 16, y: 70, width: 382, height: 520 });
    const ambiguous = post.replace('</XCUIElementTypeCell>', '</XCUIElementTypeCell><XCUIElementTypeCell name="media-cell" x="16" y="70" width="382" height="520" visible="true"/>');
    expect(readInstagramOpenedPostContext(ambiguous)?.contentRect).toBeUndefined();
  });
  it('recognizes the iPad landscape contextual viewer only with exact owner, media cell, back and post options', () => {
    const post = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768" visible="true">
      <XCUIElementTypeButton name="Назад" label="Назад" x="74" y="23" width="44" height="44" visible="true" enabled="true"/>
      <XCUIElementTypeStaticText name="Публикации. gloomycod13166" label="Публикации. gloomycod13166" x="459" y="26" width="106" height="38" visible="true"/>
      <XCUIElementTypeCollectionView name="contextual-feed" x="74" y="0" width="950" height="768" visible="true">
        <XCUIElementTypeCell name="media-cell" x="274" y="50" width="476" height="718" visible="true">
          <XCUIElementTypeOther name="video-owner-label" label="Автор видео: gloomycod13166." x="274" y="50" width="476" height="718" visible="false"/>
          <XCUIElementTypeButton name="feed-item-header-user-button" label="gloomycod13166" x="326" y="68" width="369" height="18" visible="true"/>
          <XCUIElementTypeButton name="more_options" label="Параметры публикации" x="705" y="50" width="45" height="54" visible="true"/>
        </XCUIElementTypeCell>
      </XCUIElementTypeCollectionView>
    </XCUIElementTypeApplication>`;
    expect(readInstagramOpenedPostContext(post)?.accountHandle).toBe('gloomycod13166');
    expect(readInstagramOpenedPostContext(post.replace('label="gloomycod13166" x="326"', 'label="other.profile" x="326"'))).toBeNull();
    expect(readInstagramOpenedPostContext(post.replace('name="more_options"', 'name="missing-options"'))).toBeNull();
    expect(readInstagramOpenedPostContext(post.replace('height="768" visible="true">', 'height="768" visible="true"><XCUIElementTypeAlert visible="true"/>'))).toBeNull();
  });
  it('swipes down to recover the offscreen profile count before selecting a surface', async () => {
    const effects = { taps: 0, scrolls: 0, touches: 0 };
    const adapter = createInstagramWdaInventoryAdapter(fakeDriver(0, false, false, 'com.burbn.instagram', effects, true));
    const signal = new AbortController().signal;
    expect(await adapter.readProfile(signal)).toEqual({ handle: 'target', exactPostCount: 0, draftEntryVisible: false });
    const result = await adapter.readPage('profile-video-grid', null, signal);
    expect(result).toEqual({ items: [], terminalObserved: true, nextCursor: null });
    expect(effects).toEqual({ taps: 1, scrolls: 0, touches: 1 });
  });
  it('opens own profile from the feed with a verified XML-derived tab tap', async () => {
    let opened = false;
    const taps: unknown[] = [];
    const feed = '<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768"><XCUIElementTypeButton name="profile-tab" x="0" y="700" width="80" height="50" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    const profile = '<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768"><XCUIElementTypeButton name="user-switch-title-button" label="target" visible="true"/><XCUIElementTypeButton name="user-detail-header-media-button" value="0 posts" visible="true"/></XCUIElementTypeApplication>';
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => opened ? profile : feed,
      execute: async (script: string, options: unknown) => { taps.push({ script, options }); opened = true; },
      waitUntil: async (condition: () => Promise<boolean>) => { for (let i = 0; i < 10; i += 1) if (await condition()) return; throw new Error('profile did not load'); },
    } as unknown as Driver;
    const adapter = createInstagramWdaInventoryAdapter(driver);
    expect(await adapter.readProfile(new AbortController().signal)).toMatchObject({ handle: 'target', exactPostCount: 0 });
    expect(taps).toEqual([{ script: 'mobile: tap', options: { x: 40, y: 725, duration: 0.15 } }]);
  });
  it('records a visible drafts entry separately from published-post history', async () => {
    const effects = { taps: 0, scrolls: 0, touches: 0 };
    const adapter = createInstagramWdaInventoryAdapter(fakeDriver(0, false, false, 'com.burbn.instagram', effects, false, false, true, 'Reels'));
    const profile = await adapter.readProfile(new AbortController().signal);
    expect(profile).toEqual({ handle: 'target', exactPostCount: 0, draftEntryVisible: true });
  });
  it('opens only the exact enabled profile tile through a bounded native tap', async () => {
    const taps: unknown[] = [];
    const xml = '<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768" visible="true"><XCUIElementTypeCell name="reels-video-thumbnail" x="10" y="20" width="225" height="400" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    const driver = {
      getPageSource: async () => xml,
      execute: async (script: string, options: unknown) => { taps.push({ script, options }); },
    } as unknown as Driver;
    await clickInstagramProfileTile(driver, { type: 'XCUIElementTypeCell', name: 'reels-video-thumbnail', x: 10, y: 20, width: 225, height: 400 });
    expect(taps).toEqual([{ script: 'mobile: tap', options: { x: 122, y: 220, duration: 0.15 } }]);
    await expect(clickInstagramProfileTile(driver, { type: 'XCUIElementTypeCell', name: 'reels-video-thumbnail', x: 11, y: 20, width: 225, height: 400 }))
      .rejects.toThrow('not uniquely accessible');
    expect(taps).toHaveLength(1);
  });
  it('rejects a profile tile whose bounds changed between inventory and tap', async () => {
    let tapCount = 0;
    const driver = {
      getPageSource: async () => '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeCell name="reels-video-thumbnail" x="11" y="20" width="30" height="40" visible="true" enabled="true"/></XCUIElementTypeApplication>',
      execute: async (script: string) => { if (script === 'mobile: tap') tapCount += 1; },
    } as unknown as Driver;
    await expect(clickInstagramProfileTile(driver, {
      type: 'XCUIElementTypeCell', name: 'reels-video-thumbnail', x: 10, y: 20, width: 30, height: 40,
    })).rejects.toThrow('not uniquely accessible');
    expect(tapCount).toBe(0);
  });
  it('native-taps only the profile Reels cell and verifies that the tab became selected', async () => {
    let selected = false;
    const taps: unknown[] = [];
    const driver = {
      getPageSource: async () => selected
        ? '<XCUIElementTypeButton name="ig_icon_reels_pano_prism_filled_24" visible="true"/>'
        : '<XCUIElementTypeCell name="Reels" x="100" y="500" width="60" height="40" visible="true" enabled="true"/>',
      execute: async (script: string, options: unknown) => { taps.push({ script, options }); selected = true; },
      waitUntil: async (condition: () => Promise<boolean>) => { for (let i = 0; i < 10; i += 1) if (await condition()) return; throw new Error('selection missing'); },
    } as unknown as Driver;
    await clickInstagramProfileSurfaceTab(driver, 'profile-reels-tab');
    expect(taps).toEqual([{ script: 'mobile: tap', options: { x: 130, y: 520, duration: 0.15 } }]);
    const ambiguous = { getPageSource: async () => '<XCUIElementTypeCell name="Reels" x="100" y="500" width="60" height="40" visible="true" enabled="true"/><XCUIElementTypeCell name="Reels" x="200" y="500" width="60" height="40" visible="true" enabled="true"/>' } as unknown as Driver;
    await expect(clickInstagramProfileSurfaceTab(ambiguous, 'profile-reels-tab')).rejects.toThrow('not uniquely accessible');
    expect(taps).toHaveLength(1);
  });
  it('native-taps the exact visible Back control from an opened profile post', async () => {
    const taps: unknown[] = [];
    const driver = { execute: async (script: string, options: unknown) => { taps.push({ script, options }); } } as unknown as Driver;
    const xml = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="Back" x="0" y="20" width="44" height="44" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    await tapInstagramPostBack(driver, xml, 'profile-video-grid');
    expect(taps).toEqual([{ script: 'mobile: tap', options: { x: 22, y: 42, duration: 0.15 } }]);
    const restoredReel = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="back-button" label="Назад" x="92" y="13" width="24" height="24" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    await tapInstagramPostBack(driver, restoredReel, 'profile-video-grid');
    expect(taps.at(-1)).toEqual({ script: 'mobile: tap', options: { x: 104, y: 25, duration: 0.15 } });
    await expect(tapInstagramPostBack(driver, xml.replace('visible="true"', 'visible="false"'), 'profile-video-grid'))
      .rejects.toThrow('not confirmed');
    expect(taps).toHaveLength(2);
  });
  it('native-taps only the visible Instagram own-profile tab for safe recovery', async () => {
    const taps: unknown[] = [];
    const driver = { execute: async (script: string, options: unknown) => { taps.push({ script, options }); } } as unknown as Driver;
    const xml = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="profile-tab" x="330" y="687" width="50" height="44" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    await tapInstagramOwnProfileTab(driver, xml);
    expect(taps).toEqual([{ script: 'mobile: tap', options: { x: 355, y: 709, duration: 0.15 } }]);
    await expect(tapInstagramOwnProfileTab(driver, xml.replace('enabled="true"', 'enabled="false"')))
      .rejects.toThrow('not uniquely visible');
    expect(taps).toHaveLength(1);
  });
  it('dismisses only the exact Copy Link sheet using an unobstructed hidden profile tab', async () => {
    const taps: unknown[] = [];
    const driver = { execute: async (script: string, options: unknown) => { taps.push({ script, options }); } } as unknown as Driver;
    const xml = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768" visible="true">
      <XCUIElementTypeOther x="242" y="84" width="540" height="600" visible="true">
        <XCUIElementTypeButton name="Копировать ссылку" visible="true" enabled="true" x="250" y="561" width="78" height="103"/>
      </XCUIElementTypeOther>
      <XCUIElementTypeButton name="profile-tab" x="0" y="528" width="74" height="48" visible="false" enabled="true"/>
    </XCUIElementTypeApplication>`;
    await tapInstagramOwnProfileTab(driver, xml);
    expect(taps).toEqual([{ script: 'mobile: tap', options: { x: 37, y: 552, duration: 0.15 } }]);

    const obstructed = xml.replace('x="0" y="528" width="74" height="48"', 'x="250" y="528" width="74" height="48"');
    await expect(tapInstagramOwnProfileTab(driver, obstructed)).rejects.toThrow('not uniquely visible');
    const ambiguous = xml.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeButton name="profile-tab" x="0" y="528" width="74" height="48" visible="false" enabled="true"/></XCUIElementTypeApplication>');
    await expect(tapInstagramOwnProfileTab(driver, ambiguous)).rejects.toThrow('not uniquely visible');
    expect(taps).toHaveLength(1);
  });
  it('does not click Back if Instagram loses foreground while opening a tile', async () => {
    const profileXml = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="896">
      <XCUIElementTypeButton name="user-switch-title-button" label="rosyfairy8" visible="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" value="1 post" visible="true" />
      <XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" visible="true" />
      <XCUIElementTypeCollectionView name="self_profile" x="0" y="0" width="414" height="896">
        <XCUIElementTypeButton name="media-thumbnail-cell" x="0" y="300" width="138" height="180" visible="true" />
      </XCUIElementTypeCollectionView>
    </XCUIElementTypeApplication>`;
    let activeBundle = 'com.burbn.instagram';
    let backQueries = 0;
    const tile = {
      getLocation: async () => ({ x: 0, y: 300 }),
      getSize: async () => ({ width: 138, height: 180 }),
      isDisplayed: async () => true,
      isEnabled: async () => true,
      click: async () => { activeBundle = 'com.apple.springboard'; },
    };
    let clipboard = Buffer.from('preexisting').toString('base64');
    const driver = {
      executeScript: async (command: string, args: { bundleId?: string; content?: string }[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: activeBundle };
        if (command === 'mobile: activateApp') activeBundle = args[0]!.bundleId!;
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
        return { bundleId: activeBundle };
      },
      getPageSource: async () => activeBundle === 'com.burbn.instagram' ? profileXml : '<XCUIElementTypeApplication name="SpringBoard" />',
      $$: async () => [tile],
      execute: async (script: string) => { if (script === 'mobile: tap') activeBundle = 'com.apple.springboard'; },
      $: async () => { backQueries += 1; return { isDisplayed: async () => true, click: async () => {} }; },
      waitUntil: async (condition: () => Promise<boolean>) => {
        if (await condition()) return;
        throw new Error('simulated viewer unavailable after app switch');
      },
    } as unknown as Driver;
    await expect(readInstagramProfileGridTile(driver, {
      tilePosition: '0:300:138:180', expectedHandle: 'rosyfairy8',
      runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner', signal: new AbortController().signal,
    })).rejects.toThrow('foreground changed to com.apple.springboard');
    expect(backQueries).toBe(0);
  });
  it('recognizes the exact profile surface when its next grid tile is clipped by the viewport', () => {
    const xml = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeButton name="user-switch-title-button" label="rosyfairy8" visible="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" value="1 post" visible="true" />
      <XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" visible="true" />
      <XCUIElementTypeCollectionView name="self_profile" x="0" y="0" width="1024" height="768">
        <XCUIElementTypeButton name="media-thumbnail-cell" x="0" y="538" width="225" height="300" visible="true" />
      </XCUIElementTypeCollectionView>
    </XCUIElementTypeApplication>`;
    expect(instagramProfileTileViewport(xml, 'profile-video-grid').tiles).toHaveLength(0);
    expect(isVerifiedInstagramProfileSurface(xml, 'rosyfairy8', 'profile-video-grid')).toBe(true);
    expect(isVerifiedInstagramProfileSurface(xml, 'another.user', 'profile-video-grid')).toBe(false);
  });
  it('re-anchors a shifted tile only when the exact profile proves it has one post', () => {
    const onePost = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeButton name="user-switch-title-button" label="rosyfairy8" visible="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" value="1 post" visible="true" />
      <XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" visible="true" />
      <XCUIElementTypeCollectionView name="self_profile" x="0" y="0" width="1024" height="768">
        <XCUIElementTypeButton name="media-thumbnail-cell" x="174" y="350" width="225" height="300" visible="true" />
      </XCUIElementTypeCollectionView>
    </XCUIElementTypeApplication>`;
    const originalKey = '174:538:225:300';
    expect(resolveUniqueProfileTileAfterAppSwitch(onePost, 'rosyfairy8', 'profile-video-grid', originalKey))
      .toMatchObject({ x: 174, y: 350, width: 225, height: 300 });
    expect(resolveUniqueProfileTileAfterAppSwitch(onePost.replace('value="1 post"', 'value="2 posts"'),
      'rosyfairy8', 'profile-video-grid', originalKey)).toBeNull();
  });
  it('opens the visible portion of the sole owner-labelled Reel while its exact profile header remains visible', async () => {
    const clippedReel = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768" visible="true">
      <XCUIElementTypeButton name="user-switch-title-button" label="gloomycod13166" x="406" y="20" width="212" height="50" visible="true" enabled="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" value="1 публикация" x="381" y="101" width="106" height="79" visible="true" enabled="true" />
      <XCUIElementTypeButton name="ig_icon_reels_pano_prism_filled_24" x="435" y="509" width="25" height="25" visible="true" enabled="true" />
      <XCUIElementTypeButton name="reels-grid-view" x="174" y="0" width="676" height="768" visible="true" enabled="true" />
      <XCUIElementTypeCell name="reels-video-thumbnail" label="Видео Reels от gloomycod13166 — 29 воспроизведений" x="174" y="544" width="225" height="400" visible="true" enabled="true" />
    </XCUIElementTypeApplication>`;
    const tile = resolveUniqueProfileTileAfterAppSwitch(clippedReel, 'gloomycod13166', 'profile-reels-tab', '174:369:225:399');
    expect(tile).toMatchObject({ x: 174, y: 544, width: 225, height: 400 });
    expect(resolveUniqueProfileTileAfterAppSwitch(clippedReel, 'other', 'profile-reels-tab', '174:369:225:399')).toBeNull();
    expect(resolveUniqueProfileTileAfterAppSwitch(clippedReel.replace('Видео Reels от gloomycod13166', 'Видео Reels от other'),
      'gloomycod13166', 'profile-reels-tab', '174:369:225:399')).toBeNull();
    const taps: Array<{ x: number; y: number }> = [];
    const driver = {
      getPageSource: async () => clippedReel,
      execute: async (_command: string, coordinates: { x: number; y: number }) => { taps.push(coordinates); },
    } as unknown as Driver;
    await clickInstagramProfileTile(driver, tile!);
    expect(taps).toEqual([{ x: 286, y: 656, duration: 0.15 }]);
  });
  it('reveals one clipped Reel tile with the smallest bounded gesture while retaining owner and selected tab checks', () => {
    const oneReel = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeButton name="user-switch-title-button" label="rosyfairy8" visible="true" />
      <XCUIElementTypeButton name="user-detail-header-media-button" value="1 post" visible="true" />
      <XCUIElementTypeButton name="ig_icon_reels_pano_prism_filled_24" x="470" y="350" width="80" height="40" visible="true" />
      <XCUIElementTypeButton name="reels-grid-view" x="0" y="390" width="1024" height="378" visible="true" />
      <XCUIElementTypeCell name="reels-video-thumbnail" x="0" y="538" width="225" height="300" visible="true" />
    </XCUIElementTypeApplication>`;
    expect(singleProfileTileRevealDistance(oneReel, 'rosyfairy8', 'profile-reels-tab')).toBe(82);
    expect(singleProfileTileRevealDistance(oneReel, 'different', 'profile-reels-tab')).toBeNull();
    expect(singleProfileTileRevealDistance(oneReel.replace('value="1 post"', 'value="2 posts"'),
      'rosyfairy8', 'profile-reels-tab')).toBeNull();
    expect(singleProfileTileRevealDistance(oneReel.replace('ig_icon_reels_pano_prism_filled_24', 'unselected-reels'),
      'rosyfairy8', 'profile-reels-tab')).toBeNull();
  });
  it('requires an explicit and unambiguous scrollbar end rather than a stalled viewport', () => {
    const scroll = (value: string) => `<XCUIElementTypeButton name="Вертикальная полоса прокрутки, 4 страницы" value="${value}" visible="true"/>`;
    expect(instagramProfileScrollAtEnd(scroll('100%'))).toBe(true);
    expect(instagramProfileScrollAtEnd(scroll('75%'))).toBe(false);
    expect(instagramProfileScrollAtEnd('<XCUIElementTypeButton name="Вертикальная полоса прокрутки, 1 страница" value="0 %" visible="true"/>')).toBe(true);
    expect(instagramProfileScrollAtEnd(scroll('100%') + scroll('100%'))).toBe(false);
    expect(instagramProfileScrollAtEnd(scroll('100%') + '<XCUIElementTypeActivityIndicator visible="true"/>')).toBe(false);
  });
  it('identifies a grid post author only when the controls belong to the opened post', () => {
    const post = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
      <XCUIElementTypeCell name="media-cell" x="124" y="70" width="520" height="906"/>
      <XCUIElementTypeButton name="feed-item-header-user-button" label="Target" x="176" y="81" width="413" height="18"/>
      <XCUIElementTypeButton name="send-button" x="298" y="976" width="40" height="48"/>
    </XCUIElementTypeApplication>`;
    expect(readInstagramGridPost(post)?.accountHandle).toBe('target');
    expect(readInstagramGridPost(post.replace('y="81"', 'y="200"'))).toBeNull();
    expect(readInstagramGridPost(post.replace('y="976"', 'y="500"'))).toBeNull();
    expect(readInstagramGridPost(post.replace('label="Target"', 'label="Target and guest"'))).toBeNull();
  });

  it('accepts Instagram iPhone action controls below the contextual feed cell bounds', () => {
    const post = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736">
      <XCUIElementTypeCell name="media-cell" x="0" y="64" width="414" height="624"/>
      <XCUIElementTypeButton name="feed-item-header-user-button" label="rosyfairy8" x="52" y="75" width="307" height="18"/>
      <XCUIElementTypeButton name="send-button" x="126" y="732" width="40" height="48"/>
    </XCUIElementTypeApplication>`;
    expect(readInstagramGridPost(post)?.accountHandle).toBe('rosyfairy8');
  });

  it('recognizes the observed tile types inside each profile viewport', () => {
    const xml = `<XCUIElementTypeCollectionView name="profile" x="0" y="0" width="768" height="1024">
      <XCUIElementTypeButton name="media-thumbnail-cell" x="108" y="400" width="185" height="246"/>
      <XCUIElementTypeButton name="media-thumbnail-cell" x="108" y="1300" width="185" height="246"/>
      <XCUIElementTypeCell name="Grid" x="108" y="200" width="185" height="40"/>
    </XCUIElementTypeCollectionView>
    <XCUIElementTypeButton name="reels-grid-view" x="0" y="300" width="768" height="724">
      <XCUIElementTypeCell name="reels-video-thumbnail" x="108" y="400" width="185" height="329"/>
      <XCUIElementTypeCell name="reels-video-thumbnail" x="293" y="400" width="185" height="329" visible="false"/>
    </XCUIElementTypeButton>`;
    expect(visibleInstagramProfileTiles(xml, 'profile-video-grid').map(tile => tile.name)).toEqual(['media-thumbnail-cell']);
    expect(visibleInstagramProfileTiles(xml, 'profile-reels-tab').map(tile => tile.name)).toEqual(['reels-video-thumbnail']);
    const currentInstagramGrid = `<XCUIElementTypeCollectionView name="self_profile" x="0" y="0" width="414" height="736">
      <XCUIElementTypeButton name="media-thumbnail-cell" label="Video by rosyfairy8" x="0" y="404" width="138" height="183" visible="true" />
    </XCUIElementTypeCollectionView>`;
    expect(visibleInstagramProfileTiles(currentInstagramGrid, 'profile-video-grid')).toHaveLength(1);
  });

  it('requires both selected surfaces and an explicit empty Reels state', async () => {
    const signal = new AbortController().signal;
    const result = await collectInstagramProfileInventory(createInstagramWdaInventoryAdapter(fakeDriver()), 'target', signal);
    expect(result.coverage).toBe('complete');
    expect(result.expectedVideoCount).toBe(0);
    const missing = await collectInstagramProfileInventory(createInstagramWdaInventoryAdapter(fakeDriver(0, false)), 'target', signal);
    expect(missing.coverage).toBe('partial');
  }, 15_000);

  it('accepts a stable zero-post Reels container when Instagram omits the empty-state label', async () => {
    const result = await collectInstagramProfileInventory(
      createInstagramWdaInventoryAdapter(fakeDriver(0, false, false, 'com.burbn.instagram', undefined, false, true)),
      'target',
      new AbortController().signal,
    );
    expect(result.coverage).toBe('complete');
    expect(result.expectedVideoCount).toBe(0);
    expect(result.observedGridCount).toBe(0);
  }, 15_000);

  it('still fails closed when a zero-post Reels screen has neither an empty message nor a rendered collection root', async () => {
    const result = await collectInstagramProfileInventory(
      createInstagramWdaInventoryAdapter(fakeDriver(0, false)),
      'target',
      new AbortController().signal,
    );
    expect(result.coverage).toBe('partial');
    expect(result.reason).toContain('Reels empty state is not confirmed');
  }, 15_000);

  it('accepts an explicitly empty Reels tab even when the profile has photo posts', async () => {
    const adapter = createInstagramWdaInventoryAdapter(fakeDriver(1, true));
    const signal = new AbortController().signal;
    expect((await adapter.readProfile(signal)).exactPostCount).toBe(1);
    expect(await adapter.readPage('profile-reels-tab', null, signal)).toEqual({
      items: [], terminalObserved: true, nextCursor: null,
    });
  });

  it('fails closed for a non-empty profile', async () => {
    const result = await collectInstagramProfileInventory(createInstagramWdaInventoryAdapter(fakeDriver(1)), 'target', new AbortController().signal);
    expect(result.coverage).toBe('partial');
    expect(result.reason).toContain('Non-empty');
  }, 30_000);
  it('does not scroll or tap when the device is on SpringBoard or the lock screen', async () => {
    const effects = { taps: 0, scrolls: 0, touches: 0 };
    const adapter = createInstagramWdaInventoryAdapter(fakeDriver(0, true, false, 'com.apple.springboard', effects));
    await expect(adapter.readProfile(new AbortController().signal)).rejects.toThrow('no further device gesture was sent');
    expect(effects).toEqual({ taps: 0, scrolls: 0, touches: 0 });
  });
  it('fails closed if the account changes while enumerating a surface', async () => {
    const result = await collectInstagramProfileInventory(createInstagramWdaInventoryAdapter(fakeDriver(0, true, true)), 'target', new AbortController().signal);
    expect(result.coverage).toBe('partial');
  }, 10_000);
});
