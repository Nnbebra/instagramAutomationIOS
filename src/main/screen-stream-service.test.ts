import { describe, expect, it } from 'vitest';
import { ScreenStreamService } from './screen-stream-service.js';

describe('ScreenStreamService', () => {
  it('generates correct stream and frame URLs based on configured port', () => {
    const service = new ScreenStreamService({
      port: 8199,
      projectRoot: process.cwd(),
      udid: 'test-udid',
    });

    expect(service.getStreamUrl()).toBe('http://127.0.0.1:8199/stream.mjpeg');
    expect(service.getFrameUrl()).toBe('http://127.0.0.1:8199/frame.jpg');
  });

  it('returns stopped status when not started', async () => {
    const service = new ScreenStreamService({
      port: 8199,
      projectRoot: process.cwd(),
      udid: 'test-udid',
    });

    const status = await service.getStatus();
    expect(status.running).toBe(false);
    expect(status.connected).toBe(false);
    expect(status.port).toBe(8199);
  });
});
