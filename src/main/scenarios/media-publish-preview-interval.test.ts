import { describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import { localEditorPreviewSampleIntervalMs, verifySelectedPreviewContent } from './media-publish.js';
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

describe('localEditorPreviewSampleIntervalMs', () => {
  it('spreads short-clip samples over playback', () => {
    const intervalMs = localEditorPreviewSampleIntervalMs(8, 10);
    expect(intervalMs).toBe(712);
    expect(intervalMs * 9).toBeGreaterThanOrEqual(8_000 * 0.8);
    expect(localEditorPreviewSampleIntervalMs(8, 1)).toBe(0);
    expect(localEditorPreviewSampleIntervalMs(Number.NaN, 10)).toBe(0);
  });
});

describe('local editor preview verification', () => {
  it('proves an 8-second preview from temporally spread samples', async () => {
    const images = Array.from({ length: 8 }, (_, index) => patternedFrame(index + 50));
    const durationSeconds = 8;
    const squareCrop = { x: 17, y: 12, width: 66, height: 66 };
    const source = {
      filePath: 'local-preview.mov', fileName: 'local-preview.mov', sha256: 'd'.repeat(64),
      fileSizeBytes: 1, durationSeconds, durationLabel: '0:08', width: 0, height: 0, rotationDegrees: null,
      visualHash: computeImageDHash(images[0]!), squareVisualHash: computeImageDHash(images[0]!),
      frames: images.map((image, index) => ({
        atSeconds: index + 0.5,
        hash: computeImageDHash(image),
        pHash: computeImagePHash(image),
        squarePHash: computeImagePHash(image, squareCrop),
        informative: true,
      })),
      dominantColors: [],
    } satisfies VideoVisualFingerprint;
    const startedAt = performance.now();
    const driver = {
      capabilities: { udid: 'fixture-iphone-7' },
      getWindowSize: vi.fn().mockResolvedValue({ width: 100, height: 100 }),
      getPageSource: vi.fn().mockResolvedValue('<XCUIElementTypeOther name="story-media-composition-view" x="0" y="0" width="100" height="100" visible="true"/>'),
      executeScript: vi.fn().mockResolvedValue({ bundleId: 'com.burbn.instagram' }),
      takeScreenshot: vi.fn(async () => {
        const sourceIndex = Math.min(images.length - 1, Math.floor((performance.now() - startedAt) / 1_000));
        return images[sourceIndex]!.toString('base64');
      }),
    };
    const context = {
      driver,
      config: { localDeviceTarget: 'iphone-7-plus' },
      signal: new AbortController().signal,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    vi.stubEnv('VITEST', 'false');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('fast stream disabled for test')));
    let result: Awaited<ReturnType<typeof verifySelectedPreviewContent>>;
    try { result = await verifySelectedPreviewContent(context, source); }
    finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }

    expect(driver.takeScreenshot).toHaveBeenCalledTimes(10);
    expect(result.verdict, JSON.stringify(result)).toBe('match');
    expect(result.matchedFrameCount).toBeGreaterThanOrEqual(6);
  }, 15_000);
});
