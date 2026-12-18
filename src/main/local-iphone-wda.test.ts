import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalIphoneWda, readLocalWdaForStatus, summarizeWdaRunnerError } from './local-iphone-wda.js';
import { LocalAppiumService } from './local-appium-service.js';

describe('local iPhone WDA', () => {
  it('reports the concrete iOS tunnel failure from the runner process', () => {
    expect(summarizeWdaRunnerError('Traceback\r\nConnectionError: DTX capability handshake timed out\r\n')).toBe('DTX capability handshake timed out');
    expect(summarizeWdaRunnerError('no matching error')).toBeNull();
  });
  it('never restarts WDA during a running scenario when a status probe fails', async () => {
    const status = { reachable: false, ready: false, message: 'busy' };
    const relay = { checkStatus: vi.fn().mockResolvedValue(status), ensureRunning: vi.fn().mockResolvedValue(status) };
    await readLocalWdaForStatus(relay, true);
    expect(relay.checkStatus).toHaveBeenCalledOnce();
    expect(relay.ensureRunning).not.toHaveBeenCalled();
    await readLocalWdaForStatus(relay, false);
    expect(relay.ensureRunning).toHaveBeenCalledOnce();
  });
  const servers: net.Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  });

  it('leaves an unrelated listener running when its port is occupied', async () => {
    const server = net.createServer(socket => {
      socket.on('error', () => {});
      socket.end('unrelated');
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');

    const wda = new LocalIphoneWda({ pythonPath: 'unused', udid: 'unused', runnerBundleId: 'unused', port: address.port });
    await expect(wda.ensureRunning()).rejects.toThrow('уже занят');
    wda.stop();

    const response = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(address.port, '127.0.0.1');
      let data = '';
      socket.on('data', chunk => { data += chunk.toString(); });
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
    expect(response).toBe('unrelated');
  });

  it('forces a single restart for concurrent recoveries even when the status probe is ready', async () => {
    const server = net.createServer(socket => socket.end());
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');

    const wda = new LocalIphoneWda({ pythonPath: 'unused', udid: 'unused', runnerBundleId: 'unused', port: address.port });
    const status = vi.spyOn(wda, 'checkStatus').mockResolvedValue({ ready: true, reachable: true, message: 'ready' });
    const log = vi.fn();
    wda.on('log', log);
    expect(await wda.autoHeal()).toBe(true);
    const first = wda.resurrectDeviceAndWda('command timed out');
    const second = wda.resurrectDeviceAndWda('another command timed out');
    const passiveStart = wda.ensureRunning();
    const result = await Promise.allSettled([first, second, passiveStart]);

    expect(result).toHaveLength(3);
    for (const attempt of result) expect(attempt).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('уже занят') } });
    expect(log).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledOnce();
    expect(server.listening).toBe(true);
    wda.stop();
  });

  it('switches target device metadata via setTarget and stays idempotent for matching target', () => {
    const wda = new LocalIphoneWda({
      pythonPath: 'unused',
      udid: '00008030-001C042222A2802E',
      runnerBundleId: 'com.iphone11local.wda.xctrunner',
      productType: 'iPhone12,5',
      deviceLabel: 'iPhone 11 Pro Max',
      iosVersion: '27.2.1',
    });
    expect(wda.setTarget({
      udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner',
      productType: 'iPhone9,4',
      deviceLabel: 'iPhone 7 Plus',
      iosVersion: '15.8.5',
    })).toBe(true);
    expect(wda.getTarget()).toMatchObject({
      udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner',
      productType: 'iPhone9,4',
      deviceLabel: 'iPhone 7 Plus',
      iosVersion: '15.8.5',
    });
    expect(wda.setTarget({
      udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner',
      productType: 'iPhone9,4',
      deviceLabel: 'iPhone 7 Plus',
      iosVersion: '15.8.5',
    })).toBe(false);
  });

  it('reports ready when forwarder owns listener and /status is ready even if xcuitest runner exited', async () => {
    const server = net.createServer(socket => {
      socket.once('data', () => {
        const body = JSON.stringify({ value: { ready: true, message: 'WebDriverAgent is ready', os: { version: '27.2.1' }, device: 'iphone' } });
        socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      });
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');

    const wda = new LocalIphoneWda({
      pythonPath: 'unused',
      udid: '00008030-001C042222A2802E',
      runnerBundleId: 'com.iphone11local.wda.xctrunner',
      port: address.port,
    });
    // Simulate detached/standalone WDA on iPhone 11 Pro Max: runner is null, forwarder is active
    (wda as any).runner = null;
    (wda as any).forwarder = { pid: process.pid };
    vi.spyOn(wda as any, 'ownsListener').mockResolvedValue(true);

    const status = await wda.checkStatus();
    expect(status.ready).toBe(true);
    expect(status.reachable).toBe(true);
    expect(status.iosVersion).toBe('27.2.1');
  });

  it('does not use or terminate an unrelated Appium port listener', async () => {
    const server = net.createServer(socket => { socket.on('error', () => {}); socket.end(); });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');

    const appium = new LocalAppiumService('unused', 'unused', 'unused', address.port);
    await expect(appium.ensureRunning()).rejects.toThrow('уже занят');
    appium.stop();
    expect(server.listening).toBe(true);
  });
});
