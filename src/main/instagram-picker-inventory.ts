import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';
import { parseDurationLabelSeconds, parseGalleryLabelDate } from './video-metadata.js';
import type { Driver } from './scenarios/context.js';
import { activeAppInfo, waitForInstagramForeground } from './target-app-activator.js';
import { FULL_PHOTO_LIBRARY_SCOPE, normalizePhotoLibraryScope, type PhotoLibraryInventoryScope } from './device-media-inventory.js';
import type { TimedFrameFingerprint } from './media-identity.js';
import type { PreflightPerformanceMetrics } from './preflight-performance.js';

const INSTAGRAM_BUNDLE_ID = 'com.burbn.instagram';

async function requireInstagramForeground(driver: Driver): Promise<void> {
  if (process.env.LOCAL_IPHONE_EDITION === '1') return waitForInstagramForeground(driver);
  if ((await activeAppInfo(driver)).bundleId !== INSTAGRAM_BUNDLE_ID) {
    throw new Error('Instagram is not foregrounded; no device gesture was sent.');
  }
}

export interface InstagramPickerTile {
  /** Position in the current picker ordering. This is not a Photos asset ID. */
  ordinal: number;
  kind: 'video' | 'photo';
  name: string;
  label: string;
  durationSeconds: number | null;
  creationDay: ReturnType<typeof parseGalleryLabelDate>;
  fullyVisible: boolean;
  selectable?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Structural picker coverage is distinct from content identity. Only a verified editor preview can set a video tile to match. */
  identityOutcome: InstagramPickerTileIdentityOutcome;
}

export type InstagramPickerTileIdentityOutcome =
  | { verdict: 'not-applicable'; reason: 'photo-tile' }
  | { verdict: 'unknown'; reason: 'video-preview-not-collected' }
  | {
      verdict: 'match';
      sourceVideoId: string;
      sourceRevisionSha256: string;
      variantId: string;
      variantSha256: string;
      previewEvidenceId: string;
      matchedFrameCount: number;
      previewFrames: TimedFrameFingerprint[];
    };

export interface InstagramPickerViewport {
  bounds: { x: number; y: number; width: number; height: number };
  tiles: InstagramPickerTile[];
  scrollbar?: { pages: number; percent: number } | null;
  busy?: boolean;
}

export interface InstagramPickerVideoSelectionBadge {
  ordinal: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface InstagramPickerSelectionSnapshot {
  tiles: Array<Pick<InstagramPickerTile, 'ordinal' | 'kind' | 'name' | 'label' | 'durationSeconds'
    | 'fullyVisible' | 'selectable' | 'x' | 'y' | 'width' | 'height'>>;
  badges: InstagramPickerVideoSelectionBadge[];
  selectedVideoOrdinals: number[];
  selectionMode: 'reel-multi-select' | 'post-single-select';
  selectionState: 'empty' | 'selected';
  bounds: { x: number; y: number; width: number; height: number };
  busy: boolean;
}

export interface InstagramPickerCoverage {
  coverage: 'complete' | 'partial';
  reason: string;
  tiles: InstagramPickerTile[];
  scope?: PhotoLibraryInventoryScope;
  /** True when the first video outside a recent-N scope was seen on two overlapping pages. */
  boundaryVerified?: boolean;
  boundaryVideoOrdinal?: number;
  performance?: PreflightPerformanceMetrics;
}

/** On the local iPhone, a fully visible ordinal zero proves the Recents prefix is present. */
export function hasVisiblePickerBeginning(viewport: InstagramPickerViewport): boolean {
  return !viewport.busy && viewport.tiles.filter(tile => tile.ordinal === 0 && tile.fullyVisible).length === 1;
}

/** Link exactly one selected picker video to a candidate only after an editor-preview content match. */
export function linkPickerVideoTileToVerifiedPreview(
  inventory: InstagramPickerCoverage,
  input: {
    ordinal: number;
    sourceVideoId: string;
    sourceRevisionSha256: string;
    variantId: string;
    variantSha256: string;
    previewEvidenceId: string;
    matchedFrameCount: number;
    previewFrames: TimedFrameFingerprint[];
  },
): InstagramPickerCoverage {
  const verifiedImportedPrefix = inventory.coverage === 'partial'
    && inventory.reason === 'Verified newest-media prefix (visible ordinal zero).'
    && input.ordinal === 0
    && inventory.tiles.filter(tile => tile.ordinal === 0 && tile.kind === 'video' && tile.fullyVisible).length === 1;
  if (inventory.coverage !== 'complete' && !verifiedImportedPrefix) throw new Error('Cannot link a picker tile from incomplete coverage.');
  if (!Number.isSafeInteger(input.ordinal) || input.ordinal < 0) throw new Error('Picker identity requires a valid selected ordinal.');
  const previewFrames = Array.isArray(input.previewFrames) ? input.previewFrames : [];
  const previewTimes = new Set<number>();
  const previewHashes = new Set<string>();
  let previousPreviewTime = -1;
  let previewFramesValid = Array.isArray(input.previewFrames);
  for (const frame of previewFrames) {
    if (!frame || typeof frame !== 'object' || !Number.isFinite(frame.atSeconds) || frame.atSeconds < 0
        || frame.atSeconds <= previousPreviewTime || frame.informative !== true
        || typeof frame.hash !== 'string' || !/^[a-f0-9]{16}$/iu.test(frame.hash)
        || [frame.pHash, frame.squarePHash].some(hash => hash !== undefined && !/^[a-f0-9]{16}$/iu.test(hash))) {
      previewFramesValid = false;
      break;
    }
    previousPreviewTime = frame.atSeconds;
    previewTimes.add(frame.atSeconds);
    // The preview matcher can distinguish frames in either perceptual crop
    // even when the frame-wide difference hash stays constant.
    previewHashes.add([frame.hash, frame.pHash ?? '', frame.squarePHash ?? ''].join(':').toLowerCase());
  }
  if (!input.sourceVideoId.trim() || !input.variantId.trim() || !input.previewEvidenceId.trim()
      || !/^[a-f0-9]{64}$/iu.test(input.sourceRevisionSha256)
      || !/^[a-f0-9]{64}$/iu.test(input.variantSha256)
      || !Number.isSafeInteger(input.matchedFrameCount) || input.matchedFrameCount < 4
      || !previewFramesValid || previewFrames.length < input.matchedFrameCount
      || previewTimes.size < input.matchedFrameCount || previewHashes.size < input.matchedFrameCount) {
    throw new Error('Picker identity requires a complete, successful temporal preview proof.');
  }
  const matches = inventory.tiles.filter(tile => tile.ordinal === input.ordinal);
  if (matches.length !== 1) throw new Error('Selected picker ordinal is missing or duplicated.');
  const selected = matches[0]!;
  if (selected.kind !== 'video') throw new Error('Only a video picker tile can be linked to a publication candidate.');
  if (selected.identityOutcome.verdict === 'match') throw new Error('Selected picker tile is already linked to another verified candidate.');
  return {
    ...inventory,
    tiles: inventory.tiles.map(tile => tile.ordinal === input.ordinal ? {
      ...tile,
      identityOutcome: {
        verdict: 'match' as const,
        sourceVideoId: input.sourceVideoId,
        sourceRevisionSha256: input.sourceRevisionSha256.toLowerCase(),
        variantId: input.variantId,
        variantSha256: input.variantSha256.toLowerCase(),
        previewEvidenceId: input.previewEvidenceId,
        matchedFrameCount: input.matchedFrameCount,
        previewFrames: input.previewFrames,
      },
    } : tile),
  };
}

/** Read the newest visible picker page after a confirmed import, without walking the full library. */
function localAlbumHeader(xml: string, scope?: PhotoLibraryInventoryScope) {
  if (process.env.LOCAL_IPHONE_EDITION !== '1' || scope?.kind === 'album') return;
  const nodes = parseXmlNodes(xml).filter(n => n.visible);
  const post = nodes.some(n => n.name === 'cancel-button') && nodes.some(n => n.name === 'next-button')
    && nodes.some(n => /^(?:new post|новая публикация)$/iu.test(n.label || n.name));
  const reels = nodes.filter(n => n.name === 'gallery-close-button').length === 1
    && nodes.some(n => n.type === 'XCUIElementTypeCell' && /^gallery-(?:video|photo)-cell-\d+$/u.test(n.name));
  if ((!post && !reels)
    || nodes.some(n => /^(?:XCUIElementTypeAlert|XCUIElementTypeSheet|XCUIElementTypeKeyboard)$/u.test(n.type)
      || n.name.startsWith('menu-item-') || n.name === 'ig-partial-modal-sheet-view-controller-content')) return;
  const headers = nodes.filter(n => n.type === 'XCUIElementTypeButton' && n.enabled
    && (/^(?:Videos|Видео)$/iu.test(n.name) || (scope?.kind === 'recent-videos' && /^(?:Recents|Недавние)$/iu.test(n.name)))
    && n.height > 0 && n.width > 0);
  return headers.length === 1 ? headers[0] : undefined;
}

// Switching Recents to Videos can restore a previous scroll position while the
// preview remains selected. Only move inside the verified thumbnail grid.
async function restoreLocalPickerStart(driver: Driver, signal: AbortSignal, initial: string,
  scope?: PhotoLibraryInventoryScope, log?: (message: string) => void): Promise<string> {
  let xml = initial;
  for (let attempt = 0; attempt < 5; attempt++) {
    signal.throwIfAborted();
    if (hasUnresolvedInstagramDraftPrompt(xml) || hasEmptyInstagramMediaPicker(xml)) break;
    const header = localAlbumHeader(xml, scope);
    const viewport = readInstagramPickerViewport(xml);
    if (!header) break;
    if (!viewport) {
      if (attempt > 1) break;
      await driver.pause(380);
      signal.throwIfAborted();
      xml = await driver.getPageSource();
      continue;
    }
    const { bounds, tiles } = viewport;
    const zero = tiles.find(t => t.name === 'gallery-video-cell-0' || t.name === 'gallery-photo-cell-0');
    const floor = header.y + header.height;
    const startVisible = zero && zero.fullyVisible && zero.y >= floor && hasVisiblePickerBeginning(viewport);
    if (startVisible && readInstagramPickerSelectionSnapshot(xml)) break;
    if (attempt === 0 || viewport.busy || startVisible) {
      // Let the album switch and its selected-state update settle first.
      await driver.pause(380);
    } else {
      const bottom = bounds.y + bounds.height;
      const anchor = tiles.filter(t => t.fullyVisible && t.y >= floor + 5 && t.y + t.height < bottom - 30)
        .sort((a,b) => a.y - b.y || Math.abs(a.x + a.width / 2 - bounds.width / 2) - Math.abs(b.x + b.width / 2 - bounds.width / 2))[0];
      if (!anchor) break;
      const x = Math.round(anchor.x + anchor.width / 2);
      const from = Math.round(anchor.y + anchor.height / 2);
      const to = Math.round(bottom - bounds.height * 0.09);
      if (to - from < 65) break;
      await requireInstagramForeground(driver);
      signal.throwIfAborted();
      log?.(`[Picker] Возврат к новым видео, первая плитка ${tiles[0]?.name}, жест ${from} → ${to}`);
      await driver.performActions([{ type: 'pointer', id: 'picker-return', parameters: { pointerType: 'touch' }, actions: [
        { type: 'pointerMove', duration: 0, x, y: from }, { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 310, x, y: to }, { type: 'pointerUp', button: 0 },
      ] }]);
      await driver.releaseActions();
      await driver.pause(600);
    }
    signal.throwIfAborted();
    xml = await driver.getPageSource();
  }
  return xml;
}

export async function collectVerifiedNewestPickerPrefix(
  driver: Driver,
  signal: AbortSignal,
  expectedScope?: PhotoLibraryInventoryScope,
  log?: (message: string) => void,
): Promise<InstagramPickerCoverage> {
  signal.throwIfAborted();
  await requireInstagramForeground(driver);
  const initial = await driver.getPageSource();
  const scope = expectedScope ? normalizePhotoLibraryScope(expectedScope) : undefined;
  const xml = await restoreLocalPickerStart(driver, signal, initial, scope, log);
  signal.throwIfAborted();
  if (hasUnresolvedInstagramDraftPrompt(xml)) {
    return { coverage: 'partial', reason: 'Instagram has an unresolved Reel draft prompt.', tiles: [], ...(scope ? { scope } : {}) };
  }
  if (hasEmptyInstagramMediaPicker(xml)) {
    return { coverage: 'partial', reason: EMPTY_PICKER_REASON, tiles: [], ...(scope ? { scope } : {}) };
  }
  const header = localAlbumHeader(xml, scope);
  if (process.env.LOCAL_IPHONE_EDITION === '1' && parseXmlNodes(xml).some(n => n.visible
    && (n.name === 'ig-partial-modal-sheet-view-controller-content' || n.name.startsWith('menu-item-')
      || /^(?:XCUIElementTypeAlert|XCUIElementTypeSheet|XCUIElementTypeKeyboard)$/u.test(n.type)))) {
    return { coverage: 'partial', reason: 'Instagram picker is covered by a dialog.', tiles: [] };
  }
  if (scope && !header && !await isConfiguredPickerScopeVisible(driver, scope)) {
    return { coverage: 'partial', reason: 'Configured Instagram picker scope is not visibly selected.', tiles: [], scope };
  }
  const parsedViewport = readInstagramPickerViewport(xml);
  const localSnapshot = process.env.LOCAL_IPHONE_EDITION === '1' ? readInstagramPickerSelectionSnapshot(xml) : null;
  const viewport = parsedViewport ?? (localSnapshot ? {
    bounds: localSnapshot.bounds,
    tiles: localSnapshot.tiles.map(tile => ({
      ...tile,
      creationDay: parseGalleryLabelDate(tile.label),
      identityOutcome: tile.kind === 'video'
        ? { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const }
        : { verdict: 'not-applicable' as const, reason: 'photo-tile' as const },
    })),
    scrollbar: null,
    busy: localSnapshot.busy,
  } : null);
  const defaultPostVideoIsSelected = localSnapshot?.selectionMode === 'post-single-select'
    && localSnapshot.selectionState === 'selected'
    && localSnapshot.selectedVideoOrdinals.length === 1
    && localSnapshot.selectedVideoOrdinals[0] === 0;
  if (localSnapshot && localSnapshot.selectionState !== 'empty' && !defaultPostVideoIsSelected) {
    return { coverage: 'partial', reason: 'Picker has a selected video; clear the selection before verifying the newest media.', tiles: viewport?.tiles ?? [], ...(scope ? { scope } : {}) };
  }
  const first = viewport?.tiles.find(t => t.ordinal === 0);
  if (!viewport || viewport.busy || !hasVisiblePickerBeginning(viewport)
    || (header && (!localSnapshot || !first || !/^gallery-(?:photo|video)-cell-0$/u.test(first.name)
      || first.y < header.y + header.height))) {
    log?.(`[Picker] Начало не подтверждено: first=${first?.name ?? viewport?.tiles[0]?.name ?? 'none'}, busy=${viewport?.busy}, selection=${localSnapshot?.selectionState ?? 'unknown'}`);
    return { coverage: 'partial', reason: 'Newest picker page is not verified at visible ordinal zero.', tiles: viewport?.tiles ?? [], ...(scope ? { scope } : {}) };
  }
  const firstTile = viewport.tiles.find(tile => tile.ordinal === 0 && tile.fullyVisible);
  if (!firstTile || firstTile.kind !== 'video') {
    return { coverage: 'partial', reason: 'The newly imported video is not the first fully visible picker tile.', tiles: viewport.tiles, ...(scope ? { scope } : {}) };
  }
  return {
    coverage: 'partial',
    reason: 'Verified newest-media prefix (visible ordinal zero).',
    tiles: viewport.tiles,
    ...(scope ? { scope } : {}),
  };
}

/** Instagram can leave a pending Reel draft modal above the picker. Never infer that its buttons are picker controls. */
export function hasUnresolvedInstagramDraftPrompt(xml: string): boolean {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const normalized = (value: string) => value.replace(/&#(?:10|13|x0?[ad]);/giu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase();
  const hasDraftTitle = nodes.some(node => node.type === 'XCUIElementTypeStaticText'
    && (() => {
      const text = normalized(node.label || node.value || node.name);
      return /^(?:продолжить редактирование черновика\?|continue editing (?:your )?draft\?)$/iu.test(text)
        || (/черновик/u.test(text) && /продолжить редактирование/u.test(text) && /создать новый/u.test(text))
        || (/draft/u.test(text) && /continue editing/u.test(text) && /create (?:a )?new|start a new/u.test(text));
    })());
  const hasContinue = nodes.some(node => node.type === 'XCUIElementTypeButton'
    && /^(?:продолжить|continue)$/iu.test(normalized(node.label || node.value || node.name)));
  const hasStartNew = nodes.some(node => node.type === 'XCUIElementTypeButton'
    && /^(?:начать новое видео|start new video)$/iu.test(normalized(node.label || node.value || node.name)));
  return hasDraftTitle && hasContinue && hasStartNew;
}

/** Instagram may show an empty Reels picker when Photos access is missing or its media source failed to load. */
export function hasEmptyInstagramMediaPicker(xml: string): boolean {
  const normalized = (value: string) => value.replace(/\s+/gu, ' ').trim().toLowerCase();
  const nodes = parseXmlNodes(xml);
  const isEmptyLabel = (node: IndexedXmlNode) => /^(?:нет медиафайлов|медиафайлы не найдены|no media files|no media found)$/iu
    .test(normalized(node.label || node.value || node.name));
  const inReelPicker = nodes.some(node => node.visible && node.type === 'XCUIElementTypeStaticText'
    && /^(?:новое видео reels|new reel video)$/iu.test(normalized(node.label || node.value || node.name)));
  const hasGalleryTiles = nodes.some(node => node.type === 'XCUIElementTypeCell'
    && /^gallery-(?:video|photo)-cell-\d+$/u.test(node.name));
  return inReelPicker && !hasGalleryTiles && nodes.some(isEmptyLabel);
}

const EMPTY_PICKER_REASON = 'Instagram Reels picker reports no media files; media access or gallery loading must be resolved before inventory or publication.';

/** Restrict the claimed picker scope to videos and verify the selected filter. */
export async function selectInstagramVideoPicker(
  driver: Driver,
  expectedScope: PhotoLibraryInventoryScope = FULL_PHOTO_LIBRARY_SCOPE,
  freshLocalImport = false,
): Promise<void> {
  await requireInstagramForeground(driver);
  const initialXml = await driver.getPageSource().catch(() => '');
  if (hasUnresolvedInstagramDraftPrompt(initialXml)) {
    throw new Error('Instagram has an unresolved Reel draft prompt. The picker is blocked; preserve the draft and reconcile it before selecting or publishing another video.');
  }
  if (hasEmptyInstagramMediaPicker(initialXml)) throw new Error(EMPTY_PICKER_REASON);
  const scope = normalizePhotoLibraryScope(expectedScope);
  if (scope.kind === 'album' && /^(?:видео|videos|недавние|recents|все фото|all photos)$/iu.test(scope.title)) {
    throw new Error('The selected Photos album title conflicts with an Instagram system filter.');
  }
  const header = localAlbumHeader(initialXml, scope);
  if (header) {
    const first = readInstagramPickerViewport(initialXml)?.tiles.find(tile => tile.ordinal === 0);
    // The Reels gallery on iOS 15 starts with an empty selection. Changing
    // albums here can restore an older scroll position and hide the import.
    if (freshLocalImport && scope.kind === 'recent-videos' && first?.name === 'gallery-video-cell-0'
      && first.fullyVisible && first.y >= header.y + header.height) {
      const snapshot = readInstagramPickerSelectionSnapshot(initialXml);
      if (snapshot && !snapshot.busy && snapshot.selectionState === 'empty'
        && snapshot.tiles[0]?.name === first.name && snapshot.tiles[0].fullyVisible) return;
    }
    // Keep an already selected newest import in Recents instead of changing albums.
    if (/^(?:Videos|Видео)$/iu.test(header.name) || (first?.name === 'gallery-video-cell-0'
      && first.fullyVisible && first.y >= header.y + header.height
      && readInstagramPickerSelectionSnapshot(initialXml)?.selectedVideoOrdinals[0] === 0)) return;
  }
  const selectedNames = scope.kind === 'album' ? [scope.title] : ['Видео', 'Videos'];
  for (const name of selectedNames) {
    if (await (await driver.$(`~${name}`)).isDisplayed().catch(() => false)) return;
  }
  let recent: Awaited<ReturnType<Driver['$']>> | null = null;
  for (const name of ['Недавние', 'Recents']) {
    const candidate = await driver.$(`~${name}`);
    if (await candidate.isDisplayed().catch(() => false)) { recent = candidate; break; }
  }
  // Newer Instagram builds show the selected Recents album without a separate
  // Videos filter. Inventory still classifies every visible cell by media kind.
  if (scope.kind === 'recent-videos' && recent) {
    // The local iPhone's English picker exposes a Videos album. Prefer it so
    // a recent-video audit does not traverse unrelated photos. Older builds
    // can lack it; explicitly reselect Recents rather than guessing.
    if (process.env.LOCAL_IPHONE_EDITION !== '1') return;
    await requireInstagramForeground(driver);
    await recent.click();
    const videoOptions = [];
    for (const name of ['Видео', 'Videos']) {
      for (const option of await driver.$$(`~menu-item-${name}`)) {
        if (await option.isDisplayed().catch(() => false)) videoOptions.push(option);
      }
    }
    if (videoOptions.length > 1) throw new Error('The Instagram Videos filter is ambiguous.');
    if (videoOptions.length === 1) {
      await requireInstagramForeground(driver);
      await videoOptions[0]!.click();
      for (const name of ['Видео', 'Videos']) {
        if (await (await driver.$(`~${name}`)).isDisplayed().catch(() => false)) return;
      }
      throw new Error('The Instagram Videos filter was not confirmed.');
    }
    const recentOptions = [];
    for (const name of ['Недавние', 'Recents']) {
      for (const option of await driver.$$(`~menu-item-${name}`)) {
        if (await option.isDisplayed().catch(() => false)) recentOptions.push(option);
      }
    }
    if (recentOptions.length !== 1) throw new Error('Cannot safely restore the Instagram Recents filter.');
    await requireInstagramForeground(driver);
    await recentOptions[0]!.click();
    if (!await recent.isDisplayed().catch(() => false)) throw new Error('The Instagram Recents filter was not confirmed.');
    return;
  }
  if (!recent) {
    const xml = await driver.getPageSource().catch(() => '');
    if (hasUnresolvedInstagramDraftPrompt(xml)) {
      throw new Error('Instagram has an unresolved Reel draft prompt. The picker is blocked; preserve the draft and reconcile it before selecting or publishing another video.');
    }
    if (hasEmptyInstagramMediaPicker(xml)) throw new Error(EMPTY_PICKER_REASON);
    throw new Error('The Instagram picker album selector is unavailable.');
  }
  await requireInstagramForeground(driver);
  await recent.click();
  const visibleOptions = [];
  for (const name of selectedNames) {
    for (const option of await driver.$$(`~menu-item-${name}`)) {
      if (await option.isDisplayed().catch(() => false)) visibleOptions.push(option);
    }
  }
  if (visibleOptions.length !== 1) throw new Error(`The Instagram picker scope ${selectedNames.join('/')} is unavailable or ambiguous.`);
  await requireInstagramForeground(driver);
  await visibleOptions[0]!.click();
  let confirmed = false;
  for (const name of selectedNames) {
    if (await (await driver.$(`~${name}`)).isDisplayed().catch(() => false)) { confirmed = true; break; }
  }
  if (!confirmed) throw new Error('The Instagram picker scope was not confirmed.');
}

async function isConfiguredPickerScopeVisible(
  driver: Driver,
  scope: PhotoLibraryInventoryScope,
): Promise<boolean> {
  if (scope.kind === 'recent-videos') {
    for (const name of ['Видео', 'Videos', 'Недавние', 'Recents']) {
      if (await (await driver.$(`~${name}`)).isDisplayed().catch(() => false)) return true;
    }
    return false;
  }
  const names = scope.kind === 'album' ? [scope.title] : ['Видео', 'Videos'];
  for (const name of names) {
    if (await (await driver.$(`~${name}`)).isDisplayed().catch(() => false)) return true;
  }
  return false;
}

/** All Photos video assets must be represented exactly once in the selected picker scope. */
export function requireCompleteVideoPicker(
  result: InstagramPickerCoverage,
  expectedVideoCount: number,
  expectedScope: PhotoLibraryInventoryScope = FULL_PHOTO_LIBRARY_SCOPE,
  sourceTotalCount?: number,
): void {
  const scope = normalizePhotoLibraryScope(expectedScope);
  const observedScope = normalizePhotoLibraryScope(result.scope ?? FULL_PHOTO_LIBRARY_SCOPE);
  const scopeMatches = JSON.stringify(scope) === JSON.stringify(observedScope);
  const videoCount = result.tiles.filter(tile => tile.kind === 'video').length;
  const newestTile = result.tiles.find(tile => tile.ordinal === 0);
  const isolatedFixturePrefix = process.env.LOCAL_IPHONE_EDITION === '1'
    && process.env.LOCAL_IPHONE_PUBLICATION_TEST === '1'
    && result.coverage === 'partial'
    && result.reason === 'Verified newest-media prefix (visible ordinal zero).'
    && scopeMatches
    && Number.isSafeInteger(expectedVideoCount) && expectedVideoCount > 0
    && newestTile?.kind === 'video' && newestTile.fullyVisible;
  if (isolatedFixturePrefix) return;
  const expectedPickerCount = scope.kind === 'recent-videos' ? Math.min(scope.count, sourceTotalCount ?? -1) : expectedVideoCount;
  const requiresBoundary = scope.kind === 'recent-videos' && Number.isSafeInteger(sourceTotalCount) && sourceTotalCount! > scope.count;
  const expectedBoundaryOrdinal = scope.kind === 'recent-videos' ? result.tiles.filter(tile => tile.kind === 'video')[scope.count]?.ordinal : undefined;
  const recentBoundaryOkay = scope.kind !== 'recent-videos' || (requiresBoundary
    ? result.boundaryVerified === true && result.boundaryVideoOrdinal === expectedBoundaryOrdinal && videoCount === expectedPickerCount + 1
    : videoCount === expectedPickerCount);
  if (result.coverage !== 'complete' || !Number.isSafeInteger(expectedVideoCount) || expectedVideoCount < 0
    || !scopeMatches || !Number.isSafeInteger(expectedPickerCount) || expectedPickerCount! < 0
    || expectedVideoCount !== expectedPickerCount || !recentBoundaryOkay
    || (scope.kind !== 'recent-videos' && videoCount !== expectedPickerCount)
    || (scope.kind === 'recent-videos' && expectedVideoCount !== Math.min(scope.count, expectedPickerCount!))) {
    throw new Error(`Instagram picker is incomplete for ${scope.kind}: ${result.reason}; ${videoCount}/${expectedPickerCount ?? expectedVideoCount} video tiles.`);
  }
}

/** A publish scenario must not silently treat an omitted startup audit as success. */
export function requireStartupVideoPickerInventory(
  result: InstagramPickerCoverage | null | undefined,
  expectedVideoCount: number,
  expectedScope: PhotoLibraryInventoryScope = FULL_PHOTO_LIBRARY_SCOPE,
  sourceTotalCount?: number,
): InstagramPickerCoverage {
  if (!result) throw new Error('Startup Instagram Videos picker inventory is missing; publication is blocked.');
  requireCompleteVideoPicker(result, expectedVideoCount, expectedScope, sourceTotalCount);
  return result;
}

/**
 * Merge overlapping picker snapshots. Ordinals describe the current ordering
 * only, so any gap, changed label or missing overlap invalidates the pass.
 * A stationary viewport does not establish the end of the picker.
 */
export function mergeInstagramPickerViewports(pages: InstagramPickerViewport[]): InstagramPickerCoverage {
  const seen = new Map<number, InstagramPickerTile>();
  let previous = new Set<number>();
  for (const [index, page] of pages.entries()) {
    const ordinals = new Set(page.tiles.map(tile => tile.ordinal));
    if (!ordinals.size || (index === 0 && !ordinals.has(0))) {
      return { coverage: 'partial', reason: 'The beginning of the picker was not verified.', tiles: [...seen.values()] };
    }
    if (index > 0 && ![...ordinals].some(ordinal => previous.has(ordinal))) {
      return { coverage: 'partial', reason: 'Adjacent picker screens do not overlap.', tiles: [...seen.values()] };
    }
    for (const tile of page.tiles) {
      const prior = seen.get(tile.ordinal);
      if (prior && (prior.kind !== tile.kind || prior.label !== tile.label)) {
        return { coverage: 'partial', reason: 'Picker ordering or metadata changed during enumeration.', tiles: [...seen.values()] };
      }
      if (!prior || (!prior.fullyVisible && tile.fullyVisible) || (!prior.selectable && tile.selectable)) seen.set(tile.ordinal, tile);
    }
    previous = ordinals;
  }
  const tiles = [...seen.values()].sort((a, b) => a.ordinal - b.ordinal);
  if (tiles.some((tile, index) => tile.ordinal !== index)) {
    return { coverage: 'partial', reason: 'Picker enumeration has an ordinal gap.', tiles };
  }
  const before = pages.at(-2);
  const after = pages.at(-1);
  const stableEnd = before && after && !before.busy && !after.busy
    && pages[0]?.scrollbar?.percent === 0
    && before.scrollbar?.percent === 100 && after.scrollbar?.percent === 100
    && before.scrollbar.pages === after.scrollbar.pages
    && pages.every(page => !page.busy && page.scrollbar?.pages === after.scrollbar!.pages)
    && before.tiles.length === after.tiles.length
    && before.tiles.every((tile, index) => {
      const next = after.tiles[index];
      return next && tile.ordinal === next.ordinal && tile.kind === next.kind && tile.label === next.label
        && tile.x === next.x && tile.y === next.y && tile.width === next.width && tile.height === next.height;
    });
  if (stableEnd && tiles.every(tile => tile.selectable || tile.fullyVisible)) {
    return { coverage: 'complete', reason: 'Overlapping picker screens and a stable end were observed.', tiles };
  }
  return { coverage: 'partial', reason: 'The end of the picker has not been independently verified.', tiles };
}

/** Enumerate the open picker with overlapping screens and bounded gestures. */
export async function collectInstagramPickerInventory(
  driver: Driver,
  signal: AbortSignal,
  maxPages = 500,
  onProgress?: (progress: {
    pages: number; tiles: number; videos: number; percent: number | null; notFullyVisible: number;
    recentVideosUnsafeOrdinals?: number[]; recentBoundaryOverlapsLatestPages?: boolean; recentBoundarySelectable?: boolean;
    unsafeTileOrdinals?: number[]; unsafeVideoOrdinals?: number[]; unsafePhotoOrdinals?: number[];
  }) => void,
  expectedScope?: PhotoLibraryInventoryScope,
): Promise<InstagramPickerCoverage> {
  const scope = expectedScope ? normalizePhotoLibraryScope(expectedScope) : undefined;
  const initialXml = await driver.getPageSource().catch(() => '');
  if (hasUnresolvedInstagramDraftPrompt(initialXml)) {
    return { coverage: 'partial', reason: 'Instagram has an unresolved Reel draft prompt; preserve the draft and resume inventory after the prompt is resolved.', tiles: [], ...(scope ? { scope } : {}) };
  }
  if (hasEmptyInstagramMediaPicker(initialXml)) {
    return { coverage: 'partial', reason: EMPTY_PICKER_REASON, tiles: [], ...(scope ? { scope } : {}) };
  }
  if (scope && !await isConfiguredPickerScopeVisible(driver, scope)) {
    return { coverage: 'partial', reason: 'Configured Instagram picker scope is not visibly selected.', tiles: [], scope };
  }
  try {
    await requireInstagramForeground(driver);
  } catch (error) {
    return { coverage: 'partial', reason: error instanceof Error ? error.message : String(error), tiles: [], ...(scope ? { scope } : {}) };
  }
  if (process.env.LOCAL_IPHONE_EDITION === '1' && process.env.LOCAL_IPHONE_PUBLICATION_TEST === '1') {
    return collectVerifiedNewestPickerPrefix(driver, signal, expectedScope);
  }
  // Instagram restores the gallery's previous scroll offset when the Reel
  // picker is reopened. Establish the newest-media boundary before counting
  // any ordinals; otherwise a recent-video audit can silently start halfway
  // through the picker and either miss recent assets or scan the whole tail.
  let startViewport = readInstagramPickerViewport(initialXml);
  if (!startViewport) return { coverage: 'partial', reason: 'Picker viewport is unavailable before establishing its start.', tiles: [], ...(scope ? { scope } : {}) };
  const allowVisibleBeginning = process.env.LOCAL_IPHONE_EDITION === '1' && scope?.kind === 'recent-videos';
  if (allowVisibleBeginning && !startViewport.scrollbar && !hasVisiblePickerBeginning(startViewport)) {
    let previousSignature = '';
    let unchanged = 0;
    for (let attempt = 0; attempt < 40 && !hasVisiblePickerBeginning(startViewport); attempt += 1) {
      signal.throwIfAborted();
      await requireInstagramForeground(driver);
      const { bounds } = startViewport;
      const x = bounds.x + Math.floor(bounds.width / 2);
      // Start inside the grid: a downward drag from the picker header can
      // dismiss the whole sheet instead of scrolling its contents.
      const y = bounds.y + Math.floor(bounds.height * 0.4);
      await driver.performActions([{ type: 'pointer', id: 'picker-return-to-visible-start', parameters: { pointerType: 'touch' }, actions: [
        { type: 'pointerMove', duration: 0, x, y }, { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 500, x, y: bounds.y + Math.floor(bounds.height * 0.8) }, { type: 'pointerUp', button: 0 },
      ] }]);
      await driver.releaseActions();
      await new Promise(resolve => setTimeout(resolve, 600));
      const xml = await driver.getPageSource();
      if (hasUnresolvedInstagramDraftPrompt(xml) || hasEmptyInstagramMediaPicker(xml) || !await isConfiguredPickerScopeVisible(driver, scope)) {
        return { coverage: 'partial', reason: 'Picker changed while establishing its beginning.', tiles: [], scope };
      }
      const next = readInstagramPickerViewport(xml);
      if (!next || next.busy) return { coverage: 'partial', reason: 'Picker beginning is unavailable or loading.', tiles: [], scope };
      const signature = next.tiles.map(tile => `${tile.ordinal}:${tile.y}`).join(',');
      unchanged = signature === previousSignature ? unchanged + 1 : 0;
      previousSignature = signature;
      startViewport = next;
      if (unchanged >= 2) break;
    }
  }
  const visibleBeginningVerified = allowVisibleBeginning && !startViewport.scrollbar && hasVisiblePickerBeginning(startViewport);
  if (startViewport.scrollbar?.percent !== 0 && !visibleBeginningVerified) {
    if (!startViewport.scrollbar) {
      return { coverage: 'partial', reason: 'Picker start cannot be verified because its scroll position is unavailable.', tiles: [], ...(scope ? { scope } : {}) };
    }
    let unchangedAtTop = 0;
    for (let attempt = 0; startViewport.scrollbar?.percent !== 0 && attempt < 40; attempt += 1) {
      const currentScrollbar = startViewport.scrollbar;
      if (!currentScrollbar) {
        return { coverage: 'partial', reason: 'Picker start cannot be verified because its scroll position is unavailable.', tiles: [], ...(scope ? { scope } : {}) };
      }
      signal.throwIfAborted();
      try { await requireInstagramForeground(driver); } catch (error) {
        return { coverage: 'partial', reason: error instanceof Error ? error.message : String(error), tiles: [], ...(scope ? { scope } : {}) };
      }
      const { bounds } = startViewport;
      const x = bounds.x + Math.floor(bounds.width / 2);
      // The picker percentage increases as the finger swipes upward. To return
      // from an older/restored position to the newest items, swipe the finger
      // down and require the percentage to decrease on the next snapshot.
      const startY = bounds.y + Math.floor(bounds.height * 0.1);
      const endY = bounds.y + Math.floor(bounds.height * 0.9);
      await driver.performActions([{ type: 'pointer', id: 'picker-return-to-start',
        parameters: { pointerType: 'touch' }, actions: [
          { type: 'pointerMove', duration: 0, x, y: startY }, { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 80, x, y: endY }, { type: 'pointerUp', button: 0 },
        ] }]);
      await driver.releaseActions();
      await new Promise(resolve => setTimeout(resolve, 500));
      const xml = await driver.getPageSource();
      if (hasUnresolvedInstagramDraftPrompt(xml)) {
        return { coverage: 'partial', reason: 'Instagram has an unresolved Reel draft prompt; preserve the draft and resume inventory after the prompt is resolved.', tiles: [], ...(scope ? { scope } : {}) };
      }
      if (hasEmptyInstagramMediaPicker(xml)) {
        return { coverage: 'partial', reason: EMPTY_PICKER_REASON, tiles: [], ...(scope ? { scope } : {}) };
      }
      if (scope && !await isConfiguredPickerScopeVisible(driver, scope)) {
        return { coverage: 'partial', reason: 'Configured Instagram picker scope changed while establishing its start.', tiles: [], scope };
      }
      const nextViewport = readInstagramPickerViewport(xml);
      if (!nextViewport?.scrollbar) {
        return { coverage: 'partial', reason: 'Picker start could not be verified after scrolling.', tiles: [], ...(scope ? { scope } : {}) };
      }
      if (nextViewport.scrollbar.percent > currentScrollbar.percent) {
        return { coverage: 'partial', reason: 'Picker moved away from its newest-media boundary while resetting.', tiles: [], ...(scope ? { scope } : {}) };
      }
      unchangedAtTop = nextViewport.scrollbar.percent === currentScrollbar.percent ? unchangedAtTop + 1 : 0;
      startViewport = nextViewport;
      if (unchangedAtTop >= 2 && nextViewport.scrollbar.percent !== 0) {
        return { coverage: 'partial', reason: 'Picker did not return to its newest-media boundary.', tiles: [], ...(scope ? { scope } : {}) };
      }
    }
    if (startViewport.scrollbar?.percent !== 0) {
      return { coverage: 'partial', reason: 'Picker start is not confirmed at 0%; inventory gestures were not started.', tiles: [], ...(scope ? { scope } : {}) };
    }
  }
  const pages: InstagramPickerViewport[] = [];
  let missingOrdinal = -1;
  let backtrackAttempts = 0;
  if (!Number.isSafeInteger(maxPages) || maxPages < 2) {
    return { coverage: 'partial', reason: 'Invalid picker page budget.', tiles: [] };
  }
  for (let index = 0; index < maxPages; index += 1) {
    signal.throwIfAborted();
    try {
      await requireInstagramForeground(driver);
    } catch (error) {
      return { ...mergeInstagramPickerViewports(pages), coverage: 'partial',
        reason: error instanceof Error ? error.message : String(error) };
    }
    const xml = await driver.getPageSource();
    if (hasUnresolvedInstagramDraftPrompt(xml)) {
      return { coverage: 'partial', reason: 'Instagram has an unresolved Reel draft prompt; preserve the draft and resume inventory after the prompt is resolved.', tiles: [], ...(scope ? { scope } : {}) };
    }
    if (hasEmptyInstagramMediaPicker(xml)) {
      return { coverage: 'partial', reason: EMPTY_PICKER_REASON, tiles: [], ...(scope ? { scope } : {}) };
    }
    const page = readInstagramPickerViewport(xml);
    signal.throwIfAborted();
    if (!page) return { ...mergeInstagramPickerViewports(pages), coverage: 'partial', reason: 'Picker viewport is unavailable.' };
    pages.push(page);
    const result = mergeInstagramPickerViewports(pages);
    const mergedVideos = result.tiles.filter(tile => tile.kind === 'video');
    const diagnosticRecentVideos = scope?.kind === 'recent-videos' ? mergedVideos.slice(0, scope.count + 1) : [];
    const diagnosticBoundary = scope?.kind === 'recent-videos' ? mergedVideos[scope.count] : undefined;
    const previousDiagnosticBoundary = diagnosticBoundary && pages.at(-2)?.tiles.find(tile => tile.ordinal === diagnosticBoundary.ordinal);
    const currentDiagnosticBoundary = diagnosticBoundary && pages.at(-1)?.tiles.find(tile => tile.ordinal === diagnosticBoundary.ordinal);
    onProgress?.({ pages: pages.length, tiles: result.tiles.length, videos: mergedVideos.length, percent: page.scrollbar?.percent ?? null,
      notFullyVisible: result.tiles.filter(tile => !tile.fullyVisible && !tile.selectable).length,
      unsafeTileOrdinals: result.tiles.filter(tile => !tile.fullyVisible && !tile.selectable).map(tile => tile.ordinal),
      unsafeVideoOrdinals: result.tiles.filter(tile => tile.kind === 'video' && !tile.fullyVisible && !tile.selectable).map(tile => tile.ordinal),
      unsafePhotoOrdinals: result.tiles.filter(tile => tile.kind === 'photo' && !tile.fullyVisible && !tile.selectable).map(tile => tile.ordinal),
      ...(scope?.kind === 'recent-videos' ? {
        recentVideosUnsafeOrdinals: diagnosticRecentVideos.filter(tile => !tile.selectable && !tile.fullyVisible).map(tile => tile.ordinal),
        recentBoundaryOverlapsLatestPages: !!previousDiagnosticBoundary && !!currentDiagnosticBoundary
          && previousDiagnosticBoundary.kind === 'video' && currentDiagnosticBoundary.kind === 'video'
          && previousDiagnosticBoundary.label === currentDiagnosticBoundary.label,
        recentBoundarySelectable: !!currentDiagnosticBoundary?.selectable,
      } : {}),
    });
    if (scope?.kind === 'recent-videos' && result.reason === 'The end of the picker has not been independently verified.'
      && (pages[0]?.scrollbar?.percent === 0 || (visibleBeginningVerified && hasVisiblePickerBeginning(pages[0]!)))) {
      const videos = result.tiles.filter(tile => tile.kind === 'video');
      const boundary = videos[scope.count];
      const previousBoundary = boundary && pages.at(-2)?.tiles.find(tile => tile.ordinal === boundary.ordinal);
      const currentBoundary = boundary && pages.at(-1)?.tiles.find(tile => tile.ordinal === boundary.ordinal);
      if (boundary && previousBoundary && currentBoundary && currentBoundary.selectable
        && previousBoundary.kind === 'video' && currentBoundary.kind === 'video'
        && previousBoundary.label === currentBoundary.label
        && videos.slice(0, scope.count + 1).every(tile => tile.selectable || tile.fullyVisible)) {
        return {
          coverage: 'complete',
          reason: `The first ${scope.count} videos and the next-video boundary were verified on overlapping Instagram picker pages.`,
          tiles: result.tiles.filter(tile => tile.ordinal <= boundary.ordinal),
          scope,
          boundaryVerified: true,
          boundaryVideoOrdinal: boundary.ordinal,
        };
      }
    }
    if (scope?.kind === 'recent-videos' && result.coverage === 'complete' && page.scrollbar?.percent === 100) {
      const previous = pages.at(-2);
      const stableOrderedEnd = previous?.scrollbar?.percent === 100 && previous.tiles.length === page.tiles.length
        && page.tiles.every((tile, tileIndex) => {
          const prior = previous.tiles[tileIndex];
          return prior && tile.ordinal === prior.ordinal && tile.kind === prior.kind && tile.label === prior.label
            && tile.x === prior.x && tile.y === prior.y && tile.width === prior.width && tile.height === prior.height;
        }) && pages[0]?.scrollbar?.percent === 0
        && pages.every(snapshot => !snapshot.busy && snapshot.scrollbar?.pages === page.scrollbar?.pages);
      const videos = result.tiles.filter(tile => tile.kind === 'video');
      const boundary = videos[scope.count];
      const prefixWithBoundary = videos.slice(0, scope.count + 1);
      if (stableOrderedEnd && boundary && prefixWithBoundary.length === scope.count + 1
        && prefixWithBoundary.every(tile => tile.selectable || tile.fullyVisible)) {
        return {
          coverage: 'complete',
          reason: `The full ordered picker and stable end verified the first ${scope.count} videos and the next-video boundary after adjacent-page overlap was skipped.`,
          tiles: result.tiles.filter(tile => tile.ordinal <= boundary.ordinal),
          scope,
          boundaryVerified: true,
          boundaryVideoOrdinal: boundary.ordinal,
        };
      }
    }
    if (result.coverage === 'complete') {
      if (scope && !await isConfiguredPickerScopeVisible(driver, scope)) {
        return { ...result, coverage: 'partial', reason: 'Instagram picker scope changed during enumeration.', scope };
      }
      return { ...result, scope };
    }
    if (result.reason === 'Picker enumeration has an ordinal gap.') {
      const gap = result.tiles.findIndex((tile, position) => tile.ordinal !== position);
      if (gap < 0) return result;
      if (gap !== missingOrdinal) { missingOrdinal = gap; backtrackAttempts = 0; }
      if (++backtrackAttempts > 8) return { ...result, reason: `Picker ordinal ${gap} remained unavailable after bounded backtracking.` };
      const { bounds } = page;
      const height = Math.min(...page.tiles.map(tile => tile.height));
      const distance = Math.min(Math.floor(height * 0.5), Math.floor(bounds.height * 0.25));
      if (distance < 20) return result;
      const x = bounds.x + Math.floor(bounds.width / 2);
      const y = bounds.y + Math.floor(bounds.height * 0.45);
      signal.throwIfAborted();
      try { await requireInstagramForeground(driver); } catch {
        return { ...result, coverage: 'partial', reason: 'Instagram picker lost foreground before backtracking; no device gesture was sent.' };
      }
      await driver.performActions([{ type: 'pointer', id: 'picker-inventory-backtrack',
        parameters: { pointerType: 'touch' }, actions: [
          { type: 'pointerMove', duration: 0, x, y }, { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 550, x, y: y + distance }, { type: 'pointerUp', button: 0 },
        ] }]);
      await driver.releaseActions();
      await new Promise(resolve => setTimeout(resolve, 600));
      continue;
    }
    missingOrdinal = -1;
    backtrackAttempts = 0;
    if (!result.reason.includes('end of the picker')) return result;
    if (page.busy) return { ...result, reason: 'Picker is still loading.' };
    if (page.scrollbar?.percent === 100) {
      const previous = pages.at(-2);
      if (previous?.scrollbar?.percent === 100 && previous.tiles.length === page.tiles.length
        && page.tiles.every((tile, tileIndex) => {
          const prior = previous.tiles[tileIndex];
          return prior && tile.ordinal === prior.ordinal && tile.kind === prior.kind && tile.label === prior.label
            && tile.x === prior.x && tile.y === prior.y && tile.width === prior.width && tile.height === prior.height;
        })) {
        const stableOrderedEnd = pages[0]?.scrollbar?.percent === 0
          && pages.every(snapshot => !snapshot.busy && snapshot.scrollbar?.pages === page.scrollbar?.pages);
        if (stableOrderedEnd && scope?.kind === 'recent-videos') {
          // A fast iOS fling can skip the boundary tile between adjacent
          // snapshots even though the complete ordinal sequence is recovered
          // by the end of a stable, gap-free traversal. In that case accept
          // only the explicitly scoped recent prefix, and only if every
          // scoped video plus the next-video boundary was safely observed.
          const videos = result.tiles.filter(tile => tile.kind === 'video');
          const prefixWithBoundary = videos.slice(0, scope.count + 1);
          const boundary = prefixWithBoundary[scope.count];
          if (boundary && prefixWithBoundary.length === scope.count + 1
            && prefixWithBoundary.every(tile => tile.selectable || tile.fullyVisible)) {
            return {
              coverage: 'complete',
              reason: `The full ordered picker and stable end verified the first ${scope.count} videos and the next-video boundary after adjacent-page overlap was skipped.`,
              tiles: result.tiles.filter(tile => tile.ordinal <= boundary.ordinal),
              scope,
              boundaryVerified: true,
              boundaryVideoOrdinal: boundary.ordinal,
            };
          }
        }
        return { ...result, reason: `Picker end was observed but ${result.tiles.filter(tile => !tile.fullyVisible && !tile.selectable).length} tiles could not be selected safely.` };
      }
      await new Promise(resolve => setTimeout(resolve, 750));
      continue;
    }
    const previous = pages.at(-2);
    if (previous && page.tiles.length === previous.tiles.length && page.tiles.every((tile, index) => {
      const prior = previous.tiles[index];
      return prior && tile.ordinal === prior.ordinal && tile.x === prior.x && tile.y === prior.y;
    })) {
      return { ...result, reason: 'Picker did not advance and its end is unverified.' };
    }
    const { bounds } = page;
    const height = Math.min(...page.tiles.map(tile => tile.height));
    // Keep a substantial overlap so each tile has a chance to be observed
    // fully/selectably on a later frame. Near-one-tile drags repeatedly left
    // the same rows clipped at both viewport edges on the physical iPad.
    const distance = Math.min(Math.floor(height * 0.65), Math.floor(bounds.height * 0.35));
    if (distance < 20) return { ...result, reason: 'No safe overlapping picker scroll region.' };
    const x = bounds.x + Math.floor(bounds.width / 2);
    const y = bounds.y + Math.floor(bounds.height * 0.7);
    signal.throwIfAborted();
    try { await requireInstagramForeground(driver); } catch {
      return { ...result, coverage: 'partial', reason: 'Instagram picker lost foreground before scrolling; no device gesture was sent.' };
    }
    await driver.performActions([{ type: 'pointer', id: 'picker-inventory',
      parameters: { pointerType: 'touch' }, actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 750, x, y: y - distance },
        { type: 'pointerUp', button: 0 },
      ] }]);
    await driver.releaseActions();
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  return { ...mergeInstagramPickerViewports(pages), coverage: 'partial', reason: 'Picker page budget exhausted.' };
}

/** Read only the Instagram Reel picker. Camera, drafts and tools are not media tiles. */
export function readInstagramPickerViewport(xml: string): InstagramPickerViewport | null {
  const standard = readInstagramPickerCollectionViewport(xml);
  if (standard || process.env.LOCAL_IPHONE_EDITION !== '1') return standard;
  const snapshot = readInstagramPickerSelectionSnapshot(xml);
  if (!snapshot) return null;
  return {
    bounds: snapshot.bounds,
    tiles: snapshot.tiles.map(tile => ({
      ...tile,
      creationDay: parseGalleryLabelDate(tile.label),
      identityOutcome: tile.kind === 'video'
        ? { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const }
        : { verdict: 'not-applicable' as const, reason: 'photo-tile' as const },
    })),
    scrollbar: null,
    busy: snapshot.busy,
  };
}

function readInstagramPickerCollectionViewport(xml: string): InstagramPickerViewport | null {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const apps = nodes.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  const close = nodes.filter(node => node.type === 'XCUIElementTypeButton'
    && (node.name === 'gallery-close-button' || (process.env.LOCAL_IPHONE_EDITION === '1' && node.name === 'cancel-button')));
  if (apps.length !== 1 || close.length !== 1 || nodes.some(node => node.type === 'XCUIElementTypeAlert')) return null;
  const tiles = nodes.flatMap(node => {
    if (node.type !== 'XCUIElementTypeCell' || node.width <= 0 || node.height <= 0) return [];
    const match = /^gallery-(video|photo)-cell-(\d+)$/u.exec(node.name);
    const ordinal = Number(match?.[2]);
    if (!match || !Number.isSafeInteger(ordinal)) return [];
    return [{ node, ordinal, kind: match[1] as InstagramPickerTile['kind'] }];
  });
  if (!tiles.length) return null;
  const app = apps[0]!;
  const grids = nodes.filter(node => node.type === 'XCUIElementTypeCollectionView'
    && tiles.every(tile => intersects(node, tile.node)));
  if (grids.length !== 1) return null;
  const grid = grids[0]!;
  const left = Math.max(grid.x, app.x);
  const top = Math.max(grid.y, app.y, close[0]!.y + close[0]!.height);
  const right = Math.min(grid.x + grid.width, app.x + app.width);
  const bottom = Math.min(grid.y + grid.height, app.y + app.height);
  if (right <= left || bottom <= top) return null;
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const entries = tiles.filter(({ node }) => intersects(bounds, node)).map(({ node, ordinal, kind }) => ({
    ordinal,
    kind,
    name: node.name,
    label: node.label,
    durationSeconds: kind === 'video' ? parseDurationLabelSeconds(node.label) : null,
    creationDay: parseGalleryLabelDate(node.label),
    fullyVisible: node.enabled && node.x >= left && node.y >= top
      && node.x + node.width <= right && node.y + node.height <= bottom,
    selectable: node.enabled && node.x >= left && node.x + node.width <= right
      && node.y + node.height / 2 >= top && node.y + node.height / 2 <= bottom
      && Math.max(0, Math.min(node.y + node.height, bottom) - Math.max(node.y, top)) >= node.height * 0.9,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    identityOutcome: kind === 'video'
      ? { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const }
      : { verdict: 'not-applicable' as const, reason: 'photo-tile' as const },
  }));
  if (!entries.length || new Set(entries.map(tile => tile.ordinal)).size !== entries.length) return null;
  entries.sort((a, b) => a.ordinal - b.ordinal);
  const scrollbars = nodes.flatMap(node => {
    const name = node.name.replace(/\s+/gu, ' ');
    const value = node.value.replace(/\s+/gu, ' ').trim();
    const match = /^(?:Вертикальная полоса прокрутки|Vertical scroll bar),\s*(\d+)\s*(?:страниц\p{L}*|pages?)$/iu.exec(name);
    const percent = /^(\d{1,3})\s*%$/u.exec(value);
    if (!match || !percent || Number(percent[1]) > 100) return [];
    return [{ pages: Number(match[1]), percent: Number(percent[1]) }];
  });
  scrollbars.sort((a, b) => b.pages - a.pages);
  const scrollbar = scrollbars.length > 0 && scrollbars[0]!.pages > 1
    && (scrollbars.length === 1 || scrollbars[0]!.pages > scrollbars[1]!.pages) ? scrollbars[0]! : null;
  const busy = nodes.some(node => node.type === 'XCUIElementTypeActivityIndicator');
  return { bounds, tiles: entries, scrollbar, busy };
}

/**
 * Read selected video tiles from Instagram's visible numbered selection badges.
 * A null result means the badge could not be tied to exactly one visible video
 * tile, so callers must not toggle anything by guesswork.
 */
export function readSelectedInstagramPickerVideoOrdinals(xml: string): number[] | null {
  const snapshot = readInstagramPickerSelectionSnapshot(xml);
  return snapshot && !snapshot.busy ? snapshot.selectedVideoOrdinals : null;
}

/** Read the visible selection controls so a retry can deselect by badge, not by opening the tile preview. */
export function readSelectedInstagramPickerVideoBadges(xml: string): InstagramPickerVideoSelectionBadge[] | null {
  const snapshot = readInstagramPickerSelectionSnapshot(xml);
  return snapshot && !snapshot.busy ? snapshot.badges : null;
}

/** Read picker tiles and actual numbered selections without relying on iOS 15 cell names. */
export function readInstagramPickerSelectionSnapshot(xml: string): InstagramPickerSelectionSnapshot | null {
  const allNodes = parseXmlNodes(xml);
  const nodes = allNodes.filter(node => node.visible);
  const apps = nodes.filter(node => node.type === 'XCUIElementTypeApplication' && node.name === 'Instagram');
  const closeButtons = nodes.filter(node => node.type === 'XCUIElementTypeButton'
    && (node.name === 'gallery-close-button' || (process.env.LOCAL_IPHONE_EDITION === '1' && node.name === 'cancel-button')));
  if (apps.length !== 1 || closeButtons.length !== 1 || nodes.some(node => node.type === 'XCUIElementTypeAlert')) return null;
  const localPostNextButtons = allNodes.filter(node => node.type === 'XCUIElementTypeButton' && node.name === 'next-button');
  const isLocalPostPicker = process.env.LOCAL_IPHONE_EDITION === '1'
    && closeButtons[0]!.name === 'cancel-button'
    && nodes.some(node => node.type === 'XCUIElementTypeStaticText'
      && /^(?:new post|новая публикация)$/iu.test((node.label || node.value || node.name).trim()))
    && localPostNextButtons.length === 1;
  const app = apps[0]!;
  const close = closeButtons[0]!;
  const left = app.x;
  const right = app.x + app.width;
  const top = Math.max(app.y, close.y + close.height);
  const bottom = app.y + app.height;
  const rawTiles = nodes.flatMap(node => {
    if (node.type !== 'XCUIElementTypeCell' || node.width <= 0 || node.height <= 0) return [];
    const match = /^gallery-(video|photo)-cell-(\d+)$/u.exec(node.name);
    if (!match) return [];
    return [{ node, kind: match[1] as InstagramPickerTile['kind'] }];
  }).filter(({ node }) => node.x < right && node.x + node.width > left
    && node.y < bottom && node.y + node.height > top);
  if (!rawTiles.length) return null;

  // Instagram iOS 15 may expose duplicate/reused `gallery-video-cell-N` names
  // for two cells in the same row. The visible top page is the only supported
  // local retry surface, so derive stable, zero-based ordinals from geometry.
  const minHeight = Math.min(...rawTiles.map(tile => tile.node.height));
  const rowTolerance = Math.max(3, Math.floor(minHeight * 0.08));
  const sortedByRow = [...rawTiles].sort((a, b) => a.node.y - b.node.y || a.node.x - b.node.x);
  const rows: Array<{ top: number; items: typeof sortedByRow }> = [];
  for (const item of sortedByRow) {
    let row = rows.find(candidate => Math.abs(candidate.top - item.node.y) <= rowTolerance);
    if (!row) {
      row = { top: item.node.y, items: [] };
      rows.push(row);
    }
    row.items.push(item);
  }
  rows.sort((a, b) => a.top - b.top);
  const orderedTiles = rows.flatMap(row => row.items.sort((a, b) => a.node.x - b.node.x));
  const selectedCellOrdinals = orderedTiles.flatMap(({ node }, ordinal) =>
    (node.traits ?? '').split(',').some(trait => trait.trim().toLowerCase() === 'selected') ? [ordinal] : []);
  const tiles = orderedTiles.map(({ node, kind }, ordinal) => {
    const visibleHeight = Math.max(0, Math.min(node.y + node.height, bottom) - Math.max(node.y, top));
    const fullyVisible = node.enabled && node.x >= left && node.y >= top
      && node.x + node.width <= right && node.y + node.height <= bottom;
    const selectable = node.enabled && node.x >= left && node.x + node.width <= right
      && node.y + node.height / 2 >= top && node.y + node.height / 2 <= bottom
      && visibleHeight >= node.height * 0.9;
    return {
      ordinal,
      kind,
      name: node.name,
      label: node.label,
      durationSeconds: kind === 'video' ? parseDurationLabelSeconds(node.label) : null,
      fullyVisible,
      selectable,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    };
  });
  const badgeNodes = nodes.filter(node => /^selection-badge-(?:selected-)?\d+$/u.test(node.name));
  const selectionNextButtons = allNodes.filter(node => node.type === 'XCUIElementTypeButton'
    && node.name === (isLocalPostPicker ? 'next-button' : 'reels-gallery-selection-next'));
  if (selectionNextButtons.length !== 1) return null;
  const explicitlySelected = (badge: IndexedXmlNode): boolean => {
    const ownState = `${badge.label} ${badge.value}`.trim();
    if (/^(?:\d{1,2}|selected|выбрано|отмечено)$/iu.test(ownState)
      || /(?:selected|выбрано|отмечено)/iu.test(ownState)) return true;
    return allNodes.some(node => node.visible && node !== badge
      && node.type === 'XCUIElementTypeStaticText'
      && /^\d{1,2}$/u.test((node.label || node.value || node.name).trim())
      && node.centerX >= badge.x && node.centerX <= badge.x + badge.width
      && node.centerY >= badge.y && node.centerY <= badge.y + badge.height);
  };
  const selected: InstagramPickerVideoSelectionBadge[] = [];
  for (const badge of badgeNodes) {
    const candidates = tiles.filter(tile => tile.kind === 'video'
      && badge.centerX >= tile.x && badge.centerX <= tile.x + tile.width
      && badge.centerY >= tile.y && badge.centerY <= tile.y + tile.height);
    if (candidates.length !== 1 || badge.width <= 0 || badge.height <= 0) return null;
    const tile = candidates[0]!;
    if (badge.x < tile.x || badge.y < tile.y || badge.x + badge.width > tile.x + tile.width
      || badge.y + badge.height > tile.y + tile.height) return null;
    if (explicitlySelected(badge)) {
      selected.push({ ordinal: tile.ordinal, x: badge.x, y: badge.y, width: badge.width, height: badge.height,
        centerX: badge.centerX, centerY: badge.centerY });
    }
  }
  if (new Set(selected.map(badge => badge.ordinal)).size !== selected.length) return null;
  const selectionMode = isLocalPostPicker ? 'post-single-select' : 'reel-multi-select';
  let selectionState: InstagramPickerSelectionSnapshot['selectionState'];
  let selectedVideoOrdinals: number[];
  if (isLocalPostPicker) {
    if (selectedCellOrdinals.length > 1 || selectedCellOrdinals.some(ordinal => !tiles[ordinal])) return null;
    const hasOneSelectedCell = selectedCellOrdinals.length === 1;
    const nextEnabled = selectionNextButtons[0]!.visible && selectionNextButtons[0]!.enabled;
    if (hasOneSelectedCell !== nextEnabled || badgeNodes.length > 0 || selected.length > 0) return null;
    selectionState = hasOneSelectedCell ? 'selected' : 'empty';
    selectedVideoOrdinals = selectedCellOrdinals.filter(ordinal => tiles[ordinal]?.kind === 'video');
  } else {
    selectionState = selectionNextButtons[0]!.visible ? 'selected' : 'empty';
    if ((selectionState === 'empty' && selected.length > 0) || (selectionState === 'selected' && selected.length === 0)) return null;
    selectedVideoOrdinals = selected.map(badge => badge.ordinal);
  }
  return {
    tiles,
    badges: selected.sort((a, b) => a.ordinal - b.ordinal),
    selectedVideoOrdinals: selectedVideoOrdinals.sort((a, b) => a - b),
    selectionMode,
    selectionState,
    bounds: { x: left, y: top, width: right - left, height: bottom - top },
    busy: nodes.some(node => node.type === 'XCUIElementTypeActivityIndicator'),
  };
}

type Rect = Pick<IndexedXmlNode, 'x' | 'y' | 'width' | 'height'>;

function intersects(a: Rect, b: Rect): boolean {
  return a.width > 0 && a.height > 0 && b.x < a.x + a.width && b.x + b.width > a.x
    && b.y < a.y + a.height && b.y + b.height > a.y;
}
