import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { IpadFrameStreamLifecycle } from './ipad-frame-stream-lifecycle.js';

const udid = 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a';
const projectRoot = process.cwd();

function fakeChild() {
  const emitter = new EventEmitter();
  const child = Object.assign(emitter, {
    pid: 4242, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null, killed: false,
    kill(signal: NodeJS.Signals) {
      this.killed = true;
      this.signalCode = signal;
      emitter.emit('exit', null, signal);
      return true;
    },
  });
  return child as typeof child & ChildProcess;
}

describe('owned iPad frame stream lifecycle', () => {
  it('rejects another listener before spawning or stopping anything', async () => {
    let spawned = false;
    const service = new IpadFrameStreamLifecycle({ projectRoot, udid, platform: 'linux',
      fetchImpl: async () => Response.json({ running: true, connected: true, udid }) as Response,
      spawnProcess: () => { spawned = true; return fakeChild(); },
    });
    await expect(service.start(new AbortController().signal)).rejects.toThrow(/already in use/);
    expect(spawned).toBe(false);
    await service.stop();
  });

  it('starts only its exact UDID and stops only its own child', async () => {
    const child = fakeChild();
    let statusReads = 0;
    let command = '';
    let args: string[] = [];
    const service = new IpadFrameStreamLifecycle({ projectRoot, udid, port: 14819, platform: 'linux',
      fetchImpl: async () => {
        if (statusReads++ === 0) throw new Error('No listener yet');
        return Response.json({ running: true, connected: true, udid, lastFrameTime: Date.now() / 1000 });
      },
      spawnProcess: (binary, argv) => { command = binary; args = argv; return child; },
    });
    const started = await service.start(new AbortController().signal);
    expect(started).toEqual({ baseUrl: 'http://127.0.0.1:14819', udid, pid: 4242 });
    expect(command).toBe('python3');
    expect(args).toEqual([expect.stringMatching(/scripts[\\/]device_screen_streamer\.py$/u), '--port', '14819', '--udid', udid]);
    await service.stop();
    expect(child.signalCode).toBe('SIGTERM');
  });

  it('rejects a wrong device and does not reuse the phone preview port', () => {
    expect(() => new IpadFrameStreamLifecycle({ projectRoot, udid: 'wrong', platform: 'linux' })).toThrow(/exact UDID/);
    expect(() => new IpadFrameStreamLifecycle({ projectRoot, udid, port: 8199, platform: 'linux' })).toThrow(/isolated local port/);
  });

  it('starts the exact WDA MJPEG source with landscape correction on an owned port', async () => {
    const child = fakeChild();
    let statusReads = 0;
    let args: string[] = [];
    const mjpeg = { url: 'http://192.168.1.39:9100/',
      wdaStatusUrl: 'http://192.168.1.39:8100/status', landscape: true };
    const service = new IpadFrameStreamLifecycle({ projectRoot, udid, platform: 'linux', mjpeg,
      fetchImpl: async () => {
        if (statusReads++ === 0) throw new Error('No listener yet');
        return Response.json({ running: true, connected: true, udid, lastFrameTime: Date.now() / 1000 });
      },
      spawnProcess: (_binary, argv) => { args = argv; return child; },
    });
    await service.start(new AbortController().signal);
    expect(args).toEqual([
      expect.stringMatching(/scripts[\\/]wda_mjpeg_frame_streamer\.py$/u),
      '--port', '14819', '--udid', udid,
      '--mjpeg-url', mjpeg.url, '--wda-status-url', mjpeg.wdaStatusUrl, '--landscape',
    ]);
    await service.stop();
    expect(child.signalCode).toBe('SIGTERM');
  });
});
