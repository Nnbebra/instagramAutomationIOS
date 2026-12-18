import { describe, expect, it, vi } from 'vitest';
import {
  classifyPublicationScenarioFailure,
  ensureMediaSeederInstalled,
  isShareAuthorized,
  isLatestImportedFixtureSelection,
  isVerifiedLocalImportedSelection,
  requireFreshInstagramInventoryRunId,
  shouldSeedPublishVideo,
  shouldRefreshLocalInstagramForVerifiedFixture,
  classifyPublicationDuplicateVerdict,
  isVerifiedLocalDraftDiscardPrompt,
  isGalleryVideoCandidateCell,
  planLocalPreviewRetryTileOrdinals,
  findFastPublishControl,
  findStickerCenterInXml,
  normalizeProfileIdFromLabel,
  parseOutlineStateFromXml,
  parseTextSizeSliderFromXml,
  runMediaPublishScenario,
  shouldRethrowRecoverablePublicationError,
} from './media-publish.js';

describe('Instagram picker video candidate filtering', () => {
  it('tries only later visible video tiles with a matching duration after a preview mismatch', () => {
    const tile = (ordinal: number, kind: 'video' | 'photo', durationSeconds: number | null, fullyVisible = true) => ({
      ordinal, kind, durationSeconds, fullyVisible, selectable: true, name: `gallery-${kind}-cell-${ordinal}`,
      label: 'Video thumbnail', creationDay: null, x: ordinal * 100, y: 0, width: 100, height: 180,
      identityOutcome: kind === 'video' ? { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const }
        : { verdict: 'not-applicable' as const, reason: 'photo-tile' as const },
    });
    expect(planLocalPreviewRetryTileOrdinals([
      tile(0, 'video', 8), tile(1, 'video', 8), tile(2, 'photo', 8), tile(3, 'video', 25),
      tile(4, 'video', 8.2, false), tile(5, 'video', 8.4),
    ], 0, 8)).toEqual([1, 5]);
    expect(planLocalPreviewRetryTileOrdinals([tile(1, 'video', null)], 0, 8)).toEqual([]);
  });
  it('does not rank photo tiles by visual similarity, including mixed-grid photo ordinals', () => {
    expect(isGalleryVideoCandidateCell('gallery-photo-cell-12', 'Photo, 2026-11-13 12:27')).toBe(false);
    expect(isGalleryVideoCandidateCell('gallery-photo-cell-244', 'Фото, длительность неизвестна')).toBe(false);
    expect(isGalleryVideoCandidateCell('gallery-video-cell-13', 'Thumbnail, 0:27')).toBe(true);
    expect(isGalleryVideoCandidateCell('cell-13', 'Миниатюра видео, длительность видео: 0:27')).toBe(true);
    expect(isGalleryVideoCandidateCell('cell-13', 'Photo from video game, date 12:27')).toBe(false);
  });
});

describe('local publication fixture draft recovery', () => {
  const prompt = `<XCUIElementTypeStaticText name="Start again?" label="Start again?" visible="true"/><XCUIElementTypeStaticText name="If you go back now, you will lose this draft." label="If you go back now, you will lose this draft." visible="true"/><XCUIElementTypeButton name="camera-discard-draft" label="Start again" visible="true"/>`;

  it('accepts only the visible, explicit Start again confirmation for the current draft', () => {
    expect(isVerifiedLocalDraftDiscardPrompt(prompt)).toBe(true);
    expect(isVerifiedLocalDraftDiscardPrompt(prompt.replace('visible="true"/><XCUIElementTypeButton', 'visible="false"/><XCUIElementTypeButton'))).toBe(false);
    expect(isVerifiedLocalDraftDiscardPrompt(prompt.replaceAll('If you go back now, you will lose this draft.', 'If you go back now, save your work.'))).toBe(false);
    expect(isVerifiedLocalDraftDiscardPrompt(prompt.replace('camera-discard-draft', 'camera-save-draft').replace('Start again" visible', 'Save draft" visible'))).toBe(false);
  });
});

describe('fast XML publish control lookup', () => {
  it('finds one visible target directly from the cached XML index', () => {
    const xml = '<XCUIElementTypeButton name="Next" label="Далее" visible="true" enabled="true" x="300" y="10" width="80" height="40"/><XCUIElementTypeButton name="Next" label="Далее" visible="false" x="0" y="0" width="80" height="40"/>';
    expect(findFastPublishControl(xml, ['Далее'])).toMatchObject({ name: 'Next', centerX: 340, centerY: 30 });
    expect(findFastPublishControl(xml, ['share-sheet-share-button'])).toBeNull();
  });
});

describe('publication scenario outcome classification', () => {
  it('accepts the exact imported fixture selected alone as newest video before the editor', () => {
    const proven = {
      localEdition: true,
      localFixture: true,
      importedInThisAttempt: true,
      photosAssetMatchesImport: true,
      selectedPickerTileOrdinal: 0,
      soleSelectedPickerTileOrdinal: 0,
      editorOpened: true,
    };
    expect(isLatestImportedFixtureSelection(proven)).toBe(true);
    expect(isLatestImportedFixtureSelection({ ...proven, importedInThisAttempt: false })).toBe(false);
    expect(isLatestImportedFixtureSelection({ ...proven, photosAssetMatchesImport: false })).toBe(false);
    expect(isLatestImportedFixtureSelection({ ...proven, selectedPickerTileOrdinal: 1 })).toBe(false);
    expect(isLatestImportedFixtureSelection({ ...proven, soleSelectedPickerTileOrdinal: 1 })).toBe(false);
    expect(isLatestImportedFixtureSelection({ ...proven, editorOpened: false })).toBe(false);
  });

  it('accepts any freshly imported local video when SHA-256, sole ordinal 0, and editor are verified', () => {
    const proven = {
      localEdition: true,
      importedInThisAttempt: true,
      photosAssetMatchesImport: true,
      selectedPickerTileOrdinal: 0,
      soleSelectedPickerTileOrdinal: 0,
      editorOpened: true,
    };
    expect(isVerifiedLocalImportedSelection(proven)).toBe(true);
    expect(isVerifiedLocalImportedSelection({ ...proven, localEdition: false })).toBe(false);
    expect(isVerifiedLocalImportedSelection({ ...proven, importedInThisAttempt: false })).toBe(false);
    expect(isVerifiedLocalImportedSelection({ ...proven, photosAssetMatchesImport: false })).toBe(false);
    expect(isVerifiedLocalImportedSelection({ ...proven, selectedPickerTileOrdinal: 2 })).toBe(false);
    expect(isVerifiedLocalImportedSelection({ ...proven, soleSelectedPickerTileOrdinal: null })).toBe(false);
    expect(isVerifiedLocalImportedSelection({ ...proven, editorOpened: false })).toBe(false);
  });

  it('refreshes Instagram for an addressed local test fixture before reading picker order', () => {
    expect(shouldRefreshLocalInstagramForVerifiedFixture({ localEdition: true, localFixture: true, photosAssetAddressed: true })).toBe(true);
    expect(shouldRefreshLocalInstagramForVerifiedFixture({ localEdition: true, localFixture: true, photosAssetAddressed: false })).toBe(false);
    expect(shouldRefreshLocalInstagramForVerifiedFixture({ localEdition: true, localFixture: false, photosAssetAddressed: true })).toBe(false);
    expect(shouldRefreshLocalInstagramForVerifiedFixture({ localEdition: false, localFixture: true, photosAssetAddressed: true })).toBe(false);
  });
  it('auto-imports a local queue video only when the exact Photos asset is absent', () => {
    expect(shouldSeedPublishVideo({ localEdition: true, useExistingPhotoLibraryMedia: true, photosMatch: 'different' })).toBe(true);
    expect(shouldSeedPublishVideo({ localEdition: true, useExistingPhotoLibraryMedia: true, photosMatch: 'unavailable' })).toBe(true);
    expect(shouldSeedPublishVideo({ localEdition: true, useExistingPhotoLibraryMedia: false, photosMatch: 'match' })).toBe(false);
    expect(shouldSeedPublishVideo({ localEdition: false, useExistingPhotoLibraryMedia: true, photosMatch: 'different' })).toBe(false);
    expect(shouldSeedPublishVideo({ localEdition: false, useExistingPhotoLibraryMedia: false, photosMatch: 'match' })).toBe(true);
  });
  it('requires a fresh Instagram inventory ID from the same run and account before Share', () => {
    expect(() => requireFreshInstagramInventoryRunId({ runId: 'current-run' }, 'profile'))
      .toThrow(/current run is bound to @profile/);
    expect(() => requireFreshInstagramInventoryRunId({
      runId: 'current-run',
      freshRuns: { profile: { runId: 'older-run', inventoryRunId: 'complete-but-stale' } },
    }, '@profile')).toThrow(/current run is bound to @profile/);
    expect(requireFreshInstagramInventoryRunId({
      runId: 'current-run',
      freshRuns: { profile: { runId: 'current-run', inventoryRunId: 'current-inventory' } },
    }, 'profile')).toBe('current-inventory');
  });

  it('blocks the direct publication scenario before any Share click when its complete snapshot is from an older run', async () => {
    const click = vi.fn();
    const result = await runMediaPublishScenario({
      driver: { $: async () => ({ isDisplayed: async () => false, click }) },
      config: { operationMode: 'warmup-publish', useExistingPhotoLibraryMedia: true,
        photosInventoryScope: { kind: 'full-library' }, enableShareConfirm: true, publishConfirmed: true },
      photosInventory: { coverage: 'complete', authorization: 'authorized', cancelled: false,
        enumerationEvidence: 'stable-revisions-v1', libraryStable: true, fingerprintsComplete: true,
        expectedCount: 0, observedCount: 0, assets: [], scope: { kind: 'full-library' } },
      pickerInventory: { coverage: 'complete', reason: 'verified empty', tiles: [], scope: { kind: 'full-library' } },
      videoVault: {}, targetProfileId: 'profile', runId: 'current-run',
      _freshInstagramInventoryRuns: { profile: { runId: 'previous-run', inventoryRunId: 'old-complete' } },
      signal: new AbortController().signal, random: () => 0.5, log: vi.fn(),
    } as never);
    expect(result).toMatchObject({ status: 'blocked', reason: expect.stringContaining('current run') });
    expect(click).not.toHaveBeenCalled();
  });

  it('blocks a run that failed before an attempt was reserved', () => {
    expect(classifyPublicationScenarioFailure({
      steps: 2,
      error: new Error('Photos preflight is incomplete'),
    })).toEqual({ status: 'blocked', steps: 2, reason: 'Photos preflight is incomplete' });
  });

  it('reports a reserved attempt that failed before Share without releasing it as a publish', () => {
    expect(classifyPublicationScenarioFailure({
      steps: 4,
      attemptId: 'attempt-before-share',
      attemptState: 'failed_before_submit',
      error: new Error('Selected preview did not match'),
    })).toEqual({
      status: 'failed_before_submit', steps: 4, attemptId: 'attempt-before-share',
      reason: 'Selected preview did not match',
    });
  });

  it('preserves unknown after Share even when the transport fails', () => {
    expect(classifyPublicationScenarioFailure({
      steps: 7,
      attemptId: 'attempt-after-share',
      submissionStarted: true,
      attemptState: 'submitted_unknown',
      error: new Error('WDA disconnected after Share'),
    })).toEqual({
      status: 'submitted_unknown', steps: 7, attemptId: 'attempt-after-share',
      reason: 'WDA disconnected after Share',
    });
  });

  it('keeps the verified ledger outcome if a later projection fails', () => {
    expect(classifyPublicationScenarioFailure({
      steps: 8,
      attemptId: 'attempt-published',
      attemptState: 'published_verified',
      publishConfirmed: true,
      error: new Error('Cooldown projection failed'),
    })).toEqual({
      status: 'published_verified', steps: 8, attemptId: 'attempt-published',
      reason: 'Cooldown projection failed',
    });
  });

  it('distinguishes a final content gate from a generic pre-submit failure', () => {
    expect(classifyPublicationScenarioFailure({
      steps: 5,
      attemptId: 'attempt-blocked',
      gateBlocked: true,
      error: new Error('Instagram history became ambiguous'),
    })).toEqual({ status: 'blocked', steps: 5, reason: 'Instagram history became ambiguous' });
  });

  it('returns a typed blocked outcome for an abort before any publication attempt', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runMediaPublishScenario({
      driver: {}, config: {}, runId: 'aborted-before-run', screenshotsDirectory: '',
      signal: controller.signal, random: () => 0.5, log: vi.fn(),
      _vaultSubmissionStarted: true, _publicationAttemptId: 'stale-attempt',
    } as never);
    expect(result).toMatchObject({ status: 'blocked', steps: 0, reason: 'Run stopped by user' });
  });

  it('rethrows a recoverable transport failure only before Share can have landed', () => {
    const transportError = new Error('WebDriverAgent connection reset');
    expect(shouldRethrowRecoverablePublicationError(transportError, false)).toBe(true);
    expect(shouldRethrowRecoverablePublicationError(transportError, true)).toBe(false);
  });
});

describe('final Share authorization', () => {
  it('requires an explicitly enabled Share flag', () => {
    expect(isShareAuthorized({ operationMode: 'warmup-publish', enableShareConfirm: false, publishConfirmed: false })).toBe(false);
    expect(isShareAuthorized({ operationMode: 'warmup-publish', enableShareConfirm: true, publishConfirmed: false })).toBe(true);
    expect(isShareAuthorized({ operationMode: 'warmup-publish', enableShareConfirm: false, publishConfirmed: true })).toBe(true);
    expect(isShareAuthorized({ operationMode: 'pure-warmup', enableShareConfirm: true, publishConfirmed: true })).toBe(false);
  });
});

describe('content duplicate verdict gate', () => {
  it('permits only a clear content-history result to proceed', () => {
    expect(classifyPublicationDuplicateVerdict('clear')).toBe('publish');
    expect(classifyPublicationDuplicateVerdict('duplicate')).toBe('rotate');
    expect(classifyPublicationDuplicateVerdict('unknown')).toBe('block');
  });
});

describe('profile id normalization', () => {
  it('extracts the handle from the Instagram profile header label', () => {
    expect(normalizeProfileIdFromLabel('Профиль (INSTAGRAM), wexblood67')).toBe('wexblood67');
    expect(normalizeProfileIdFromLabel('Профиль (INSTAGRAM), Wexblood007, 12 публикаций')).toBe('wexblood007');
  });

  it('lowercases and trims raw handles', () => {
    expect(normalizeProfileIdFromLabel('  Wexblood6767 ')).toBe('wexblood6767');
  });

  it('returns an empty string for empty input', () => {
    expect(normalizeProfileIdFromLabel('')).toBe('');
  });
});

describe('media seeder preflight', () => {
  it('accepts an installed MediaSeeder app', async () => {
    const driver = {
      executeScript: vi.fn().mockResolvedValue(4),
    };
    await expect(
      ensureMediaSeederInstalled(driver as never, 'com.himaksim.MediaSeeder'),
    ).resolves.toBeUndefined();
  });

  it('throws a clear error when MediaSeeder is not installed', async () => {
    const driver = {
      executeScript: vi.fn().mockResolvedValue(0),
    };
    await expect(
      ensureMediaSeederInstalled(driver as never, 'com.himaksim.MediaSeeder'),
    ).rejects.toThrow(/not installed/i);
  });
});

describe('parseOutlineStateFromXml', () => {
  it('detects inverted white badge when active in partial sheet', () => {
    const xml = `
      <XCUIElementTypeOther>
        <XCUIElementTypeButton type="XCUIElementTypeButton" name="Инвертированный контур, " label="Инвертированный контур, " enabled="true" visible="true" accessible="true" x="310" y="370" width="24" height="24" index="5" traits="Button"/>
      </XCUIElementTypeOther>
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(true);
    expect(res.buttonX).toBe(322);
    expect(res.buttonY).toBe(382);
    expect(res.stateLabel).toContain('Инвертированный контур');
  });

  it('detects default contour (inactive badge) in partial sheet', () => {
    const xml = `
      <XCUIElementTypeOther>
        <XCUIElementTypeButton type="XCUIElementTypeButton" name="Контур по умолчанию, " label="Контур по умолчанию, " enabled="true" visible="true" accessible="true" x="310" y="370" width="24" height="24" index="5" traits="Button"/>
      </XCUIElementTypeOther>
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(false);
    expect(res.buttonX).toBe(322);
    expect(res.buttonY).toBe(382);
    expect(res.stateLabel).toContain('Контур по умолчанию');
  });

  it('prioritizes visible=true contour button over hidden visible=false Выделение текста button', () => {
    const xml = `
      <XCUIElementTypeButton type="XCUIElementTypeButton" value="Инвертировать" name="Выделение текста" label="Выделение текста" enabled="true" visible="false" accessible="true" x="347" y="684" width="51" height="36" index="6" traits="Button"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" name="Инвертированный контур, " label="Инвертированный контур, " enabled="true" visible="true" accessible="true" x="310" y="370" width="24" height="24" index="5" traits="Button"/>
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(true);
    expect(res.buttonX).toBe(322);
    expect(res.buttonY).toBe(382);
  });

  it('detects inverted text highlight in toolbar when active (value=Включено)', () => {
    const xml = `
      <XCUIElementTypeButton type="XCUIElementTypeButton" value="Включено" name="Выделение текста" label="Выделение текста" enabled="true" visible="false" accessible="true" x="347" y="684" width="51" height="36" index="6" traits="Button"/>
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(true);
    expect(res.buttonX).toBe(373);
    expect(res.buttonY).toBe(702);
  });

  it('detects default text highlight (inactive badge) when value=По умолчанию', () => {
    const xml = `
      <XCUIElementTypeButton type="XCUIElementTypeButton" value="По умолчанию" name="Выделение текста" label="Выделение текста" enabled="true" visible="false" accessible="true" x="347" y="684" width="51" height="36" index="6" traits="Button"/>
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(false);
  });

  it('detects inactive text highlight in toolbar when value=Инвертировать (action available)', () => {
    const xml = `
      <XCUIElementTypeButton type="XCUIElementTypeButton" value="Инвертировать" name="Выделение текста" label="Выделение текста" enabled="true" visible="false" accessible="true" x="347" y="684" width="51" height="36" index="6" traits="Button"/>
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(false);
    expect(res.buttonX).toBe(373);
    expect(res.buttonY).toBe(702);
  });

  it('detects English inverted outline label', () => {
    const xml = `
      <XCUIElementTypeButton name="Inverted outline" x="300" y="360" width="30" height="30" />
    `;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(true);
    expect(res.buttonX).toBe(315);
    expect(res.buttonY).toBe(375);
  });

  it('returns not_found when no contour buttons exist', () => {
    const xml = `<XCUIElementTypeStaticText name="Hello" />`;
    const res = parseOutlineStateFromXml(xml);
    expect(res.isActive).toBe(false);
    expect(res.stateLabel).toBe('not_found');
  });
});

describe('findStickerCenterInXml', () => {
  it('locates the center of a placed TextView sticker by its text', () => {
    const xml = `
      <XCUIElementTypeTextView type="XCUIElementTypeTextView" value="Brutal." enabled="true" visible="true" x="88" y="153" width="238" height="95"/>
    `;
    expect(findStickerCenterInXml(xml, 'Brutal.', 414, 736)).toEqual({ x: 207, y: 201, found: true });
  });
});

describe('parseTextSizeSliderFromXml', () => {
  it('parses real slider element and calculates the smaller badge drag coordinates', () => {
    const xml = `
      <XCUIElementTypeOther type="XCUIElementTypeOther" value="30" name="Изменение размера текста" label="Изменение размера текста" enabled="true" visible="true" accessible="true" x="-13" y="215" width="26" height="265" index="1" traits="Adjustable"/>
    `;
    const res = parseTextSizeSliderFromXml(xml, 414, 736);
    expect(res.found).toBe(true);
    expect(res.value).toBe('30');
    expect(res.x).toBe(8); // (-13 + 26/2 = 0 -> clamped to 5..15)
    expect(res.fromY).toBe(289); // 215 + 265 * 0.28
    expect(res.toY).toBe(350);   // 215 + 265 * 0.51
  });

  it('uses the visible English slider at 414x896 and scales the fallback', () => {
    const xml = '<XCUIElementTypeOther name="Text size" visible="false" y="215" height="265"/>' +
      '<XCUIElementTypeOther label="Adjust text size" visible="true" x="-13" y="260" width="26" height="320"/>';
    expect(parseTextSizeSliderFromXml(xml, 414, 896)).toMatchObject({ found: true, x: 8, fromY: 350, toY: 423 });
    expect(parseTextSizeSliderFromXml('', 414, 896)).toMatchObject({ found: false, fromY: 353, toY: 427 });
  });

  it('falls back to calibrated screen ratios when slider is absent from partial XML', () => {
    const xml = `<XCUIElementTypeWindow />`;
    const res = parseTextSizeSliderFromXml(xml, 414, 736);
    expect(res.found).toBe(false);
    expect(res.x).toBe(8);
    expect(res.fromY).toBe(290);
    expect(res.toY).toBe(351);
  });
});




