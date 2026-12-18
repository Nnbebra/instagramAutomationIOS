import { describe, expect, it, vi } from 'vitest';
import { collectInstagramPickerInventory, collectVerifiedNewestPickerPrefix, hasEmptyInstagramMediaPicker, hasUnresolvedInstagramDraftPrompt, linkPickerVideoTileToVerifiedPreview, mergeInstagramPickerViewports, readInstagramPickerSelectionSnapshot, readInstagramPickerViewport, readSelectedInstagramPickerVideoBadges, readSelectedInstagramPickerVideoOrdinals, requireCompleteVideoPicker, requireStartupVideoPickerInventory, selectInstagramVideoPicker } from './instagram-picker-inventory.js';

const label = 'Миниатюра видео, длительность видео: 0:23, ПОНЕДЕЛЬНИК, АВГУСТА 31, 2026';
const viewport = `
  <XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
    <XCUIElementTypeButton name="gallery-close-button" x="42" y="30" width="44" height="44"/>
    <XCUIElementTypeCollectionView x="0" y="967" width="768" height="57"/>
    <XCUIElementTypeCollectionView x="32" y="76" width="704" height="948">
      <XCUIElementTypeCollectionView x="32" y="76" width="704" height="59"/>
      <XCUIElementTypeCell name="gallery-camera-dark-background" label="Камера" x="32" y="187" width="234" height="415"/>
      <XCUIElementTypeCell name="gallery-video-cell-0" label="${label}" x="267" y="187" width="234" height="415"/>
      <XCUIElementTypeCell name="gallery-photo-cell-1" label="Миниатюра фото" x="502" y="187" width="234" height="415"/>
      <XCUIElementTypeCell name="gallery-video-cell-2" label="${label}" x="32" y="604" width="234" height="415"/>
      <XCUIElementTypeCell name="gallery-video-cell-3" label="${label}" x="267" y="900" width="234" height="415"/>
    </XCUIElementTypeCollectionView>
  </XCUIElementTypeApplication>`;

describe('Instagram Reel picker viewport', () => {
  it('records an explicit initial identity outcome for every tile and links only the uniquely selected video after preview proof', () => {
    const parsed = readInstagramPickerViewport(viewport)!;
    const inventory = { coverage: 'complete' as const, reason: 'complete', tiles: parsed.tiles };
    expect(inventory.tiles.map(tile => tile.identityOutcome.verdict)).toEqual(['unknown', 'not-applicable', 'unknown', 'unknown']);
    const previewFrames = [0, 1, 2, 3].map((atSeconds, index) => ({
      atSeconds, hash: (index.toString(16).padStart(16, '0')), informative: true,
    }));
    const linked = linkPickerVideoTileToVerifiedPreview(inventory, {
      ordinal: 2, sourceVideoId: 'source-42', sourceRevisionSha256: 'a'.repeat(64),
      variantId: 'source:source-42', variantSha256: 'b'.repeat(64), previewEvidenceId: 'preview-evidence-1',
      matchedFrameCount: 4, previewFrames,
    });
    expect(linked.tiles[2]?.identityOutcome).toMatchObject({
      verdict: 'match', sourceVideoId: 'source-42', sourceRevisionSha256: 'a'.repeat(64),
      variantId: 'source:source-42', variantSha256: 'b'.repeat(64), previewEvidenceId: 'preview-evidence-1',
      matchedFrameCount: 4, previewFrames,
    });
    expect(linked.tiles[0]?.identityOutcome.verdict).toBe('unknown');
    expect(linked.tiles[1]?.identityOutcome.verdict).toBe('not-applicable');
    expect(linked.tiles[3]?.identityOutcome.verdict).toBe('unknown');
  });

  it('rejects missing, duplicated, photo, or insufficient-preview picker identity links', () => {
    const parsed = readInstagramPickerViewport(viewport)!;
    const inventory = { coverage: 'complete' as const, reason: 'complete', tiles: parsed.tiles };
    const proof = {
      sourceVideoId: 'source-42', sourceRevisionSha256: 'a'.repeat(64), variantId: 'source:source-42',
      variantSha256: 'b'.repeat(64), previewEvidenceId: 'preview-evidence-1', matchedFrameCount: 4,
      previewFrames: [0, 1, 2, 3].map(atSeconds => ({ atSeconds,
        hash: atSeconds.toString(16).padStart(16, '0'), informative: true })),
    };
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 99 })).toThrow(/missing or duplicated/);
    expect(() => linkPickerVideoTileToVerifiedPreview({ ...inventory, tiles: [...inventory.tiles, inventory.tiles[2]!] }, { ...proof, ordinal: 2 })).toThrow(/missing or duplicated/);
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 1 })).toThrow(/Only a video/);
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 2, matchedFrameCount: 3 })).toThrow(/successful temporal preview proof/);
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 2,
      previewFrames: proof.previewFrames.map(frame => ({ ...frame, atSeconds: 0 })) })).toThrow(/successful temporal preview proof/);
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 2,
      previewFrames: proof.previewFrames.map(frame => ({ ...frame, hash: '0123456789abcdef' })) })).toThrow(/successful temporal preview proof/);
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 2,
      previewFrames: [...proof.previewFrames].reverse() })).toThrow(/successful temporal preview proof/);
    expect(() => linkPickerVideoTileToVerifiedPreview(inventory, { ...proof, ordinal: 2,
      previewFrames: [null, ...proof.previewFrames.slice(1)] as never })).toThrow(/successful temporal preview proof/);
    expect(() => linkPickerVideoTileToVerifiedPreview({ ...inventory, coverage: 'partial' }, { ...proof, ordinal: 2 })).toThrow(/incomplete coverage/);
  });

  it('links an imported video from the verified newest-media prefix only at visible ordinal zero', () => {
    const parsed = readInstagramPickerViewport(viewport)!;
    const prefix = { coverage: 'partial' as const, reason: 'Verified newest-media prefix (visible ordinal zero).', tiles: parsed.tiles };
    const proof = {
      sourceVideoId: 'source-42', sourceRevisionSha256: 'a'.repeat(64), variantId: 'source:source-42',
      variantSha256: 'b'.repeat(64), previewEvidenceId: 'preview-evidence-1', matchedFrameCount: 4,
      previewFrames: [0, 1, 2, 3].map(atSeconds => ({ atSeconds, hash: atSeconds.toString(16).padStart(16, '0'), informative: true })),
    };
    expect(linkPickerVideoTileToVerifiedPreview(prefix, { ...proof, ordinal: 0 }).tiles[0]?.identityOutcome.verdict).toBe('match');
    expect(() => linkPickerVideoTileToVerifiedPreview(prefix, { ...proof, ordinal: 2 })).toThrow(/incomplete coverage/);
  });

  it('recognizes empty-media states in supported Instagram locales', () => {
    const emptyRu = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeStaticText label="Новое видео Reels" visible="true"/><XCUIElementTypeStaticText label="Нет медиафайлов" visible="false"/></XCUIElementTypeApplication>';
    const emptyEn = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeStaticText label="New Reel video" visible="true"/><XCUIElementTypeStaticText label="No media files" visible="false"/></XCUIElementTypeApplication>';
    const notEmpty = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeStaticText label="Новое видео Reels" visible="true"/><XCUIElementTypeStaticText label="Нет медиафайлов" visible="false"/><XCUIElementTypeCell name="gallery-video-cell-0" visible="false"/></XCUIElementTypeApplication>';
    expect(hasEmptyInstagramMediaPicker(emptyRu)).toBe(true);
    expect(hasEmptyInstagramMediaPicker(emptyEn)).toBe(true);
    expect(hasEmptyInstagramMediaPicker(notEmpty)).toBe(false);
    expect(hasEmptyInstagramMediaPicker(viewport)).toBe(false);
  });

  it('recognizes an unresolved draft prompt and requires both safe-choice buttons', () => {
    const prompt = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeStaticText name="Продолжить редактирование черновика?" label="Продолжить редактирование черновика?" visible="true"/>
      <XCUIElementTypeButton name="Продолжить" label="Продолжить" visible="true"/>
      <XCUIElementTypeButton name="Начать новое видео" label="Начать новое видео" visible="true"/>
    </XCUIElementTypeApplication>`;
    expect(hasUnresolvedInstagramDraftPrompt(prompt)).toBe(true);
    expect(hasUnresolvedInstagramDraftPrompt(prompt.replaceAll('Начать новое видео', 'Начать'))).toBe(false);
    expect(hasUnresolvedInstagramDraftPrompt(prompt.replaceAll('Продолжить редактирование черновика?', 'Новый Reel'))).toBe(false);
    const currentInstagramPrompt = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeStaticText name="question" label="Вы вышли, не сохранив последний черновик. Продолжить редактирование или создать новый?" visible="true"/>
      <XCUIElementTypeButton name="Продолжить" label="Продолжить" visible="true"/>
      <XCUIElementTypeButton name="Начать новое видео" label="Начать новое видео" visible="true"/>
    </XCUIElementTypeApplication>`;
    expect(hasUnresolvedInstagramDraftPrompt(currentInstagramPrompt)).toBe(true);
    const englishPrompt = [
      '<XCUIElementTypeStaticText value="Continue editing&#10;your draft?" visible="true" />',
      '<XCUIElementTypeButton label="Continue" visible="true" />',
      '<XCUIElementTypeButton label="Start New Video" visible="true" />',
    ].join('');
    expect(hasUnresolvedInstagramDraftPrompt(englishPrompt)).toBe(true);
    expect(hasUnresolvedInstagramDraftPrompt(englishPrompt.replace('Start New Video', 'Cancel'))).toBe(false);
  });

  it('requires the Videos filter count to equal the full Photos video count', () => {
    const tile = readInstagramPickerViewport(viewport)!.tiles[0]!;
    const complete = { coverage: 'complete' as const, reason: 'stable end', tiles: [tile] };
    expect(() => requireCompleteVideoPicker(complete, 1)).not.toThrow();
    expect(() => requireCompleteVideoPicker(complete, 2)).toThrow(/1\/2/);
    expect(() => requireCompleteVideoPicker({ ...complete, tiles: [{ ...tile, kind: 'photo' }] }, 1)).toThrow();
    expect(() => requireCompleteVideoPicker({ ...complete, coverage: 'partial' }, 1)).toThrow();
  });

  it('requires the newest-20 picker prefix plus a verified twenty-first-video boundary', () => {
    const tile = readInstagramPickerViewport(viewport)!.tiles[0]!;
    const scope = { kind: 'recent-videos' as const, count: 20 };
    const tiles = Array.from({ length: 21 }, (_, ordinal) => ({ ...tile, ordinal }));
    const result = { coverage: 'complete' as const, reason: 'stable overlapping boundary', scope, tiles,
      boundaryVerified: true, boundaryVideoOrdinal: 20 };
    expect(() => requireCompleteVideoPicker(result, 20, scope, 112)).not.toThrow();
    expect(() => requireCompleteVideoPicker({ ...result, tiles: [...tiles, { ...tile, ordinal: 112, kind: 'photo' }] }, 20, scope, 112)).not.toThrow();
    expect(() => requireCompleteVideoPicker({ ...result, boundaryVerified: false }, 20, scope, 112)).toThrow();
    expect(() => requireCompleteVideoPicker(result, 19, scope, 112)).toThrow();
    expect(() => requireCompleteVideoPicker({ ...result, tiles: tiles.slice(0, 20) }, 20, scope, 112)).toThrow();
    expect(() => requireCompleteVideoPicker({ ...result, boundaryVideoOrdinal: 19 }, 20, scope, 112)).toThrow();
    expect(() => requireCompleteVideoPicker({ ...result, tiles: tiles.slice(0, 19), boundaryVideoOrdinal: 18 }, 19, scope, 19)).not.toThrow();
    expect(() => requireCompleteVideoPicker(result, 20, { kind: 'full-library' }, 112)).toThrow();
  });

  it('blocks a publish entry when startup picker evidence is omitted or partial', () => {
    const tile = readInstagramPickerViewport(viewport)!.tiles[0]!;
    const complete = { coverage: 'complete' as const, reason: 'stable end', tiles: [tile] };
    expect(() => requireStartupVideoPickerInventory(undefined, 1)).toThrow(/inventory is missing/);
    expect(() => requireStartupVideoPickerInventory({ ...complete, coverage: 'partial' }, 1)).toThrow(/incomplete/);
    expect(requireStartupVideoPickerInventory(complete, 1)).toBe(complete);
  });

  it('uses only a verified newest-video prefix for the isolated local publication fixture', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    vi.stubEnv('LOCAL_IPHONE_PUBLICATION_TEST', '1');
    try {
      const driver = {
        executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
        getPageSource: vi.fn(async () => viewport),
      };
      const result = await collectInstagramPickerInventory(driver as never, new AbortController().signal);
      expect(result).toMatchObject({
        coverage: 'partial',
        reason: 'Verified newest-media prefix (visible ordinal zero).',
      });
      expect(result.tiles.find(tile => tile.ordinal === 0)).toMatchObject({ kind: 'video', fullyVisible: true });
      expect(driver.getPageSource).toHaveBeenCalledTimes(2);
      expect(() => requireCompleteVideoPicker(result, 1)).not.toThrow();
    } finally { vi.unstubAllEnvs(); }
  });

  it('does not accept a newest-video prefix as complete outside the isolated publication test', () => {
    const tile = readInstagramPickerViewport(viewport)!.tiles[0]!;
    const prefix = {
      coverage: 'partial' as const,
      reason: 'Verified newest-media prefix (visible ordinal zero).',
      tiles: [{ ...tile, ordinal: 0 }],
    };
    expect(() => requireCompleteVideoPicker(prefix, 1)).toThrow(/incomplete/);
  });

  it('accepts the selected Recents album as the modern recent-video inventory surface without tapping it', async () => {
    let taps = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => viewport,
      $: async (selector: string) => ({
        isDisplayed: async () => selector === '~Недавние',
        click: async () => { taps += 1; },
      }),
      $$: async () => [],
    };
    await expect(selectInstagramVideoPicker(driver as never, { kind: 'recent-videos', count: 20 })).resolves.toBeUndefined();
    expect(taps).toBe(0);
  });

  it('recognizes the English Recents picker without changing its selection', async () => {
    let taps = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => viewport,
      $: async (selector: string) => ({ isDisplayed: async () => selector === '~Recents', click: async () => { taps += 1; } }),
      $$: async () => [],
    };
    await expect(selectInstagramVideoPicker(driver as never, { kind: 'recent-videos', count: 20 })).resolves.toBeUndefined();
    expect(taps).toBe(0);
  });

  it('selects and confirms the Videos filter for a local recent-video audit', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      let menu = false;
      let selected = false;
      const driver = {
        executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
        getPageSource: async () => viewport,
        $: async (selector: string) => ({
          isDisplayed: async () => (selector === '~Recents' && !selected) || (selector === '~Videos' && selected),
          click: async () => { if (selector === '~Recents') menu = true; },
        }),
        $$: async (selector: string) => selector === '~menu-item-Videos' && menu
          ? [{ isDisplayed: async () => true, click: async () => { selected = true; } }] : [],
      };
      await selectInstagramVideoPicker(driver as never, { kind: 'recent-videos', count: 20 });
      expect(selected).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });

  it('verifies a local recent-video prefix without a scrollbar using ordinal zero and overlapping pages', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const page = (ordinals: number[]) => `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
        <XCUIElementTypeButton name="gallery-close-button" x="0" y="0" width="40" height="50"/>
        <XCUIElementTypeCollectionView x="0" y="60" width="768" height="900">
        ${ordinals.map((ordinal, index) => `<XCUIElementTypeCell name="gallery-video-cell-${ordinal}" label="${label}" enabled="true" visible="true" x="${(index % 4) * 180}" y="${70 + Math.floor(index / 4) * 190}" width="170" height="180"/>`).join('')}
        </XCUIElementTypeCollectionView></XCUIElementTypeApplication>`;
      const first = page(Array.from({ length: 11 }, (_, i) => i));
      const next = page(Array.from({ length: 11 }, (_, i) => i + 5));
      const last = page(Array.from({ length: 11 }, (_, i) => i + 10));
      let reads = 0;
      const driver = {
        executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
        getPageSource: async () => reads++ < 2 ? first : reads === 3 ? next : last,
        $: async (selector: string) => ({ isDisplayed: async () => selector === '~Recents' }),
        performActions: async () => {}, releaseActions: async () => {},
      };
      const scope = { kind: 'recent-videos' as const, count: 15 };
      const result = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 5, undefined, scope);
      expect(result).toMatchObject({ coverage: 'complete', boundaryVerified: true, boundaryVideoOrdinal: 15 });
      expect(result.tiles.map(tile => tile.ordinal)).toEqual(Array.from({ length: 16 }, (_, i) => i));
    } finally { vi.unstubAllEnvs(); }
  });

  it('stops at a verified recent-video boundary instead of scanning every old photo', async () => {
    const pageXml = (ordinals: number[], percent: number) => `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
      <XCUIElementTypeButton name="gallery-close-button" x="10" y="10" width="44" height="44"/>
      <XCUIElementTypeCollectionView x="0" y="60" width="768" height="900">
        ${ordinals.map((ordinal, index) => `<XCUIElementTypeCell name="gallery-video-cell-${ordinal}" label="${label}" enabled="true" visible="true" x="${(index % 4) * 185}" y="${70 + Math.floor(index / 4) * 190}" width="175" height="180"/>`).join('')}
      </XCUIElementTypeCollectionView>
      <XCUIElementTypeOther name="Vertical scroll bar, 80 pages" value="${percent}%" visible="true"/>
    </XCUIElementTypeApplication>`;
    const firstPage = pageXml(Array.from({ length: 11 }, (_, index) => index), 0);
    const restoredBottomPage = pageXml(Array.from({ length: 11 }, (_, index) => index + 100), 100);
    const pages = [firstPage, firstPage, pageXml(Array.from({ length: 16 }, (_, index) => index + 5), 20),
      pageXml(Array.from({ length: 16 }, (_, index) => index + 10), 40),
      pageXml(Array.from({ length: 16 }, (_, index) => index + 15), 60)];
    let sourceIndex = 0;
    let returnedToTop = false;
    let gestures = 0;
    const sentActions: Array<{ type: string; id?: string; actions?: Array<{ type: string; x?: number; y?: number }> }[]> = [];
    const progress: Array<{ recentVideosUnsafeOrdinals?: number[]; recentBoundaryOverlapsLatestPages?: boolean; recentBoundarySelectable?: boolean }> = [];
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => returnedToTop ? pages[Math.min(sourceIndex++, pages.length - 1)]! : restoredBottomPage,
      $: async (selector: string) => ({ isDisplayed: async () => selector === '~Недавние', click: async () => { gestures += 1; } }),
      performActions: async (actions: unknown[]) => {
        gestures += 1;
        sentActions.push(actions as never);
        const moves = (actions[0] as { actions?: Array<{ type: string; y?: number }> } | undefined)?.actions
          ?.filter(action => action.type === 'pointerMove') ?? [];
        if (gestures === 1) returnedToTop = moves.length >= 2 && moves[0]!.y! < moves.at(-1)!.y!;
      },
      releaseActions: async () => {},
    };
    const scope = { kind: 'recent-videos' as const, count: 20 };
    const result = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 10, value => progress.push(value), scope);
    expect(result).toMatchObject({ coverage: 'complete', boundaryVerified: true, boundaryVideoOrdinal: 20, scope });
    expect(result.tiles.filter(tile => tile.kind === 'video')).toHaveLength(21);
    expect(result.tiles.map(tile => tile.ordinal)).toEqual(Array.from({ length: 21 }, (_, index) => index));
    expect(gestures).toBe(3);
    const resetSwipe = sentActions[0]?.[0]?.actions ?? [];
    const resetStart = resetSwipe.find(action => action.type === 'pointerMove');
    const resetEnd = resetSwipe.filter(action => action.type === 'pointerMove').at(-1);
    expect(resetStart?.y).toBeLessThan(resetEnd?.y ?? Number.NEGATIVE_INFINITY);
    const forwardSwipe = sentActions[1]?.[0]?.actions ?? [];
    const forwardMoves = forwardSwipe.filter(action => action.type === 'pointerMove');
    const forwardDistance = (forwardMoves[0]?.y ?? 0) - (forwardMoves.at(-1)?.y ?? 0);
    expect(forwardDistance).toBeGreaterThan(90);
    expect(forwardDistance).toBeLessThan(135);
    expect(progress.at(-1)).toMatchObject({ recentVideosUnsafeOrdinals: [], recentBoundaryOverlapsLatestPages: true, recentBoundarySelectable: true });
    requireCompleteVideoPicker(result, 20, scope, 112);

    const blockedFirstPage = firstPage.replace(/(<XCUIElementTypeCell name="gallery-video-cell-0"[^>]* y=")70(")/u, '$1-300$2');
    const blockedPages = [blockedFirstPage, blockedFirstPage, ...pages.slice(2)];
    let blockedIndex = 0;
    let blockedAtTop = false;
    const blockedDriver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => blockedAtTop ? blockedPages[Math.min(blockedIndex++, blockedPages.length - 1)]! : restoredBottomPage,
      $: async (selector: string) => ({ isDisplayed: async () => selector === '~Недавние', click: async () => {} }),
      performActions: async () => { blockedAtTop = true; },
      releaseActions: async () => {},
    };
    const blocked = await collectInstagramPickerInventory(blockedDriver as never, new AbortController().signal, 10, undefined, scope);
    expect(blocked.coverage).toBe('partial');

    let reversedPercent = 50;
    let reversedGestures = 0;
    const reversedDriver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => pageXml(Array.from({ length: 11 }, (_, index) => index), reversedPercent),
      $: async (selector: string) => ({ isDisplayed: async () => selector === '~Недавние', click: async () => {} }),
      performActions: async () => { reversedPercent = 60; reversedGestures += 1; },
      releaseActions: async () => {},
    };
    const reversed = await collectInstagramPickerInventory(reversedDriver as never, new AbortController().signal, 10, undefined, scope);
    expect(reversed).toMatchObject({ coverage: 'partial', reason: expect.stringMatching(/moved away.*newest-media boundary/i) });
    expect(reversedGestures).toBe(1);
  });
  it('retains separate same-label videos, explicit photos, and clipped positions', () => {
    const result = readInstagramPickerViewport(viewport);
    expect(result?.tiles.map(tile => [tile.ordinal, tile.kind, tile.fullyVisible]))
      .toEqual([[0, 'video', true], [1, 'photo', true], [2, 'video', true], [3, 'video', false]]);
    expect(result?.tiles[0]).toMatchObject({ durationSeconds: 23, creationDay: { year: 2026, month: 7, day: 31 } });
  });

  it('maps visible selection badges to exact video ordinals and rejects badges outside a tile', () => {
    const cell0 = `<XCUIElementTypeCell name="gallery-video-cell-0" label="${label}" x="267" y="187" width="234" height="415"/>`;
    const cell2 = `<XCUIElementTypeCell name="gallery-video-cell-2" label="${label}" x="32" y="604" width="234" height="415"/>`;
    const emptySelection = viewport.replace('</XCUIElementTypeApplication>',
      '<XCUIElementTypeButton name="reels-gallery-selection-next" label="Next" visible="false" x="700" y="950" width="60" height="40"/></XCUIElementTypeApplication>');
    expect(readSelectedInstagramPickerVideoOrdinals(emptySelection)).toEqual([]);
    expect(readInstagramPickerSelectionSnapshot(emptySelection)?.badges).toEqual([]);
    expect(readInstagramPickerSelectionSnapshot(emptySelection)?.tiles.map(tile =>
      [tile.ordinal, tile.kind, tile.fullyVisible, tile.selectable]))
      .toEqual([[0, 'video', true, true], [1, 'photo', true, true], [2, 'video', true, true], [3, 'video', false, false]]);

    const selected = emptySelection
      .replace(cell0, `<XCUIElementTypeCell name="gallery-video-cell-0" label="${label}" x="267" y="187" width="234" height="415"><XCUIElementTypeOther name="selection-badge-1" x="470" y="195" width="20" height="20"><XCUIElementTypeStaticText name="1" label="1" value="1" x="476" y="199" width="8" height="12"/></XCUIElementTypeOther></XCUIElementTypeCell>`)
      .replace(cell2, `<XCUIElementTypeCell name="gallery-video-cell-2" label="${label}" x="32" y="604" width="234" height="415"><XCUIElementTypeOther name="selection-badge-2" x="200" y="620" width="20" height="20"><XCUIElementTypeStaticText name="2" label="2" value="2" x="206" y="624" width="8" height="12"/></XCUIElementTypeOther></XCUIElementTypeOther></XCUIElementTypeCell>`)
      .replace('name="reels-gallery-selection-next" label="Next" visible="false"', 'name="reels-gallery-selection-next" label="Next" visible="true"');
    expect(readSelectedInstagramPickerVideoOrdinals(selected)).toEqual([0, 2]);
    expect(readSelectedInstagramPickerVideoBadges(selected)).toEqual([
      { ordinal: 0, x: 470, y: 195, width: 20, height: 20, centerX: 480, centerY: 205 },
      { ordinal: 2, x: 200, y: 620, width: 20, height: 20, centerX: 210, centerY: 630 },
    ]);
    expect(readInstagramPickerSelectionSnapshot(selected)?.badges.map(badge => badge.ordinal)).toEqual([0, 2]);

    const ambiguous = emptySelection.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeOther name="selection-badge-1" x="750" y="20" width="20" height="20"/></XCUIElementTypeApplication>');
    expect(readSelectedInstagramPickerVideoOrdinals(ambiguous)).toBeNull();
    expect(readSelectedInstagramPickerVideoBadges(ambiguous)).toBeNull();
    expect(readInstagramPickerSelectionSnapshot(ambiguous)).toBeNull();
  });

  it('reads the iPhone 7 iOS 15 picker by geometry when WDA reuses tile names and numbers only selected badges', () => {
    const tile = (name: string, x: number, y: number, ordinal: number) => `
      <XCUIElementTypeCell name="${name}" label="Video thumbnail, video duration: 0:08, SATURDAY, DECEMBER 12, 2026" enabled="true" visible="true" x="${x}" y="${y}" width="138" height="243">
        <XCUIElementTypeOther x="${x}" y="${y}" width="138" height="243">
          <XCUIElementTypeOther name="selection-badge-${ordinal}" enabled="true" visible="true" x="${x + 107}" y="${y + 5}" width="26" height="25"/>
        </XCUIElementTypeOther>
      </XCUIElementTypeCell>`;
    const ios15Picker = (selected: boolean) => `<XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Instagram" visible="true" x="0" y="0" width="414" height="736">
      <XCUIElementTypeButton name="gallery-close-button" label="Close Gallery" visible="true" x="12" y="32" width="44" height="44"/>
      <XCUIElementTypeCollectionView x="0" y="76" width="414" height="660"/>
      ${tile('gallery-video-cell-1', 138, 187, 1)}
      ${tile('gallery-video-cell-1', 277, 187, 2)}
      ${tile('gallery-video-cell-2', 0, 432, 3)}
      <XCUIElementTypeButton name="reels-gallery-selection-next" label="Next" visible="${selected}" x="334" y="680" width="69" height="43"/>
    </XCUIElementTypeApplication>`;
    const empty = readInstagramPickerSelectionSnapshot(ios15Picker(false));
    expect(empty).toMatchObject({ selectionState: 'empty', badges: [], busy: false });
    expect(empty?.tiles.map(({ ordinal, name, x, y }) => [ordinal, name, x, y])).toEqual([
      [0, 'gallery-video-cell-1', 138, 187],
      [1, 'gallery-video-cell-1', 277, 187],
      [2, 'gallery-video-cell-2', 0, 432],
    ]);

    const selectedXml = ios15Picker(true).replace(
      'name="selection-badge-1" enabled="true" visible="true" x="245" y="192" width="26" height="25"/>',
      'name="selection-badge-1" enabled="true" visible="true" x="245" y="192" width="26" height="25"><XCUIElementTypeStaticText name="1" label="1" value="1" visible="true" x="253" y="198" width="10" height="12"/></XCUIElementTypeOther>',
    );
    const selectedSnapshot = readInstagramPickerSelectionSnapshot(selectedXml);
    expect(selectedSnapshot).toMatchObject({ selectionState: 'selected', badges: [{ ordinal: 0 }] });
    const priorEdition = process.env.LOCAL_IPHONE_EDITION;
    process.env.LOCAL_IPHONE_EDITION = '1';
    try {
      expect(readInstagramPickerViewport(ios15Picker(false))?.tiles.map(tile => tile.ordinal)).toEqual([0, 1, 2]);
    } finally {
      if (priorEdition === undefined) delete process.env.LOCAL_IPHONE_EDITION;
      else process.env.LOCAL_IPHONE_EDITION = priorEdition;
    }
  });

  it('recognizes the iPhone 7 New post picker and its trait-selected first video', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const postPicker = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="736">
        <XCUIElementTypeButton name="cancel-button" label="Cancel" enabled="true" visible="true" x="12" y="0" width="43" height="44"/>
        <XCUIElementTypeStaticText name="New post" label="New post" visible="true" x="140" y="8" width="130" height="32"/>
        <XCUIElementTypeButton name="next-button" label="Next" enabled="true" visible="true" x="364" y="7" width="30" height="30"/>
        <XCUIElementTypeCollectionView visible="true" x="0" y="0" width="414" height="736">
          <XCUIElementTypeCell name="gallery-camera-dark-background" label="Camera" enabled="true" visible="true" x="0" y="514" width="102" height="103"/>
          <XCUIElementTypeCell name="gallery-video-cell-0" label="Video thumbnail, video duration: 0:08, SUNDAY, DECEMBER 13, 2026" traits="Button, Selected" enabled="true" visible="true" x="104" y="514" width="102" height="103"/>
          <XCUIElementTypeCell name="gallery-video-cell-1" label="Video thumbnail, video duration: 0:08, SUNDAY, DECEMBER 13, 2026" traits="Button" enabled="true" visible="true" x="208" y="514" width="102" height="103"/>
          <XCUIElementTypeCell name="gallery-video-cell-2" label="Video thumbnail, video duration: 0:08, SATURDAY, DECEMBER 12, 2026" traits="Button" enabled="true" visible="true" x="312" y="514" width="102" height="103"/>
        </XCUIElementTypeCollectionView>
      </XCUIElementTypeApplication>`;
      const snapshot = readInstagramPickerSelectionSnapshot(postPicker);
      expect(snapshot).toMatchObject({
        selectionMode: 'post-single-select', selectionState: 'selected', selectedVideoOrdinals: [0], badges: [],
      });
      expect(readInstagramPickerViewport(postPicker)?.tiles.map(tile => [tile.ordinal, tile.kind, tile.fullyVisible]))
        .toEqual([[0, 'video', true], [1, 'video', true], [2, 'video', true]]);

      const driver = { executeScript: async () => ({ bundleId: 'com.burbn.instagram' }), getPageSource: async () => postPicker };
      const verified = await collectVerifiedNewestPickerPrefix(driver as never, new AbortController().signal);
      expect(verified).toMatchObject({ coverage: 'partial', reason: 'Verified newest-media prefix (visible ordinal zero).' });
      expect(verified.tiles[0]).toMatchObject({ ordinal: 0, kind: 'video', fullyVisible: true });

      const noSelection = postPicker
        .replace('traits="Button, Selected"', 'traits="Button"')
        .replace('name="next-button" label="Next" enabled="true"', 'name="next-button" label="Next" enabled="false"');
      expect(readInstagramPickerSelectionSnapshot(noSelection)).toMatchObject({
        selectionMode: 'post-single-select', selectionState: 'empty', selectedVideoOrdinals: [],
      });
    } finally { vi.unstubAllEnvs(); }
  });

  it('proves a recent-video prefix from a stable gap-free end when a fling skips its adjacent boundary frame', async () => {
    const pageXml = (ordinals: Array<{ ordinal: number; kind: 'video' | 'photo' }>, percent: number,
      clippedOrdinals: number[] = []) => `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
      <XCUIElementTypeButton name="gallery-close-button" x="10" y="10" width="44" height="44"/>
      <XCUIElementTypeCollectionView x="0" y="60" width="768" height="900">
        ${ordinals.map(({ ordinal, kind }, index) => `<XCUIElementTypeCell name="gallery-${kind}-cell-${ordinal}" label="${kind === 'video' ? label : 'Миниатюра фото'} ${ordinal}" enabled="true" visible="true" x="${(index % 4) * 185}" y="${clippedOrdinals.includes(ordinal) ? 950 : 80 + Math.floor(index / 4) * 190}" width="175" height="180"/>`).join('')}
      </XCUIElementTypeCollectionView>
      <XCUIElementTypeOther name="Vertical scroll bar, 80 pages" value="${percent}%" visible="true"/>
    </XCUIElementTypeApplication>`;
    const prefixVideos = Array.from({ length: 16 }, (_, ordinal) => ({ ordinal, kind: 'video' as const }));
    const p0 = pageXml([...prefixVideos, { ordinal: 16, kind: 'photo' }], 0, [16]);
    const p1 = pageXml([...prefixVideos, { ordinal: 16, kind: 'photo' }, { ordinal: 17, kind: 'video' }], 30, [15, 16]);
    const end = pageXml([{ ordinal: 16, kind: 'photo' }, { ordinal: 17, kind: 'video' }, { ordinal: 18, kind: 'video' }, { ordinal: 19, kind: 'video' }], 100, [16]);
    const sources = [p0, p0, p1, end, end];
    let sourceIndex = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => sources[Math.min(sourceIndex++, sources.length - 1)]!,
      $: async (selector: string) => ({ isDisplayed: async () => selector === '~Недавние', click: async () => {} }),
      performActions: async () => {},
      releaseActions: async () => {},
    };
    const scope = { kind: 'recent-videos' as const, count: 15 };
    const result = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 10, undefined, scope);
    expect(result).toMatchObject({ coverage: 'complete', boundaryVerified: true, boundaryVideoOrdinal: 15, scope });
    expect(result.tiles.filter(tile => tile.kind === 'video').map(tile => tile.ordinal)).toEqual(Array.from({ length: 16 }, (_, index) => index));
    expect(result.tiles.map(tile => tile.ordinal)).toEqual(Array.from({ length: 16 }, (_, index) => index));
    expect(() => requireCompleteVideoPicker(result, 15, scope, 112)).not.toThrow();
  });

  it('rejects duplicate ordinals and controls from another screen', () => {
    expect(readInstagramPickerViewport(viewport.replace('gallery-video-cell-2', 'gallery-video-cell-1'))).toBeNull();
    expect(readInstagramPickerViewport(viewport.replace('gallery-close-button', 'back-button'))).toBeNull();
    expect(readInstagramPickerViewport(viewport.replace('name="Instagram"', 'name="Photos"'))).toBeNull();
  });

  it('requires overlap and stable ordering without treating a repeated screen as the end', () => {
    const first = readInstagramPickerViewport(viewport)!;
    const second = { ...first, tiles: first.tiles.slice(2).map(tile => ({ ...tile })) };
    expect(mergeInstagramPickerViewports([first, second]).reason).toMatch(/end.*not been/i);
    expect(mergeInstagramPickerViewports([first, first]).coverage).toBe('partial');
    expect(mergeInstagramPickerViewports([first, { ...second, tiles: second.tiles.map(tile => ({ ...tile, ordinal: tile.ordinal + 10 })) }]).reason)
      .toMatch(/do not overlap/i);
    second.tiles[0]!.label = 'changed';
    expect(mergeInstagramPickerViewports([first, second]).reason).toMatch(/changed/i);
  });

  it('requires a stable, non-loading 100 percent end and every tile fully observed', () => {
    const page = readInstagramPickerViewport(viewport)!;
    page.tiles.forEach(tile => { tile.fullyVisible = true; });
    page.scrollbar = { pages: 79, percent: 100 };
    const start = { ...page, scrollbar: { pages: 79, percent: 0 } };
    expect(mergeInstagramPickerViewports([start, page, page]).coverage).toBe('complete');
    expect(mergeInstagramPickerViewports([start, page, { ...page, busy: true }]).coverage).toBe('partial');
    expect(mergeInstagramPickerViewports([start, page, { ...page, scrollbar: { pages: 79, percent: 99 } }]).coverage).toBe('partial');
    expect(mergeInstagramPickerViewports([{ ...start, tiles: start.tiles.map(tile => ({ ...tile, fullyVisible: false })) }, page, page]).coverage).toBe('complete');
    const obscured = { ...page, tiles: page.tiles.map(tile => ({ ...tile, fullyVisible: false, selectable: false })) };
    expect(mergeInstagramPickerViewports([obscured, { ...obscured, scrollbar: start.scrollbar }, obscured]).coverage).toBe('partial');
    expect(mergeInstagramPickerViewports([start, page, { ...page, scrollbar: { pages: 80, percent: 100 } }]).coverage).toBe('partial');
  });

  it('backtracks to recover a temporarily omitted picker ordinal', async () => {
    const xml = (ordinals: number[], percent: number) => `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
      <XCUIElementTypeButton name="gallery-close-button" x="0" y="0" width="40" height="40"/>
      <XCUIElementTypeCollectionView x="32" y="76" width="704" height="900">
        ${ordinals.map((ordinal, index) => `<XCUIElementTypeCell name="gallery-video-cell-${ordinal}" label="${label} ${ordinal}" x="${32 + index * 200}" y="200" width="180" height="230"/>`).join('')}
      </XCUIElementTypeCollectionView>
      <XCUIElementTypeButton name="Вертикальная полоса прокрутки, 5 страниц" value="${percent} %" x="750" y="100" width="10" height="800"/>
    </XCUIElementTypeApplication>`;
    const sources = [xml([0, 1, 2], 0), xml([2, 4], 50), xml([2, 3, 4], 40), xml([3, 4], 100)];
    let page = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => sources[page]!,
      performActions: async () => { page = Math.min(page + 1, sources.length - 1); },
      releaseActions: async () => {},
    };
    const result = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 12);
    expect(result.coverage).toBe('complete');
    expect(result.tiles.map(tile => tile.ordinal)).toEqual([0, 1, 2, 3, 4]);
  });

  it('does not inspect or scroll the picker when SpringBoard is foregrounded', async () => {
    let gestures = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.apple.springboard' }),
      getPageSource: async () => viewport,
      performActions: async () => { gestures += 1; },
      releaseActions: async () => {},
    };
    const result = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 12);
    expect(result.coverage).toBe('partial');
    expect(result.reason).toContain('no device gesture was sent');
    expect(gestures).toBe(0);
  });

  it('does not tap album controls when SpringBoard is foregrounded', async () => {
    let taps = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.apple.springboard' }),
      $: async () => ({ isDisplayed: async () => true, click: async () => { taps += 1; } }),
    };
    await expect(selectInstagramVideoPicker(driver as never)).rejects.toThrow('no device gesture was sent');
    expect(taps).toBe(0);
  });

  it('blocks clearly when Instagram reports no media in its Reel picker', async () => {
    const emptyState = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeStaticText label="Новое видео Reels" visible="true"/><XCUIElementTypeStaticText label="Нет медиафайлов" visible="false"/></XCUIElementTypeApplication>';
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => emptyState,
      $: async () => ({ isDisplayed: async () => false }),
    };
    await expect(selectInstagramVideoPicker(driver as never)).rejects.toThrow(/reports no media files/u);
    const inventory = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 12);
    expect(inventory).toMatchObject({ coverage: 'partial', tiles: [], reason: expect.stringMatching(/reports no media files/u) });
  });

  it('prioritizes the unresolved draft prompt over hidden picker rows and sends no gesture', async () => {
    const prompt = `<XCUIElementTypeApplication name="Instagram">
      <XCUIElementTypeStaticText label="Новое видео Reels" visible="true"/>
      <XCUIElementTypeCell name="gallery-video-cell-0" label="Миниатюра видео" visible="false"/>
      <XCUIElementTypeStaticText label="Нет медиафайлов" visible="false"/>
      <XCUIElementTypeStaticText label="Вы вышли, не сохранив последний черновик. Продолжить редактирование или создать новый?" visible="true"/>
      <XCUIElementTypeButton label="Продолжить" visible="true"/>
      <XCUIElementTypeButton label="Начать новое видео" visible="true"/>
    </XCUIElementTypeApplication>`;
    let gestures = 0;
    const driver = {
      executeScript: async () => ({ bundleId: 'com.burbn.instagram' }),
      getPageSource: async () => prompt,
      $: async () => ({ isDisplayed: async () => true, click: async () => { gestures += 1; } }),
      performActions: async () => { gestures += 1; },
    };
    await expect(selectInstagramVideoPicker(driver as never)).rejects.toThrow(/unresolved Reel draft prompt/u);
    const inventory = await collectInstagramPickerInventory(driver as never, new AbortController().signal, 12);
    expect(inventory).toMatchObject({ coverage: 'partial', tiles: [], reason: expect.stringMatching(/unresolved Reel draft prompt/u) });
    expect(gestures).toBe(0);
  });
});

describe.each([736, 896])('local New post picker at 414×%i', height => {
  const scope = { kind: 'recent-videos' as const, count: 20 };
  const page = (index: number, album = 'Videos', extra = '') => `
    <XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="${height}">
      <XCUIElementTypeButton name="cancel-button" x="20" y="44" width="44" height="44"/>
      <XCUIElementTypeStaticText label="New post"/>
      <XCUIElementTypeButton name="next-button" visible="true" enabled="true"/>
      <XCUIElementTypeButton name="${album}" x="16" y="116" width="70" height="20"/>
      <XCUIElementTypeCollectionView x="0" y="0" width="414" height="${height}">
        <XCUIElementTypeCell name="gallery-video-cell-${index}" label="Video thumbnail, video duration: 0:25"
          traits="${index === 0 ? 'Selected, Button' : 'Button'}" x="104" y="154" width="102" height="103"/>
        <XCUIElementTypeCell name="gallery-video-cell-${index+1}" label="Video thumbnail, video duration: 0:25"
          x="208" y="154" width="102" height="103"/>
      </XCUIElementTypeCollectionView>${extra}
    </XCUIElementTypeApplication>`;
  function mock(xml: string) {
    return {
      executeScript: vi.fn(async () => ({ bundleId: 'com.burbn.instagram' })),
      getPageSource: vi.fn(async () => xml), pause: vi.fn(), performActions: vi.fn(), releaseActions: vi.fn(),
    };
  }
  it('keeps the unselected newest import in the Reels gallery on iOS 15', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const driver = mock(`<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="${height}">
        <XCUIElementTypeButton name="gallery-close-button" visible="true" x="12" y="32" width="44" height="44"/>
        <XCUIElementTypeButton name="Recents" visible="true" enabled="true" x="16" y="151" width="79" height="20"/>
        <XCUIElementTypeButton name="reels-gallery-selection-next" label="Next" visible="false" enabled="true" x="334" y="${height+16}" width="69" height="43"/>
        <XCUIElementTypeCollectionView x="0" y="76" width="414" height="${height-76}">
          <XCUIElementTypeCell name="gallery-video-cell-0" visible="true" label="Video thumbnail, video duration: 0:27" x="138" y="187" width="138" height="243">
            <XCUIElementTypeOther name="selection-badge-1" visible="true" x="245" y="192" width="26" height="25"/>
          </XCUIElementTypeCell>
        </XCUIElementTypeCollectionView></XCUIElementTypeApplication>`);
      await selectInstagramVideoPicker(driver as never, scope, true);
      const result = await collectVerifiedNewestPickerPrefix(driver as never, new AbortController().signal, scope);
      expect(result.reason).toMatch(/^Verified newest/);
      expect(driver.performActions).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it('keeps the already selected first video in Recents without opening the menu', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const driver = mock(page(0, 'Recents'));
      await selectInstagramVideoPicker(driver as never, scope);
      const result = await collectVerifiedNewestPickerPrefix(driver as never, new AbortController().signal, scope);
      expect(result.reason).toMatch(/^Verified newest/);
      expect(driver.performActions).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it('returns from a restored older grid and verifies the selected first video', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const driver = mock(page(0));
      driver.getPageSource.mockResolvedValueOnce(page(19)).mockResolvedValueOnce(page(19));
      const result = await collectVerifiedNewestPickerPrefix(driver as never, new AbortController().signal, scope);
      expect(result.reason).toMatch(/^Verified newest/);
      expect(result.tiles[0]?.name).toBe('gallery-video-cell-0');
      expect(driver.performActions).toHaveBeenCalledTimes(1);
      const moves = driver.performActions.mock.calls[0]![0][0].actions;
      expect(moves[2].y).toBeGreaterThan(moves[0].y);
      expect(moves[2].y).toBeLessThan(height);
    } finally { vi.unstubAllEnvs(); }
  });
  it('never sends gestures under alerts or accepts a stale grid', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const driver = mock(page(19, 'Videos', '<XCUIElementTypeAlert visible="true"/>'));
      expect((await collectVerifiedNewestPickerPrefix(driver as never, new AbortController().signal, scope)).reason).toContain('dialog');
      expect(driver.performActions).not.toHaveBeenCalled();
      driver.getPageSource.mockResolvedValue(page(19));
      expect((await collectVerifiedNewestPickerPrefix(driver as never, new AbortController().signal, scope)).reason).not.toMatch(/^Verified newest/);
      expect(driver.performActions).toHaveBeenCalledTimes(4);
    } finally { vi.unstubAllEnvs(); }
  });
});
