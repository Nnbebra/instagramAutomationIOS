import { beforeEach, expect, it, vi } from 'vitest';
import { importThroughFiles } from './local-files-import.js';
import { newestLocalVideo } from './local-photos-asset-hash.js';
import { transferFilesVideo } from './local-mediaseeder-usb.js';
import type { ScenarioContext } from './scenarios/context.js';

vi.mock('./local-photos-asset-hash.js', () => ({ newestLocalVideo: vi.fn() }));
vi.mock('./local-mediaseeder-usb.js', () => ({ transferFilesVideo: vi.fn() }));
const request = { requestId: '12345678-1234-5123-8123-123456789abc', fileName: 'e2e-' + 'a'.repeat(32) + '.mov', sha256: 'a'.repeat(64) };
const name = 'Flow' + request.sha256.slice(0, 16);
const node = (type: string, label: string, visible = true) =>
  `<XCUIElementType${type} name="${label}" label="${label}" x="0" y="20" width="100" height="44" enabled="true" visible="${visible}" value="1"/>`;
function mockContext(title: string) {
  const preview = node('NavigationBar', title);
  const scope = node('Button', 'On My iPhone');
  const pages = [node('SearchField', 'Search'), scope, scope, node('Cell', name + ', mov'),
    preview + node('Button', 'QLOverlayDefaultActionButtonAccessibilityIdentifier'),
    preview + node('Button', 'Save Video', false), preview + node('Button', 'Save Video'),
    preview + node('Button', 'QLOverlayDoneButtonAccessibilityIdentifier')];
  const driver = { executeScript: async () => ({ bundleId: 'com.apple.DocumentsApp' }), activateApp: vi.fn(),
    getPageSource: async () => pages.shift() ?? '', getWindowSize: async () => ({ width: 414, height: 736 }),
    performActions: vi.fn(), pause: vi.fn(), $: async () => ({ setValue: vi.fn() }) };
  return { driver, config: { deviceUdid: 'seven', localDeviceTarget: 'iphone-7-plus', mediaSeederBundleId: 'seeder' },
    signal: new AbortController().signal } as unknown as ScenarioContext;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(transferFilesVideo).mockResolvedValue(name + '.mov');
  vi.mocked(newestLocalVideo).mockResolvedValueOnce({ index: 8, assetId: 'old' });
});
it('returns only the newly saved video and cleans up the temporary file', async () => {
  vi.mocked(newestLocalVideo).mockResolvedValueOnce({ index: 9, assetId: 'new' });
  await expect(importThroughFiles(mockContext(name), 'test.mov', request)).resolves.toMatchObject({ localIdentifier: 'new' });
  expect(transferFilesVideo).toHaveBeenLastCalledWith('seeder', 'seven', request);
});
it('stops before sharing an unrelated preview', async () => {
  await expect(importThroughFiles(mockContext('other'), 'test.mov', request)).rejects.toThrow('Wrong file preview');
  expect(newestLocalVideo).toHaveBeenCalledTimes(1);
});
it('rejects an unchanged Photos index', async () => {
  vi.mocked(newestLocalVideo).mockResolvedValueOnce({ index: 8, assetId: 'old' });
  await expect(importThroughFiles(mockContext(name), 'test.mov', request)).rejects.toThrow('No new Photos video');
});
it('taps an on-screen iOS 15 Files search result cell even when WDA marks it visible=false', async () => {
  vi.mocked(newestLocalVideo).mockResolvedValueOnce({ index: 9, assetId: 'new-ios15' });
  const ctx = mockContext(name);
  const preview = node('NavigationBar', name);
  const scope = node('Button', 'On My iPhone');
  const hiddenResultCell = `<XCUIElementTypeCell name="${name}, mov" label="${name}, mov, 03:59, 38.9 MB" x="40" y="231" width="84" height="190" enabled="true" visible="false"/>`;
  const pages = [node('SearchField', 'Search'), scope, scope, hiddenResultCell,
    preview + node('Button', 'QLOverlayDefaultActionButtonAccessibilityIdentifier'),
    preview + node('Button', 'Save Video'),
    node('SearchField', 'Search')];
  ctx.driver.getPageSource = async () => pages.shift() ?? '';
  await expect(importThroughFiles(ctx, 'test.mov', request)).resolves.toMatchObject({ localIdentifier: 'new-ios15' });
});
