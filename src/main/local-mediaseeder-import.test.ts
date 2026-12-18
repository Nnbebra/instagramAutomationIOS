import { beforeEach, expect, it, vi } from 'vitest';
import type { ScenarioContext } from './scenarios/context.js';

vi.mock('./local-mediaseeder-usb.js', () => ({
  stageMediaSeederImport: vi.fn(), cleanupMediaSeederImport: vi.fn(), mediaSeederRead: vi.fn(),
}));
vi.mock('./scenarios/context.js', () => ({ clickDisplayed: vi.fn() }));
import { stageMediaSeederImport, cleanupMediaSeederImport, mediaSeederRead } from './local-mediaseeder-usb.js';
import { importMediaSeederVideoOverUsb } from './local-mediaseeder-import.js';

const request = { requestId: '12345678-1234-5123-8123-123456789abc', fileName: 'e2e-' + 'a'.repeat(32) + '.mp4', sha256: 'a'.repeat(64) };
function context(): ScenarioContext {
  const status = { waitForDisplayed: vi.fn(), getText: vi.fn().mockResolvedValue(`success:${request.requestId}`) };
  const driver = { executeScript: vi.fn().mockResolvedValue(undefined), $: vi.fn().mockResolvedValue(status), getAlertText: vi.fn().mockRejectedValue(new Error('no alert')), waitUntil: vi.fn(async callback => { expect(await callback()).toBe(true); }) };
  return { driver, signal: new AbortController().signal, config: { deviceUdid: 'device-a', mediaSeederBundleId: 'com.test', photosInventoryScope: { kind: 'full-library' } } } as unknown as ScenarioContext;
}
beforeEach(() => { vi.clearAllMocks(); });
it('stages, verifies exact result and cleans only the completed USB request', async () => {
  vi.mocked(mediaSeederRead).mockResolvedValue(Buffer.from(JSON.stringify({ status: 'success', ...request, localIdentifier: 'test-asset' })).toString('base64'));
  const result = await importMediaSeederVideoOverUsb(context(), 'test.mp4', request);
  expect(result.localIdentifier).toBe('test-asset');
  expect(stageMediaSeederImport).toHaveBeenCalledWith('com.test', 'test.mp4', request, 'device-a');
  expect(cleanupMediaSeederImport).toHaveBeenCalledWith('com.test', request, 'device-a');
});
it('preserves the staged request if MediaSeeder returns a different digest', async () => {
  vi.mocked(mediaSeederRead).mockResolvedValue(Buffer.from(JSON.stringify({ status: 'success', ...request, sha256: 'b'.repeat(64), localIdentifier: 'test-asset' })).toString('base64'));
  await expect(importMediaSeederVideoOverUsb(context(), 'test.mp4', request)).rejects.toThrow();
  expect(cleanupMediaSeederImport).not.toHaveBeenCalled();
});

