import { describe, expect, it, vi } from 'vitest';
import type { Driver } from './scenarios/context.js';
import { withProjectIpadFrameProvider } from './ipad-fast-frame-scope.js';

const ipadUdid = 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a';

function nativeScreenshot(width = 2048, height = 1536): string {
  const png = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png.toString('base64');
}

function fakeDriver(deviceName: string, udid = ipadUdid, width = 2048, height = 1536): Driver {
  return {
    capabilities: { deviceName, udid },
    takeScreenshot: vi.fn(async () => nativeScreenshot(width, height)),
  } as unknown as Driver;
}

describe('project iPad frame provider scope', () => {
  it('leaves a non-Linux runtime and an iPhone without an iPad streamer', async () => {
    const driver = fakeDriver('iPad');
    const callback = vi.fn(async (provider: unknown) => provider === undefined);
    expect(await withProjectIpadFrameProvider(driver, new AbortController().signal, callback,
      { platform: 'win32' })).toBe(true);
    expect(driver.takeScreenshot).not.toHaveBeenCalled();

    const phone = fakeDriver('iPhone');
    expect(await withProjectIpadFrameProvider(phone, new AbortController().signal, callback,
      { platform: 'linux' })).toBe(true);
    expect(phone.takeScreenshot).not.toHaveBeenCalled();
  });

  it('binds the exact iPad native dimensions and always stops its owned process', async () => {
    const driver = fakeDriver('iPad');
    const start = vi.fn(async () => ({ baseUrl: 'http://127.0.0.1:14819', udid: ipadUdid, pid: 84 }));
    const stop = vi.fn(async () => {});
    const lifecycleFactory = vi.fn(() => ({ start, stop }));
    const provider = { nextFrame: vi.fn(async () => Buffer.alloc(33)) };
    const providerFactory = vi.fn(() => provider);
    const result = await withProjectIpadFrameProvider(driver, new AbortController().signal,
      async value => { expect(value).toBe(provider); return 'collected'; },
      { platform: 'linux', projectRoot: 'C:/test-project', lifecycleFactory, providerFactory });
    expect(result).toBe('collected');
    expect(lifecycleFactory).toHaveBeenCalledWith(expect.objectContaining({ udid: ipadUdid, port: 14819 }));
    expect(providerFactory).toHaveBeenCalledWith(expect.objectContaining({
      baseUrl: 'http://127.0.0.1:14819', udid: ipadUdid, expectedWidth: 1024, expectedHeight: 768,
      framePath: '/frame-small.png',
    }));
    expect(stop).toHaveBeenCalledOnce();

    await expect(withProjectIpadFrameProvider(driver, new AbortController().signal,
      async () => { throw new Error('inventory stopped'); },
      { platform: 'linux', lifecycleFactory, providerFactory })).rejects.toThrow('inventory stopped');
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('refuses an unbound or geometrically incompatible iPad before starting the stream', async () => {
    const start = vi.fn();
    const lifecycleFactory = vi.fn(() => ({ start, stop: vi.fn() }));
    for (const driver of [fakeDriver('iPad', 'unknown'), fakeDriver('iPad', ipadUdid, 1170, 2532)]) {
      await expect(withProjectIpadFrameProvider(driver, new AbortController().signal,
        async () => undefined, { platform: 'linux', lifecycleFactory })).rejects.toThrow();
    }
    expect(start).not.toHaveBeenCalled();
  });

  it('derives MJPEG from the same ready WDA endpoint supplied to the exact Appium session', async () => {
    const driver = fakeDriver('iPad');
    (driver.capabilities as Record<string, unknown>)['appium:webDriverAgentUrl'] = 'http://127.0.0.1:8101';
    const start = vi.fn(async () => ({ baseUrl: 'http://127.0.0.1:14819', udid: ipadUdid, pid: 84 }));
    const lifecycleFactory = vi.fn(() => ({ start, stop: vi.fn(async () => {}) }));
    const fetchImpl = vi.fn(async () => Response.json({ value: {
      ready: true, device: 'ipad', ios: { ip: '192.168.1.39' },
    } })) as unknown as typeof fetch;
    await withProjectIpadFrameProvider(driver, new AbortController().signal, async () => undefined,
      { platform: 'linux', lifecycleFactory, providerFactory: () => ({ nextFrame: vi.fn() }), fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith(new URL('http://127.0.0.1:8101/status'), expect.anything());
    expect(lifecycleFactory).toHaveBeenCalledWith(expect.objectContaining({ mjpeg: {
      url: 'http://192.168.1.39:9100/', wdaStatusUrl: 'http://192.168.1.39:8100/status',
      landscape: true,
    } }));
  });

  it('refuses a WDA status without a ready iPad and device IP', async () => {
    const driver = fakeDriver('iPad');
    (driver.capabilities as Record<string, unknown>)['appium:webDriverAgentUrl'] = 'http://127.0.0.1:8101';
    const lifecycleFactory = vi.fn();
    await expect(withProjectIpadFrameProvider(driver, new AbortController().signal, async () => undefined,
      { platform: 'linux', lifecycleFactory, fetchImpl: async () => Response.json({ value: {
        ready: true, device: 'iphone', ios: { ip: '192.168.1.39' },
      } }) })).rejects.toThrow(/ready iPad IP/);
    expect(lifecycleFactory).not.toHaveBeenCalled();
  });
});
