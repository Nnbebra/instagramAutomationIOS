import { beforeEach, describe, expect, it, vi } from 'vitest';

const transfer = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./mediaseeder-inventory-upload.js', () => ({
  createMediaSeederInventoryUploadLease: transfer.create,
}));

import { scanPhotoLibraryInventory } from './device-media-inventory.js';

const manifest = {
  inventoryRunId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  version: 2,
  fingerprintAlgorithm: 'temporal-dhash-phash-v2',
  source: 'photos-library',
  coverage: 'partial',
  authorization: 'authorized',
  observedCount: 1,
  expectedCount: 1,
  libraryStable: true,
  fingerprintsComplete: false,
  assets: [{ localIdentifier: 'asset/1', revisionHash: 'a'.repeat(64), creationDate: null,
    modificationDate: null, durationSeconds: 12, pixelWidth: 1080, pixelHeight: 1920,
    mediaSubtypes: 0, fingerprintStatus: 'not-collected', frameFingerprints: [] }],
  scannedAt: '2026-11-08T00:00:00.000Z',
};

describe('MediaSeeder manifest transfer fallback orchestration', () => {
  beforeEach(() => transfer.create.mockReset());

  it('uploads the completed manifest when the Appium document bridge rejects pullFile', async () => {
    const close = vi.fn(async () => {});
    transfer.create.mockResolvedValue({
      url: 'http://192.168.1.41:18975/inventory', token: 'a'.repeat(64),
      result: Promise.resolve(manifest), close,
    });
    const inventoryStatus = vi.fn().mockResolvedValueOnce('not-scanned').mockResolvedValueOnce(
      `partial:${manifest.inventoryRunId}:1`);
    const uploadStatus = vi.fn().mockResolvedValueOnce('uploading').mockResolvedValueOnce(`accepted:${manifest.inventoryRunId}`);
    const launchArguments: unknown[][] = [];
    const driver = {
      $: vi.fn(async (selector: string) => {
        if (selector === '~inventory.status') return { getText: inventoryStatus };
        if (selector === '~inventory.upload.status') return { getText: uploadStatus };
        return { waitForDisplayed: vi.fn(async () => {}), click: vi.fn(async () => {}) };
      }),
      executeScript: vi.fn(async (command: string, args?: unknown[]) => {
        if (command === 'mobile: launchApp') launchArguments.push(args ?? []);
        if (command === 'mobile: alert' && (args?.[0] as { action?: string } | undefined)?.action === 'getButtons') return ['Allow'];
        return undefined;
      }),
      getAlertText: vi.fn()
        .mockRejectedValueOnce(new Error('no Photos alert'))
        .mockResolvedValue('MediaSeeder would like to find and connect to devices on your local network.'),
      pullFile: vi.fn(async () => { throw new Error('InstallationLookupFailed'); }),
    };

    const result = await scanPhotoLibraryInventory(
      driver as never, 'com.himaksim.MediaSeeder', new AbortController().signal, undefined, '192.168.1.39',
    );

    expect(result.inventoryRunId).toBe(manifest.inventoryRunId);
    expect(driver.pullFile).toHaveBeenCalledWith('@com.himaksim.MediaSeeder:documents/video-library-inventory.json');
    expect(transfer.create).toHaveBeenCalledWith('192.168.1.39');
    expect(launchArguments).toHaveLength(2);
    expect(launchArguments[0]?.[0]).toMatchObject({
      bundleId: 'com.himaksim.MediaSeeder',
      arguments: [],
    });
    expect(launchArguments[1]?.[0]).toMatchObject({
      bundleId: 'com.himaksim.MediaSeeder',
      arguments: [
        '--inventory-upload-url=http://192.168.1.41:18975/inventory',
        `--inventory-upload-token=${'a'.repeat(64)}`,
      ],
    });
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: alert', [{ action: 'accept', buttonLabel: 'Allow' }]);
    expect(close).toHaveBeenCalledOnce();
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: activateApp', [{ bundleId: 'com.himaksim.MediaSeeder' }]);
  });

  it('reports an unavailable peer address separately from a failed Appium pull', async () => {
    const getText = vi.fn().mockResolvedValueOnce('not-scanned').mockResolvedValueOnce(
      `partial:${manifest.inventoryRunId}:1`);
    const driver = {
      $: vi.fn(async (selector: string) => selector === '~inventory.status' ? { getText }
        : { waitForDisplayed: async () => {}, click: async () => {} }),
      executeScript: vi.fn(async () => {}),
      pullFile: vi.fn(async () => { throw new Error('InstallationLookupFailed'); }),
    };
    await expect(scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal))
      .rejects.toThrow(/no reachable private device address.*InstallationLookupFailed/u);
    expect(transfer.create).not.toHaveBeenCalled();
  });

  it('labels a MediaSeeder relaunch failure separately from the original document bridge failure', async () => {
    transfer.create.mockResolvedValue({ url: 'http://192.168.1.41:18975/inventory', token: 'b'.repeat(64),
      result: Promise.resolve(manifest), close: vi.fn(async () => {}) });
    const getText = vi.fn().mockResolvedValueOnce('not-scanned').mockResolvedValueOnce(
      `partial:${manifest.inventoryRunId}:1`);
    let launchCount = 0;
    const driver = {
      $: vi.fn(async (selector: string) => selector === '~inventory.status' ? { getText }
        : { waitForDisplayed: async () => {}, click: async () => {} }),
      executeScript: vi.fn(async (command: string) => {
        if (command === 'mobile: launchApp' && ++launchCount === 2) throw new Error('WDA launch rejected');
        return undefined;
      }),
      getAlertText: vi.fn(async () => { throw new Error('no alert'); }),
      pullFile: vi.fn(async () => { throw new Error('InstallationLookupFailed'); }),
    };
    await expect(scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal, undefined, '192.168.1.39'))
      .rejects.toThrow(/local-network fallback failed: app-launch:.*WDA launch rejected/u);
  });

  it('preserves the MediaSeeder upload rejection reason after a successful launch', async () => {
    transfer.create.mockResolvedValue({ url: 'http://192.168.1.41:18975/inventory', token: 'c'.repeat(64),
      result: Promise.resolve(manifest), close: vi.fn(async () => {}) });
    const getText = vi.fn().mockResolvedValueOnce('not-scanned').mockResolvedValueOnce(
      `partial:${manifest.inventoryRunId}:1`);
    const driver = {
      $: vi.fn(async (selector: string) => {
        if (selector === '~inventory.status') return { getText };
        if (selector === '~inventory.upload.status') return { getText: async () => 'failed:local-network-denied' };
        return { waitForDisplayed: async () => {}, click: async () => {} };
      }),
      executeScript: vi.fn(async () => undefined),
      getAlertText: vi.fn(async () => { throw new Error('no alert'); }),
      pullFile: vi.fn(async () => { throw new Error('InstallationLookupFailed'); }),
    };
    await expect(scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal, undefined, '192.168.1.39'))
      .rejects.toThrow(/local-network fallback failed: MediaSeeder inventory transfer failed: failed:local-network-denied/u);
  });
});
