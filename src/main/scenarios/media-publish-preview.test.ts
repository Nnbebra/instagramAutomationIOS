import { describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import { estimatePreviewCapturePosition, parseInstagramPreviewPlaybackPosition, planPreviewSampleTimes, verifySelectedPreviewContent } from './media-publish.js';
import type { ScenarioContext } from './context.js';
import { computeImageDHash, computeImagePHash, type VideoVisualFingerprint } from '../video-visual-fingerprint.js';

function patternedFrame(seed: number): Buffer {
  const png = new PNG({ width: 100, height: 100 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const offset = (png.width * y + x) << 2;
      const value = (x * (seed * 3 + 1) + y * (seed * 5 + 3) + ((x >> (seed % 3)) ^ (y >> ((seed + 1) % 3))) * 19) % 256;
      png.data[offset] = value;
      png.data[offset + 1] = (value * 7 + seed * 13) % 256;
      png.data[offset + 2] = (value * 11 + seed * 23) % 256;
      png.data[offset + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe('verifySelectedPreviewContent', () => {
  it('aligns a screenshot to the player clock snapshot rather than the delayed WDA response', () => {
    expect(estimatePreviewCapturePosition(10, 10_500, 10_000, 10_500)).toBe(10.25);
  });

  it('parses elapsed time and rejects stale or unrelated editor counters', () => {
    expect(parseInstagramPreviewPlaybackPosition('<XCUIElementTypeStaticText label="4 секунды из 25 секунд"/>', 25)).toBe(4);
    expect(parseInstagramPreviewPlaybackPosition('<XCUIElementTypeStaticText label="0:09 / 0:25"/>', 25)).toBe(9);
    expect(parseInstagramPreviewPlaybackPosition('<XCUIElementTypeStaticText label="4 секунды из 60 секунд"/>', 25)).toBeNull();
  });

  it('spreads samples through the safe preview window and fails closed when fewer than four remain', () => {
    const timestamps = [1.5625, 4.6875, 7.8125, 10.9375, 14.0625, 17.1875, 20.3125, 23.4375]
      .map(atSeconds => ({ atSeconds, hash: 'a'.repeat(16), informative: true }));
    expect(planPreviewSampleTimes(timestamps, 25, 2, 14.3)).toEqual([4.6875, 7.8125, 10.9375, 14.0625]);
    expect(planPreviewSampleTimes(timestamps, 25, 16, 7.5)).toEqual([17.1875, 20.3125, 23.4375]);
    expect(planPreviewSampleTimes(timestamps, 25, 16, 6.5)).toHaveLength(2);
    const denseTimeline = Array.from({ length: 22 }, (_, index) => ({
      atSeconds: index + 1, hash: `${index.toString(16).padStart(16, '0')}`, informative: true,
    }));
    expect(planPreviewSampleTimes(denseTimeline, 25, 2, 14.3, 6)).toHaveLength(6);
  });


  it('rejects a preview that loops while a frame is being captured', async () => {
    const image = patternedFrame(4);
    const source = {
      durationSeconds: 20,
      width: 0, height: 0, rotationDegrees: null,
      frames: [0.5, 10, 11, 12, 13].map((atSeconds, index) => ({ atSeconds, hash: `0123456789abcde${index.toString(16)}`, informative: true })),
    } as VideoVisualFingerprint;
    const driver = {
      getWindowSize: vi.fn().mockResolvedValue({ width: 100, height: 100 }),
      getPageSource: vi.fn().mockImplementationOnce(async () => {
        await new Promise(resolve => setTimeout(resolve, 1000));
        return '<XCUIElementTypeOther name="story-media-composition-view" x="20" y="10" width="60" height="80" visible="true"/><XCUIElementTypeStaticText label="9 секунд из 20 секунд"/>';
      })
        .mockResolvedValueOnce('<XCUIElementTypeOther name="story-media-composition-view" x="20" y="10" width="60" height="80" visible="true"/><XCUIElementTypeStaticText label="0 секунд из 20 секунд"/>'),
      takeScreenshot: vi.fn(async () => image.toString('base64')),
    };
    const context = { driver, signal: new AbortController().signal } as unknown as ScenarioContext;
    const result = await verifySelectedPreviewContent(context, source);
    expect(result.verdict).toBe('ambiguous');
    expect(result.reason).toContain('looped');
    expect(driver.takeScreenshot).toHaveBeenCalledTimes(1);
  });

  it('refuses preview evidence when screenshot timing is too uncertain', async () => {
    const image = patternedFrame(1);
    const source = {
      durationSeconds: 3,
      width: 0, height: 0, rotationDegrees: null,
      frames: [0.1, 0.3, 0.5, 0.7].map((atSeconds, index) => ({ atSeconds, hash: `0123456789abcde${index.toString(16)}`, informative: true })),
    } as VideoVisualFingerprint;
    const context = {
      driver: {
        getWindowSize: vi.fn(async () => ({ width: 100, height: 100 })),
        takeScreenshot: vi.fn(async () => {
          await new Promise(resolve => setTimeout(resolve, 400));
          return image.toString('base64');
        }),
      },
      signal: new AbortController().signal,
    } as unknown as ScenarioContext;
    const result = await verifySelectedPreviewContent(context, source);
    expect(result.verdict).toBe('ambiguous');
    expect(result.reason).toContain('timing');
  });

  it('retains an ordered match when one of six live samples repeats a frame', async () => {
    const images = Array.from({ length: 8 }, (_, index) => patternedFrame(index + 1));
    const durationSeconds = 3;
    const squareCrop = { x: 17, y: 12, width: 66, height: 66 };
    const source = {
      filePath: 'fixture.mov',
      fileName: 'fixture.mov',
      sha256: 'a'.repeat(64),
      fileSizeBytes: 1,
      durationSeconds,
      durationLabel: '0:03',
      width: 0, height: 0, rotationDegrees: null,
      visualHash: computeImageDHash(images[0]!),
      squareVisualHash: computeImageDHash(images[0]!),
      frames: images.map((image, index) => ({
        atSeconds: durationSeconds * ((index + 0.5) / images.length),
        hash: computeImageDHash(image),
        pHash: computeImagePHash(image),
        squarePHash: computeImagePHash(image, squareCrop),
        informative: true,
      })),
      dominantColors: [],
    } satisfies VideoVisualFingerprint;

    // Model one stale WDA screenshot between otherwise correctly ordered
    // captures. Four samples would make a single repeat exactly the threshold
    // boundary; six let the matcher retain independent positive evidence.
    const previewIndices = [0, 1, 2, 2, 4, 5];
    let frameIndex = 0;
    const driver = {
      getWindowSize: vi.fn().mockResolvedValue({ width: 100, height: 100 }),
      takeScreenshot: vi.fn(async () => images[previewIndices[frameIndex++]!]!.toString('base64')),
    };
    const context = {
      driver,
      signal: new AbortController().signal,
    } as unknown as ScenarioContext;

    // This test requires real sample timing; the shared test delay normally
    // compresses sleeps to 10 ms and would capture all frames at once.
    vi.stubEnv('VITEST', 'false');
    let result: Awaited<ReturnType<typeof verifySelectedPreviewContent>>;
    try { result = await verifySelectedPreviewContent(context, source); }
    finally { vi.unstubAllEnvs(); }

    expect(driver.takeScreenshot).toHaveBeenCalledTimes(6);
    expect(result.verdict, JSON.stringify(result)).toBe('match');
    expect(result.matchedFrameCount).toBeGreaterThanOrEqual(4);
  }, 10_000);

  it('fingerprints only the bounded Instagram video canvas, excluding editor controls', async () => {
    const images = Array.from({ length: 8 }, (_, index) => patternedFrame(index + 31));
    const durationSeconds = 25;
    const squareCrop = { x: 17, y: 12, width: 66, height: 66 };
    const source = {
      filePath: 'canvas-fixture.mov', fileName: 'canvas-fixture.mov', sha256: 'c'.repeat(64),
      fileSizeBytes: 1, durationSeconds, durationLabel: '0:25',
      width: 0, height: 0, rotationDegrees: null,
      visualHash: computeImageDHash(images[0]!), squareVisualHash: computeImageDHash(images[0]!),
      frames: images.map((image, index) => ({
        atSeconds: [1.5, 2.5, 3.5, 4.5, 10, 15, 20, 24][index]!, hash: computeImageDHash(image),
        pHash: computeImagePHash(image), squarePHash: computeImagePHash(image, squareCrop), informative: true,
      })), dominantColors: [],
    } satisfies VideoVisualFingerprint;
    const canvasCrop = { x: 40, y: 20, width: 100, height: 100 };
    const playerStartedAt = Date.now();
    const compositeFrame = (image: Buffer): Buffer => {
      const output = new PNG({ width: 200, height: 200 }); output.data.fill(0);
      const frame = PNG.sync.read(image);
      for (let y = 0; y < 100; y += 1) for (let x = 0; x < 100; x += 1) {
        const from = (y * 100 + x) * 4; const to = ((y + 20) * 200 + x + 40) * 4;
        frame.data.copy(output.data, to, from, from + 4);
      }
      return PNG.sync.write(output);
    };
    expect(computeImagePHash(compositeFrame(images[0]!), canvasCrop)).toBe(computeImagePHash(images[0]!));
    const driver = {
      getWindowSize: vi.fn().mockResolvedValue({ width: 100, height: 100 }),
      getPageSource: vi.fn(async () => {
        const requestStartedAt = Date.now();
        const position = Math.min(24, Math.floor((requestStartedAt - playerStartedAt) / 1000));
        await new Promise(resolve => setTimeout(resolve, 1000));
        return `<XCUIElementTypeOther name="story-media-composition-view" x="20" y="10" width="50" height="50" visible="true"/><XCUIElementTypeStaticText label="${position} секунд из 25 секунд"/>`;
      }),
      takeScreenshot: vi.fn(async () => {
        const position = (Date.now() - playerStartedAt) / 1000;
        const sourceIndex = source.frames.reduce((best, frame, index, all) =>
          Math.abs(frame.atSeconds - position) < Math.abs(all[best]!.atSeconds - position) ? index : best, 0);
        return compositeFrame(images[sourceIndex]!).toString('base64');
      }),
    };
    const context = { driver, signal: new AbortController().signal } as unknown as ScenarioContext;
    vi.stubEnv('VITEST', 'false');
    let result: Awaited<ReturnType<typeof verifySelectedPreviewContent>>;
    try { result = await verifySelectedPreviewContent(context, source); }
    finally { vi.unstubAllEnvs(); }
    expect(driver.takeScreenshot).toHaveBeenCalledTimes(5);
    expect(result.verdict, JSON.stringify(result)).toBe('match');
  }, 30_000);

  it('does not authorize a visually unrelated selected preview', async () => {
    const sourceImages = Array.from({ length: 8 }, (_, index) => patternedFrame(index + 1));
    const previewImages = Array.from({ length: 8 }, (_, index) => patternedFrame(index + 11));
    const squareCrop = { x: 17, y: 12, width: 66, height: 66 };
    const durationSeconds = 3;
    const source = {
      filePath: 'source.mov',
      fileName: 'source.mov',
      sha256: 'b'.repeat(64),
      fileSizeBytes: 1,
      durationSeconds,
      durationLabel: '0:03',
      width: 0, height: 0, rotationDegrees: null,
      visualHash: computeImageDHash(sourceImages[0]!),
      squareVisualHash: computeImageDHash(sourceImages[0]!),
      frames: sourceImages.map((image, index) => ({
        atSeconds: durationSeconds * ((index + 0.5) / sourceImages.length),
        hash: computeImageDHash(image),
        pHash: computeImagePHash(image),
        squarePHash: computeImagePHash(image, squareCrop),
        informative: true,
      })),
      dominantColors: [],
    } satisfies VideoVisualFingerprint;
    let frameIndex = 0;
    const context = {
      driver: {
        getWindowSize: vi.fn().mockResolvedValue({ width: 100, height: 100 }),
        takeScreenshot: vi.fn(async () => previewImages[frameIndex++]!.toString('base64')),
      },
      signal: new AbortController().signal,
    } as unknown as ScenarioContext;

    const result = await verifySelectedPreviewContent(context, source);

    expect(result.verdict).not.toBe('match');
  }, 30_000);
});

