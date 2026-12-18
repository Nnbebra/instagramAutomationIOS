import { PNG } from 'pngjs';
import { describe, expect, it, vi } from 'vitest';
import { readInstagramGridPost } from './instagram-post-context.js';
import { assertSafeInstagramMediaPause, compatibleInstagramReelHandoffGeometry, compatibleInstagramReplayGeometry, instagramEndCardReplayPoint, captureOpenedInstagramGridVideoEvidence, captureOpenedInstagramPostVisualAnchor, captureOpenedInstagramReelEvidence, findRepeatedInstagramReelCycle, findRepeatedInstagramReelCycleFromMilliseconds, hasSufficientGridVideoFrames, prepareInstagramClipboardMarker, readOpenedInstagramPostId, readOpenedInstagramReelId, resetInstagramReelSamplesOnProgressRegression, INSTAGRAM_REEL_SAMPLING_BOUNDS } from './instagram-wda-reel-link.js';
import { computeImagePHash } from './video-visual-fingerprint.js';

const instagram = 'com.burbn.instagram';
const runner = 'com.himaksim.WebDriverAgentRunner.xctrunner';
const original = Buffer.from('pre-existing clipboard').toString('base64');
const link = Buffer.from('https://www.instagram.com/reel/ABCD1234/?igsh=tag').toString('base64');
const reel = `
  <XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024">
    <XCUIElementTypeCell name="sundial-viewer-video-cell" x="180" y="30" width="410" height="708">
      <XCUIElementTypeOther name="Reel by example." x="180" y="30" width="398" height="708"/>
      <XCUIElementTypeOther name="Video playback: 50%" x="180" y="736" width="398" height="2"/>
      <XCUIElementTypeButton name="send-button"/>
    </XCUIElementTypeCell>
  </XCUIElementTypeApplication>`;
const sheet = '<XCUIElementTypeOther name="PopoverDismissRegion"/><XCUIElementTypeButton name="Copy link" x="20" y="20" width="40" height="40"/>';
const contextualPost = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736">
  <XCUIElementTypeOther name="Post by example" label="Post by example" value="Post by example, taken 2 weeks ago" x="16" y="650" width="190" height="30"/>
  <XCUIElementTypeButton name="send-button" x="361" y="591" width="40" height="48"/>
  <XCUIElementTypeButton name="back-button" label="Back" x="18" y="36" width="40" height="40"/>
</XCUIElementTypeApplication>`;
const landscapePost = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768" visible="true">
  <XCUIElementTypeButton name="Назад" label="Назад" x="74" y="23" width="44" height="44" visible="true" enabled="true"/>
  <XCUIElementTypeStaticText name="Публикации. example" label="Публикации. example" x="459" y="26" width="106" height="38" visible="true"/>
  <XCUIElementTypeCell name="media-cell" x="274" y="50" width="476" height="718" visible="true">
    <XCUIElementTypeButton name="feed-item-header-user-button" label="example" x="326" y="68" width="369" height="18" visible="true"/>
    <XCUIElementTypeButton name="more_options" label="Post options" x="705" y="50" width="45" height="54" visible="true"/>
  </XCUIElementTypeCell>
</XCUIElementTypeApplication>`;

describe('safe contextual video pause', () => {
  it('allows the observed small replay bounds adjustment but rejects a different viewport position', () => {
    const initial = { x: 310.0625, y: 30, width: 403.875, height: 718 };
    expect(compatibleInstagramReplayGeometry(initial, { x: 313, y: 30, width: 398, height: 708 })).toBe(true);
    expect(compatibleInstagramReplayGeometry(initial, { x: 360, y: 30, width: 398, height: 708 })).toBe(false);
  });
  it('recognizes only the observed 20-point contextual-to-Reel top-bar removal', () => {
    const contextual = { x: 315.69, y: 50, width: 392.63, height: 698 };
    expect(compatibleInstagramReelHandoffGeometry(contextual, { x: 313, y: 30, width: 398, height: 708 })).toBe(true);
    expect(compatibleInstagramReelHandoffGeometry(contextual, { x: 313, y: 0, width: 398, height: 708 })).toBe(false);
    expect(compatibleInstagramReelHandoffGeometry(contextual, { x: 360, y: 30, width: 398, height: 708 })).toBe(false);
  });
  it('accepts centered 9:16 inline-to-fullscreen Reel handoff on iPhone 7 Plus (414x736) and 11 Pro Max (414x896)', () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      expect(compatibleInstagramReelHandoffGeometry(
        { x: 31.5, y: 64, width: 351, height: 624 },
        { x: 0, y: 0, width: 414, height: 736 },
      )).toBe(true);
      expect(compatibleInstagramReelHandoffGeometry(
        { x: 6, y: 98, width: 403, height: 716 },
        { x: 0, y: 0, width: 414, height: 896 },
      )).toBe(true);
      // Reject off-center unrelated frame
      expect(compatibleInstagramReelHandoffGeometry(
        { x: 80, y: 64, width: 351, height: 624 },
        { x: 0, y: 0, width: 414, height: 736 },
      )).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('rejects the observed end card before tapping More Reels at the media center', () => {
    const endCard = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="Больше видео Reels" x="412" y="355" width="200" height="44" visible="true" enabled="true"/><XCUIElementTypeButton name="Смотреть снова" x="434" y="421" width="156" height="18" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    expect(() => assertSafeInstagramMediaPause(endCard, 512, 389)).toThrow(/end card/);
    expect(instagramEndCardReplayPoint(endCard, { x: 274, y: 50, width: 476, height: 718 })).toEqual({ x: 512, y: 430 });
    expect(() => instagramEndCardReplayPoint(endCard, { x: 0, y: 0, width: 100, height: 100 })).toThrow(/outside/);
    expect(() => instagramEndCardReplayPoint(endCard.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeButton name="Смотреть снова" x="434" y="421" width="156" height="18" visible="true" enabled="true"/></XCUIElementTypeApplication>'), { x: 274, y: 50, width: 476, height: 718 })).toThrow(/ambiguous/);
    expect(() => assertSafeInstagramMediaPause('<XCUIElementTypeApplication name="Instagram"/>', 512, 389)).not.toThrow();
    expect(() => assertSafeInstagramMediaPause('<XCUIElementTypeButton name="unexpected" x="500" y="380" width="50" height="50" visible="true" enabled="true"/>', 512, 389)).toThrow(/overlaps/);
  });
  it('waits through a transient replay transition and anchors only the restored post', async () => {
    const rect = { x: 100, y: 100, width: 400, height: 600 };
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 768, height: 1024 }, video: rect };
    const endCard = '<XCUIElementTypeButton name="Смотреть снова" x="200" y="420" width="120" height="40" visible="true" enabled="true"/>';
    const png = new PNG({ width: 768, height: 1024 });
    for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
      const i = (y * png.width + x) * 4;
      png.data.fill((x * 11 + y * 17 + (x * y) % 251) % 256, i, i + 3); png.data[i + 3] = 255;
    }
    const screenshot = PNG.sync.write(png).toString('base64');
    let replayed = false; let transitionReads = 0; const taps: Array<{ x: number; y: number }> = [];
    const driver = {
      getPageSource: async () => !replayed ? endCard : transitionReads++ === 0 ? 'transition' : '<post/>',
      execute: async (_command: string, point: { x: number; y: number }) => { taps.push(point); if (taps.length === 1) replayed = true; },
      takeScreenshot: async () => screenshot,
      waitUntil: async (condition: () => Promise<boolean>) => { for (let i = 0; i < 4; i += 1) if (await condition()) return; throw new Error('no replay'); },
    } as unknown as Parameters<typeof captureOpenedInstagramPostVisualAnchor>[0];
    const anchor = await captureOpenedInstagramPostVisualAnchor(driver, xml => xml === 'transition' ? null : post, true);
    expect(anchor.pHash).toMatch(/^[a-f0-9]{16}$/u);
    expect(taps.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 260, y: 440 }, { x: 300, y: 400 }]);
  }, 30_000);
  it('does not pause or accept a different author after replay', async () => {
    const endCard = '<XCUIElementTypeButton name="Смотреть снова" x="200" y="420" width="120" height="40" visible="true" enabled="true"/>';
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 768, height: 1024 }, video: { x: 100, y: 100, width: 400, height: 600 } };
    let replayed = false; let tapCount = 0;
    const driver = {
      getPageSource: async () => replayed ? 'other' : endCard,
      execute: async () => { replayed = true; tapCount += 1; },
      waitUntil: async (condition: () => Promise<boolean>) => { await condition(); },
    } as unknown as Parameters<typeof captureOpenedInstagramPostVisualAnchor>[0];
    await expect(captureOpenedInstagramPostVisualAnchor(driver, xml => xml === 'other' ? { ...post, accountHandle: 'other' } : post, true))
      .rejects.toThrow(/identity or geometry changed after replay/);
    expect(tapCount).toBe(1);
  });
  it.each([736, 896])('resamples a verified inline-to-Reels transition at height %i', async height => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    try {
      const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 414, height },
        video: { x: 6, y: 98, width: 403, height: height - 180 } };
      const player = reel.replace('768', '414').replace('1024', String(height))
        .replaceAll('x="180"', 'x="0"').replaceAll('y="30"', 'y="0"')
        .replaceAll('708', String(height - 83)).replace('y="736"', `y="${height - 85}"`)
        .replace('410', '414').replaceAll('398', '414');
      let opened = false;
      const driver = {
        getPageSource: async () => opened ? player : '<post/>',
        execute: async () => { opened = true; },
        takeScreenshot: async () => '',
      } as unknown as Parameters<typeof captureOpenedInstagramPostVisualAnchor>[0];
      await expect(captureOpenedInstagramPostVisualAnchor(driver, () => post, true))
        .rejects.toThrow(/Inline video opened the verified Reel player/);
    } finally { vi.unstubAllEnvs(); }
  });
  it('hands off to the Reel sampler when replay opens the verified Reel player', async () => {
    const endCard = '<XCUIElementTypeButton name="Смотреть снова" x="200" y="420" width="120" height="40" visible="true" enabled="true"/>';
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 768, height: 1024 }, video: { x: 180, y: 30, width: 398, height: 708 } };
    let replayed = false; let taps = 0;
    const driver = {
      getPageSource: async () => replayed ? reel : endCard,
      execute: async () => { replayed = true; taps += 1; },
      waitUntil: async (condition: () => Promise<boolean>) => { if (!await condition()) throw new Error('no replay'); },
    } as unknown as Parameters<typeof captureOpenedInstagramPostVisualAnchor>[0];
    await expect(captureOpenedInstagramPostVisualAnchor(driver, () => post, true)).rejects.toThrow(/verified Reel player/);
    expect(taps).toBe(1);
  });
  it('hands off an iPad contextual post after its top bar disappears on Reel replay', async () => {
    const endCard = '<XCUIElementTypeButton name="Смотреть снова" x="434" y="421" width="156" height="18" visible="true" enabled="true"/>';
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 1024, height: 768 },
      video: { x: 315.69, y: 50, width: 392.63, height: 698 } };
    const landscapeReel = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeCell name="sundial-viewer-video-cell" x="313" y="30" width="458" height="708">
        <XCUIElementTypeOther name="Reel by example." x="313" y="30" width="398" height="708"/>
        <XCUIElementTypeOther name="Video playback: 50%" x="313" y="736" width="398" height="2"/>
      </XCUIElementTypeCell></XCUIElementTypeApplication>`;
    let replayed = false;
    let taps = 0;
    const driver = {
      getPageSource: async () => replayed ? landscapeReel : endCard,
      execute: async () => { replayed = true; taps += 1; },
      waitUntil: async (condition: () => Promise<boolean>) => { if (!await condition()) throw new Error('no replay'); },
    } as unknown as Parameters<typeof captureOpenedInstagramPostVisualAnchor>[0];
    await expect(captureOpenedInstagramPostVisualAnchor(driver, () => post, true))
      .rejects.toThrow(/verified Reel player/);
    expect(taps).toBe(1);
  });
  it('replays an ended grid video before collecting static end-card frames', async () => {
    const endCard = '<XCUIElementTypeButton name="Больше видео Reels" x="412" y="355" width="200" height="44" visible="true" enabled="true"/><XCUIElementTypeButton name="Смотреть снова" x="434" y="421" width="156" height="18" visible="true" enabled="true"/>';
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 768, height: 1024 }, video: { x: 180, y: 30, width: 398, height: 708 } };
    const abort = new AbortController();
    let replayed = false;
    let taps = 0;
    let screenshots = 0;
    const driver = {
      getPageSource: async () => replayed ? reel : endCard,
      execute: async () => { replayed = true; taps += 1; abort.abort(new Error('stop after verified replay')); },
      waitUntil: async (condition: () => Promise<boolean>) => { if (!await condition()) throw new Error('replay failed'); },
      takeScreenshot: async () => { screenshots += 1; return ''; },
    } as unknown as Parameters<typeof captureOpenedInstagramGridVideoEvidence>[0];
    await expect(captureOpenedInstagramGridVideoEvidence(driver, runner, abort.signal, 'example', () => post))
      .rejects.toThrow(/stop after verified replay/);
    expect(taps).toBe(1);
    expect(screenshots).toBe(0);
  });
});

function fakeDriver(copyReplacesMarker = true, secondLink = link, hasPopoverDismissRegion = true,
  contextualFeedAfterWda = false, changeAuthorAfterShots = Number.POSITIVE_INFINITY,
  restoreSheetAfterClipboard = false, progressStep = 13, initialProgress = 3, pauseWorks = true,
  restoreProfileAfterClipboard = false, boundaryPauseRetry = false) {
  let app = instagram;
  let clipboard = original;
  let sheetVisible = false;
  let copies = 0;
  let percent = initialProgress;
  let shots = 0;
  let clipboardMarkerWritten = false;
  let markerEverWritten = false;
  let restoredSheet = false;
  let paused = false;
  let pausedFrameSeed = 0;
  let pauseRequested = false;
  let pauseCount = 0;
  let firstPauseFrameSeed = 0;
  const clicked: string[] = [];
  const iphoneSheet = '<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="414" height="736"><XCUIElementTypeButton name="Copy link" label="Copy link" x="20" y="20" width="40" height="40" visible="true" enabled="true"/></XCUIElementTypeApplication>';
  const profileShell = '<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="768" height="1024"><XCUIElementTypeButton name="user-switch-title-button" label="example" visible="true" enabled="true"/><XCUIElementTypeButton name="ig_icon_photo_grid_tall_filled_24" label="Grid" visible="true" enabled="true"/></XCUIElementTypeApplication>';
  const driver = {
    execute: async (command: string, options?: { x: number; y: number }) => {
      if (command === 'mobile: tap') {
        if (sheetVisible) {
          if (options?.x === 40 && options?.y === 40) {
            if (copyReplacesMarker) clipboard = copies++ === 0 ? link : secondLink;
          } else {
            expect(options).toEqual(restoredSheet
              ? { x: 207, y: 232, duration: 0.15 }
              : { x: 384, y: 204, duration: 0.15 });
            sheetVisible = false;
          }
        } else {
          expect(options).toEqual({ x: 379, y: 384, duration: 0.15 });
          pauseRequested = true;
          pauseCount += 1;
          paused = pauseWorks ? !paused : false;
          if (paused) {
            if (pauseCount === 1) firstPauseFrameSeed = Math.max(0, shots - 1);
            pausedFrameSeed = boundaryPauseRetry && pauseCount === 1
              ? firstPauseFrameSeed + 50
              : boundaryPauseRetry ? firstPauseFrameSeed : Math.max(0, shots - 1);
            if (boundaryPauseRetry && pauseCount === 1) percent = 3;
          }
        }
      }
    },
    executeScript: async (command: string, args: Record<string, string>[]) => {
      if (command === 'mobile: activeAppInfo') return { bundleId: app };
      if (command === 'mobile: activateApp') {
        app = args[0]!.bundleId!;
        if (restoreSheetAfterClipboard && app === instagram && markerEverWritten && clipboard === original) {
          sheetVisible = true;
          restoredSheet = true;
        }
      }
      if (command === 'mobile: getClipboard') {
        expect(app).toBe(runner);
        return clipboard;
      }
        if (command === 'mobile: setClipboard') {
        expect(app).toBe(runner);
        clipboard = args[0]!.content!;
          clipboardMarkerWritten = clipboard !== original;
          markerEverWritten ||= clipboardMarkerWritten;
      }
    },
    getPageSource: async () => restoreProfileAfterClipboard && app === instagram && markerEverWritten && clipboard === original
      ? profileShell
      : sheetVisible
      ? (restoredSheet
        ? '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="Copy link" label="Copy link" visible="true" enabled="true"/><XCUIElementTypeButton name="Button" label="Dismiss" x="190" y="231" width="34" height="2" visible="true" enabled="true"/></XCUIElementTypeApplication>'
        : hasPopoverDismissRegion ? sheet : iphoneSheet)
      : contextualFeedAfterWda && app === instagram && clipboardMarkerWritten
        ? contextualPost
        : reel.replace('50%', `${percent}%`).replace('Reel by example.', shots >= changeAuthorAfterShots ? 'Reel by another.' : 'Reel by example.'),
    $: async (selector: string) => ({
      isDisplayed: async () => true,
      click: async () => {
        expect(app).toBe(instagram);
        clicked.push(selector);
        if (selector.includes('send-button')) sheetVisible = true;
        if (selector.includes('Copy link') && copyReplacesMarker) clipboard = copies++ === 0 ? link : secondLink;
      },
    }),
    waitUntil: async (condition: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (await condition()) return;
      }
      throw new Error('Condition not satisfied');
    },
    performActions: async () => { if (hasPopoverDismissRegion) sheetVisible = false; },
    releaseActions: async () => {},
    takeScreenshot: async () => {
      const png = new PNG({ width: 384, height: 512 });
      const frameSeed = paused ? pausedFrameSeed : shots;
      for (let y = 0; y < png.height; y += 1) {
        for (let x = 0; x < png.width; x += 1) {
          const offset = (y * png.width + x) * 4;
          png.data.fill((x * (4 + frameSeed) + y * (19 - frameSeed) + frameSeed * 7) % 256, offset, offset + 3);
          png.data[offset + 3] = 255;
        }
      }
      shots += 1;
      if (!paused && !(pauseRequested && !pauseWorks)) percent = percent >= 100 ? 3 : Math.min(100, percent + progressStep);
      vi.advanceTimersByTime(1300);
      return PNG.sync.write(png).toString('base64');
    },
  } as unknown as Parameters<typeof readOpenedInstagramReelId>[0];
  return { driver, clicked, state: () => ({ app, clipboard, sheetVisible }), pauseCount: () => pauseCount };
}

describe('WDA Reel link acquisition', () => {
  it('keeps standard sampling unchanged and bounds the trusted physical stream to four minutes', () => {
    expect(INSTAGRAM_REEL_SAMPLING_BOUNDS.standard).toEqual({ playbackBudgetMs: 120_000, maxBurstFrames: 144 });
    expect(INSTAGRAM_REEL_SAMPLING_BOUNDS.trustedFrameProvider).toEqual({ playbackBudgetMs: 240_000, maxBurstFrames: 640 });
    expect(INSTAGRAM_REEL_SAMPLING_BOUNDS.trustedFrameProvider.playbackBudgetMs / 1000 * 2.5).toBe(600);
  });

  it('accepts a repeated, ordered visual cycle when playback progress resets inaccurately', () => {
    const input = Array.from({ length: 20 }, (_, index) => {
      const scene = index % 10;
      const hash = (BigInt(scene + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn).toString(16).padStart(16, '0');
      return { time: index, frame: { atSeconds: 0, hash, pHash: hash, squarePHash: hash, informative: true } };
    });
    expect(findRepeatedInstagramReelCycle(input)).toMatchObject({
      durationSeconds: 10,
      frames: expect.arrayContaining([expect.objectContaining({ atSeconds: 0 }), expect.objectContaining({ atSeconds: 9 })]),
    });
    expect(findRepeatedInstagramReelCycleFromMilliseconds(input.map(sample => ({ ...sample, time: sample.time * 1000 }))))
      .toMatchObject({ durationSeconds: 10 });
  });

  it('retains an informative phase visible only in the verified repeat cycle', () => {
    const input = Array.from({ length: 20 }, (_, index) => {
      const scene = index % 10;
      const hash = (BigInt(scene + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn).toString(16).padStart(16, '0');
      return { time: index, frame: { atSeconds: 0, hash, pHash: hash, squarePHash: hash, informative: true } };
    }).filter(sample => sample.time !== 4);
    const cycle = findRepeatedInstagramReelCycle(input);
    expect(cycle?.durationSeconds).toBe(10);
    expect(cycle?.frames.some(frame => frame.atSeconds === 4
      && frame.pHash === input.find(sample => sample.time === 14)?.frame.pHash)).toBe(true);
    expect(cycle?.frames.map(frame => frame.atSeconds)).toEqual([...cycle!.frames.map(frame => frame.atSeconds)].sort((a, b) => a - b));
  });

  it('does not treat a non-repeating visual sequence as a complete playback cycle', () => {
    const input = Array.from({ length: 20 }, (_, index) => {
      const hash = (BigInt(index + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn).toString(16).padStart(16, '0');
      return { time: index, frame: { atSeconds: 0, hash, pHash: hash, squarePHash: hash, informative: true } };
    });
    expect(findRepeatedInstagramReelCycle(input)).toBeNull();
  });

  it('discards pre-wrap samples so frames from consecutive Reels cannot form one cycle', () => {
    const frameAt = (scene: number) => {
      const hash = (BigInt(scene + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn).toString(16).padStart(16, '0');
      return { atSeconds: 0, hash, pHash: hash, squarePHash: hash, informative: true };
    };
    const preWrap = Array.from({ length: 10 }, (_, index) => ({ time: index, frame: frameAt(index) }));
    const postWrap = Array.from({ length: 10 }, (_, index) => ({ time: index + 12, frame: frameAt(index) }));
    const progressSamples = [...preWrap];
    const visualSamples = [...preWrap];

    // Without a reset, these observations look like two repetitions of one
    // video even though a playback regression separates different Reels.
    expect(findRepeatedInstagramReelCycle([...preWrap, ...postWrap])).not.toBeNull();
    expect(resetInstagramReelSamplesOnProgressRegression(89, 4, progressSamples, visualSamples)).toBe(true);
    expect(progressSamples).toEqual([]);
    expect(visualSamples).toEqual([]);
    visualSamples.push(...postWrap);
    expect(findRepeatedInstagramReelCycle(visualSamples)).toBeNull();
  });

  it('accepts the same selected post after WDA restores its contextual feed view', async () => {
    const png = new PNG({ width: 1024, height: 768 });
    for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
      const value = (Math.floor(x / 12) * 9 + Math.floor(y / 12) * 7
        + Math.floor(x / 48) * Math.floor(y / 48) * 13) % 256;
      const offset = (y * png.width + x) * 4;
      png.data.fill(value, offset, offset + 3);
      png.data[offset + 3] = 255;
    }
    const screenshot = PNG.sync.write(png).toString('base64');
    const postXml = '<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768"><XCUIElementTypeButton name="send-button" label="Share" visible="true" enabled="true" x="900" y="700" width="50" height="40"/></XCUIElementTypeApplication>';
    const copyXml = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="Copy link" label="Copy link" x="20" y="20" width="40" height="40" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 1024, height: 768 },
      contentRect: { x: 100, y: 100, width: 800, height: 600 } };
    let app = instagram;
    let clipboard = original;
    let copySheet = false;
    const driver = {
      executeScript: async (command: string, args: Record<string, string>[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: app };
        if (command === 'mobile: activateApp') app = args[0]!.bundleId!;
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
      },
      execute: async (command: string, options: { x: number; y: number }) => {
        if (command === 'mobile: tap' && options.x === 40 && options.y === 40) { clipboard = link; copySheet = false; }
      },
      getPageSource: async () => copySheet ? copyXml : postXml,
      takeScreenshot: async () => screenshot,
      $: async (selector: string) => ({
        isDisplayed: async () => true,
        click: async () => {
          if (selector.includes('send-button')) copySheet = true;
          if (selector.includes('Copy link')) { clipboard = link; copySheet = false; }
        },
      }),
      waitUntil: async (condition: () => Promise<boolean>) => {
        for (let attempt = 0; attempt < 20; attempt += 1) if (await condition()) return;
        throw new Error('Condition not satisfied');
      },
    } as unknown as Parameters<typeof readOpenedInstagramPostId>[0];
    const readPost = () => post;
    const visualAnchor = await captureOpenedInstagramPostVisualAnchor(driver, readPost);
    expect(await readOpenedInstagramPostId(driver, runner, new AbortController().signal, readPost, visualAnchor))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(clipboard).toBe(original);
    expect(app).toBe(instagram);
  });

  it('normalizes the same vertical video between the wide contextual cell and narrow Reel player', async () => {
    const png = new PNG({ width: 1024, height: 768 });
    for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
      const value = (Math.floor(x / 12) * 9 + Math.floor(y / 12) * 7
        + Math.floor(x / 48) * Math.floor(y / 48) * 13) % 256;
      const offset = (y * png.width + x) * 4;
      png.data.fill(value, offset, offset + 3);
      png.data[offset + 3] = 255;
    }
    const screenshot = PNG.sync.write(png).toString('base64');
    let app = instagram;
    let returnedFromRunner = false;
    let clipboard = original;
    let copySheet = false;
    const viewport = { x: 0, y: 0, width: 1024, height: 768 };
    const contextual = { accountHandle: 'example', viewport, contentRect: { x: 274, y: 50, width: 476, height: 718 } };
    const player = { accountHandle: 'example', viewport, video: { x: 313, y: 30, width: 398, height: 708 } };
    const postXml = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="send-button" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    const copyXml = '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="Copy link" label="Copy link" x="20" y="20" width="40" height="40" visible="true" enabled="true"/></XCUIElementTypeApplication>';
    const driver = {
      executeScript: async (command: string, args: Record<string, string>[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: app };
        if (command === 'mobile: activateApp') {
          app = args[0]!.bundleId!;
          if (app === runner) returnedFromRunner = true;
        }
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
      },
      getPageSource: async () => copySheet ? copyXml : postXml,
      takeScreenshot: async () => screenshot,
      $: async (selector: string) => ({ isDisplayed: async () => true, click: async () => {
        if (selector.includes('send-button')) copySheet = true;
        if (selector.includes('Copy link')) { clipboard = link; copySheet = false; }
      } }),
      waitUntil: async (condition: () => Promise<boolean>) => {
        for (let attempt = 0; attempt < 20; attempt += 1) if (await condition()) return;
        throw new Error('Condition not satisfied');
      },
      execute: async (command: string, options: { x: number; y: number }) => {
        if (command === 'mobile: tap' && options.x === 40 && options.y === 40) { clipboard = link; copySheet = false; }
      },
    } as unknown as Parameters<typeof readOpenedInstagramPostId>[0];
    const readPost = () => returnedFromRunner ? player : contextual;
    const visualAnchor = await captureOpenedInstagramPostVisualAnchor(driver, readPost);
    expect(await readOpenedInstagramPostId(driver, runner, new AbortController().signal, readPost, visualAnchor))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(clipboard).toBe(original);
  });

  it('rejects another post from the same author when the selected-media visual anchor changes', async () => {
    const makeFrame = (reverse: boolean) => {
      const png = new PNG({ width: 1024, height: 768 });
      for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
        const value = (x * 7 + y * 13 + (x * y) % 251) % 256;
        const offset = (y * png.width + x) * 4;
        png.data.fill(reverse ? 255 - value : value, offset, offset + 3);
        png.data[offset + 3] = 255;
      }
      return PNG.sync.write(png).toString('base64');
    };
    const expectedScreenshot = makeFrame(false);
    const changedScreenshot = makeFrame(true);
    const crop = { x: 196, y: 160, width: 608, height: 396 };
    const size = 396;
    const square = { x: crop.x + 106, y: crop.y, width: size, height: size };
    const visualAnchor = {
      pHash: computeImagePHash(Buffer.from(expectedScreenshot, 'base64'), crop),
      squarePHash: computeImagePHash(Buffer.from(expectedScreenshot, 'base64'), square),
    };
    let app = instagram;
    let clipboard = original;
    const post = { accountHandle: 'example', viewport: { x: 0, y: 0, width: 1024, height: 768 },
      video: { x: 100, y: 100, width: 800, height: 600 } };
    const driver = {
      executeScript: async (command: string, args: Record<string, string>[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: app };
        if (command === 'mobile: activateApp') app = args[0]!.bundleId!;
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
      },
      getPageSource: async () => '<same-author-post/>',
      takeScreenshot: async () => changedScreenshot,
      waitUntil: async (condition: () => Promise<boolean>) => {
        for (let attempt = 0; attempt < 3; attempt += 1) if (await condition()) return;
        throw new Error('visual post identity did not match');
      },
    } as unknown as Parameters<typeof readOpenedInstagramPostId>[0];
    await expect(readOpenedInstagramPostId(driver, runner, new AbortController().signal,
      () => post, visualAnchor)).rejects.toThrow(/visual post identity/);
    expect(app).toBe(instagram);
    expect(clipboard).toBe(original);
  });

  it('reports whether a pre-armed post anchor failed on media after app restore', async () => {
    const makeFrame = (invert: boolean) => {
      const png = new PNG({ width: 1024, height: 768 });
      for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
        const value = (x * 7 + y * 13 + (x * y) % 251) % 256;
        const offset = (y * png.width + x) * 4;
        png.data.fill(invert ? 255 - value : value, offset, offset + 3);
        png.data[offset + 3] = 255;
      }
      return PNG.sync.write(png);
    };
    const expected = makeFrame(false);
    const changed = makeFrame(true);
    const crop = { x: 196, y: 160, width: 608, height: 396 };
    const square = { x: crop.x + 106, y: crop.y, width: 396, height: 396 };
    const visualAnchor = {
      pHash: computeImagePHash(expected, crop),
      squarePHash: computeImagePHash(expected, square),
    };
    let app = instagram;
    let clipboard = Buffer.from('fresh-marker').toString('base64');
    const driver = {
      executeScript: async (command: string, args: Record<string, string>[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: app };
        if (command === 'mobile: activateApp') app = args[0]!.bundleId!;
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
      },
      getPageSource: async () => '<same-author-post/>',
      takeScreenshot: async () => changed.toString('base64'),
      waitUntil: async (condition: () => Promise<boolean>) => {
        for (let attempt = 0; attempt < 5; attempt += 1) if (await condition()) return;
        throw new Error('Condition not satisfied');
      },
    } as unknown as Parameters<typeof readOpenedInstagramPostId>[0];
    await expect(readOpenedInstagramPostId(driver, runner, new AbortController().signal,
      () => ({ accountHandle: 'example', viewport: { x: 0, y: 0, width: 1024, height: 768 },
        video: { x: 100, y: 100, width: 800, height: 600 } }), visualAnchor,
      { previous: original, marker: Buffer.from('fresh-marker').toString('base64'), restored: false }))
      .rejects.toThrow(/media screenshot did not match the selected-post visual anchor/);
    expect(clipboard).toBe(original);
    expect(app).toBe(instagram);
  });

  it('accepts a newly copied shortcode and restores the preceding clipboard', async () => {
    const { driver, clicked, state } = fakeDriver();
    expect(await readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(clicked.map(selector => selector.split('name == ').at(-1))).toEqual(['"send-button"']);
    expect(state()).toEqual({ app: instagram, clipboard: original, sheetVisible: false });
  });

  it('uses a pre-armed clipboard marker for a profile tile and restores the prior clipboard', async () => {
    const { driver, clicked, state } = fakeDriver();
    const marker = await prepareInstagramClipboardMarker(driver, runner);
    expect(state()).toEqual({ app: instagram, clipboard: marker.marker, sheetVisible: false });
    expect(await readOpenedInstagramReelId(driver, runner, new AbortController().signal, undefined, marker))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(clicked.map(selector => selector.split('name == ').at(-1))).toEqual(['"send-button"']);
    expect(state()).toEqual({ app: instagram, clipboard: original, sheetVisible: false });
  });

  it.each([4, 3])('checks the exact runner state %s when local WDA reports SpringBoard', async runnerState => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const localRunner = 'com.iphone11local.wda.xctrunner';
    let app = instagram;
    let clipboard = original;
    const driver = {
      executeScript: vi.fn(async (command: string, args: Record<string, string>[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: app === localRunner ? 'com.apple.springboard' : app };
        if (command === 'mobile: activateApp') app = args[0]!.bundleId!;
        if (command === 'mobile: isLocked') return false;
        if (command === 'mobile: queryAppState') return args[0]!.bundleId === localRunner ? runnerState : 0;
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
      }),
      waitUntil: async (condition: () => Promise<boolean>) => {
        if (!(await condition())) throw new Error('Foreground condition not satisfied');
      },
    };
    try {
      const prepared = prepareInstagramClipboardMarker(driver as unknown as Parameters<typeof prepareInstagramClipboardMarker>[0], localRunner);
      if (runnerState === 4) {
        const marker = await prepared;
        expect(marker.previous).toBe(original);
        expect(clipboard).toBe(marker.marker);
        expect(app).toBe(instagram);
      } else {
        await expect(prepared).rejects.toThrow(/target state 3; locked false/);
        expect(clipboard).toBe(original);
      }
    } finally { vi.unstubAllEnvs(); }
  });
  it('does not treat a static contextual video cover as temporal frame evidence', async () => {
    const xml = `<XCUIElementTypeApplication name="Instagram" x="0" y="0" width="1024" height="768">
      <XCUIElementTypeCell name="media-cell" x="274" y="50" width="476" height="718" visible="true" />
      <XCUIElementTypeButton name="feed-item-header-user-button" label="example" x="326" y="68" width="369" height="18" visible="true" />
      <XCUIElementTypeButton name="send-button" x="705" y="710" width="45" height="54" visible="true" />
    </XCUIElementTypeApplication>`;
    const png = new PNG({ width: 1024, height: 768 });
    png.data.fill(110);
    const staticScreenshot = PNG.sync.write(png);
    const driver = {
      getPageSource: async () => xml,
      takeScreenshot: async () => staticScreenshot.toString('base64'),
    } as unknown as Parameters<typeof captureOpenedInstagramGridVideoEvidence>[0];
    await expect(captureOpenedInstagramGridVideoEvidence(driver, runner, new AbortController().signal,
      'example', value => readInstagramGridPost(value)))
      .rejects.toThrow('three distinct informative frames');
  }, 30_000);
  it('requires three informative, distinct frames in increasing temporal order for contextual video evidence', () => {
    const frames = [0, 1, 2].map(index => ({ atSeconds: index, hash: '0123456789abcdef',
      pHash: `000000000000000${index}`, squarePHash: `111111111111111${index}`, informative: true }));
    expect(hasSufficientGridVideoFrames(frames)).toBe(true);
    expect(hasSufficientGridVideoFrames([frames[0]!, frames[0]!, frames[2]!])).toBe(false);
    expect(hasSufficientGridVideoFrames([frames[0]!, frames[2]!, frames[1]!])).toBe(false);
    expect(hasSufficientGridVideoFrames([frames[0]!, frames[1]!])).toBe(false);
  });

  it('reads a canonical ID from a verified iPad landscape post options menu', async () => {
    let app = instagram;
    let clipboard = original;
    let menuVisible = false;
    const clicked: string[] = [];
    const driver = {
      executeScript: async (command: string, args: Record<string, string>[]) => {
        if (command === 'mobile: activeAppInfo') return { bundleId: app };
        if (command === 'mobile: activateApp') app = args[0]!.bundleId!;
        if (command === 'mobile: getClipboard') return clipboard;
        if (command === 'mobile: setClipboard') clipboard = args[0]!.content!;
      },
      getPageSource: async () => menuVisible
        ? '<XCUIElementTypeApplication name="Instagram"><XCUIElementTypeButton name="Copy link" label="Copy link" x="20" y="20" width="40" height="40" visible="true" enabled="true"/></XCUIElementTypeApplication>'
        : landscapePost,
      $: async (selector: string) => ({
        isDisplayed: async () => true,
        click: async () => {
          clicked.push(selector);
          if (selector.includes('more_options')) menuVisible = true;
          if (selector.includes('Copy link')) { clipboard = link; menuVisible = false; }
        },
      }),
      execute: async (command: string, options: { x: number; y: number }) => {
        if (command === 'mobile: tap' && options.x === 40 && options.y === 40) { clipboard = link; menuVisible = false; }
      },
      waitUntil: async (condition: () => Promise<boolean>) => {
        for (let attempt = 0; attempt < 20; attempt += 1) if (await condition()) return;
        throw new Error('Condition not satisfied');
      },
    } as unknown as Parameters<typeof readOpenedInstagramReelId>[0];
    expect(await readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(clicked.some(selector => selector.includes('more_options'))).toBe(true);
    expect(clipboard).toBe(original);
    expect(clipboard).toBe(original);
    expect(app).toBe(instagram);
  });

  it('dismisses the native iPhone copy sheet through the dimmed backdrop only', async () => {
    const { driver, clicked, state } = fakeDriver(true, link, false);
    expect(await readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(clicked.map(selector => selector.split('name == ').at(-1))).toEqual(['"send-button"']);
    expect(state()).toEqual({ app: instagram, clipboard: original, sheetVisible: false });
  });

  it('dismisses the observed Copy link sheet when iOS restores it after clipboard access', async () => {
    const { driver, state } = fakeDriver(true, link, false, false, Number.POSITIVE_INFINITY, true);
    expect(await readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(state()).toEqual({ app: instagram, clipboard: original, sheetVisible: false });
  });

  it('keeps canonical Reel ID extraction bound when iOS restores the same post in contextual-feed view', async () => {
    const { driver, state } = fakeDriver(true, link, false, true);
    expect(await readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(state()).toEqual({ app: instagram, clipboard: original, sheetVisible: false });
  });

  it('rejects an unchanged marker even if the old clipboard already had a link', async () => {
    const { driver, state } = fakeDriver(false);
    await driver.executeScript('mobile: activateApp', [{ bundleId: runner }]);
    await driver.executeScript('mobile: setClipboard', [{ content: link }]);
    await driver.executeScript('mobile: activateApp', [{ bundleId: instagram }]);
    await expect(readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .rejects.toThrow(/fresh marker/);
    expect(state()).toEqual({ app: instagram, clipboard: link, sheetVisible: false });
  });

  it('returns ordered frame times after a canonical link from the sampled Reel is verified', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const { driver } = fakeDriver();
      const evidence = await captureOpenedInstagramReelEvidence(driver, runner, new AbortController().signal);
      expect(evidence.postId).toBe('ABCD1234');
      expect(evidence.durationSeconds!).toBeCloseTo(10);
      expect(evidence.frames).toHaveLength(7);
      expect(evidence.frames.map(frame => frame.atSeconds)).toEqual([0.95, 2.25, 3.55, 4.85, 6.15, 7.45, 8.75]);

      const { driver: changed } = fakeDriver(true, link, true, false, 5);
      await expect(captureOpenedInstagramReelEvidence(changed, runner, new AbortController().signal))
        .rejects.toThrow(/author changed during sampling/);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('keeps a copied ID bound to the verified post when iOS returns to its profile shell', async () => {
    const { driver, state } = fakeDriver(true, link, true, false, Number.POSITIVE_INFINITY, false, 13, 3, true, true);
    await expect(readOpenedInstagramReelId(driver, runner, new AbortController().signal))
      .resolves.toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
    expect(state()).toEqual({ app: instagram, clipboard: original, sheetVisible: false });
  });

  it('keeps useful short-Reel evidence when live snapshots advance by more than 18 percent', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const { driver } = fakeDriver(true, link, true, false, Number.POSITIVE_INFINITY, false, 20, 10);
      const evidence = await captureOpenedInstagramReelEvidence(driver, runner, new AbortController().signal);
      expect(evidence.frames.length).toBeGreaterThanOrEqual(5);
      expect(evidence.frames.at(-1)!.atSeconds / evidence.durationSeconds!).toBeGreaterThanOrEqual(0.85);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a stale progress label when video frames keep changing after the pause tap', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const { driver } = fakeDriver(true, link, true, false, Number.POSITIVE_INFINITY, false, 13, 3, false);
      await expect(captureOpenedInstagramReelEvidence(driver, runner, new AbortController().signal, 30_000))
        .rejects.toThrow(/Could not confirm the selected Reel paused/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a wrap-boundary pause once on the same player and binds the mid-cycle frame', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const { driver, pauseCount } = fakeDriver(true, link, true, false, Number.POSITIVE_INFINITY,
        false, 13, 3, true, false, true);
      const evidence = await captureOpenedInstagramReelEvidence(driver, runner, new AbortController().signal);
      expect(evidence.postId).toBe('ABCD1234');
      expect(evidence.frames.length).toBeGreaterThanOrEqual(5);
      expect(pauseCount()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('retries an empty local clipboard once after confirming WDA foreground and flags a visible paste prompt', async () => {
    const prevLocal = process.env.LOCAL_IPHONE_EDITION;
    process.env.LOCAL_IPHONE_EDITION = '1';
    try {
      const makeLocalDriver = (mode: 'recover-on-retry' | 'paste-prompt' | 'plain-empty') => {
        let app = instagram;
        let clipboard = original;
        let sheetOpen = false;
        let postCopyReads = 0;
        let markerWritten = false;
        let runnerActivations = 0;
        const localReel = reel.replace('<XCUIElementTypeButton name="send-button"/>', '<XCUIElementTypeButton name="send-button" x="361" y="591" width="40" height="48" visible="true" enabled="true"/>');
        const promptXml = '<XCUIElementTypeApplication name="SpringBoard"><XCUIElementTypeAlert visible="true"><XCUIElementTypeStaticText label="WebDriverAgentRunner would like to paste from Instagram" visible="true"/><XCUIElementTypeButton label="Allow Paste" visible="true"/></XCUIElementTypeAlert></XCUIElementTypeApplication>';
        return {
          state: () => ({ app, clipboard }),
          driver: {
            execute: async (command: string, options?: { x: number; y: number }) => {
              if (command === 'mobile: tap') {
                if (!sheetOpen && options?.x === 381 && options?.y === 615) {
                  sheetOpen = true;
                } else if (sheetOpen && options?.x === 40 && options?.y === 40) {
                  clipboard = link;
                  sheetOpen = false;
                }
              }
            },
            executeScript: async (command: string, args: Array<{ bundleId?: string; content?: string; contentType?: string }>) => {
              if (command === 'mobile: activeAppInfo') {
                if (app === runner && mode === 'recover-on-retry' && postCopyReads === 1) return { bundleId: 'com.apple.springboard' };
                return { bundleId: app };
              }
              if (command === 'mobile: queryAppState') return 4;
              if (command === 'mobile: isLocked') return false;
              if (command === 'mobile: activateApp') {
                app = args[0]!.bundleId!;
                if (app === runner) runnerActivations += 1;
              }
              if (command === 'mobile: getClipboard') {
                if (markerWritten && runnerActivations >= 2) {
                  postCopyReads += 1;
                  if (mode === 'recover-on-retry') return postCopyReads <= 2 ? '' : args[0]?.contentType === 'url' ? link : '';
                  return '';
                }
                return clipboard;
              }
              if (command === 'mobile: setClipboard') {
                clipboard = args[0]!.content!;
                markerWritten = clipboard !== original;
              }
            },
            getPageSource: async () => (app !== instagram && mode === 'paste-prompt') ? promptXml : (sheetOpen ? sheet : localReel),
            $: async () => ({ isDisplayed: async () => true, click: async () => { sheetOpen = true; } }),
            waitUntil: async (cond: () => Promise<boolean>) => {
              for (let i = 0; i < 6; i += 1) if (await cond()) return;
              throw new Error('waitUntil timed out');
            },
          } as unknown as Parameters<typeof readOpenedInstagramReelId>[0],
        };
      };

      const recovered = makeLocalDriver('recover-on-retry');
      const wait = vi.spyOn(recovered.driver, 'waitUntil');
      await expect(readOpenedInstagramReelId(recovered.driver, runner, new AbortController().signal))
        .resolves.toEqual({ postId: 'ABCD1234', accountHandle: 'example' });
      expect(recovered.state()).toEqual({ app: instagram, clipboard: original });
      expect(wait.mock.calls.some(([, options]) => options?.timeout === 35_000
        && options.timeoutMsg?.includes('after copying its link'))).toBe(true);

      const prompted = makeLocalDriver('paste-prompt');
      await expect(readOpenedInstagramReelId(prompted.driver, runner, new AbortController().signal))
        .rejects.toThrow(/Paste from Other Apps permission prompt/);
      expect(prompted.state().app).toBe(instagram);

      const plainEmpty = makeLocalDriver('plain-empty');
      await expect(readOpenedInstagramReelId(plainEmpty.driver, runner, new AbortController().signal))
        .rejects.toThrow(/\(empty clipboard\)/);
    } finally {
      if (prevLocal === undefined) delete process.env.LOCAL_IPHONE_EDITION;
      else process.env.LOCAL_IPHONE_EDITION = prevLocal;
    }
  });
});
