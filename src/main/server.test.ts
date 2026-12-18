import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AutomationServer } from './server.js';

describe('AutomationServer', () => {
  let server: AutomationServer;
  let testProjectRoot: string;
  // Keep the suite clear of the local server port and SSH tunnels that may
  // reserve a fixed client source port while remote device checks are active.
  const testPort = 20_000 + (process.pid % 20_000);

  beforeAll(async () => {
    // Stub fetch for internal calls
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/screenshot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ value: Buffer.from('mock-png').toString('base64') }),
        };
      }
      if (urlStr.includes('/wda/lock')) {
        return { ok: true, status: 200, json: async () => ({ value: null }) };
      }
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            value: {
              ready: true,
              message: 'Mock service ready',
              device: 'iPhone',
              os: { version: '15.8.5' },
              build: { version: '1.0.0' },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }));

    testProjectRoot = await mkdtemp(path.join(os.tmpdir(), 'automation-server-test-'));
    await copyFile(path.resolve(process.cwd(), 'runtime-config.json'), path.join(testProjectRoot, 'runtime-config.json'));
    server = new AutomationServer({ port: testPort, projectRoot: testProjectRoot });
    await server.start();
  }, 30_000);

  afterAll(async () => {
    await server.stop();
    await rm(testProjectRoot, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  async function request(endpoint: string, options: http.RequestOptions = {}): Promise<{ status: number; body: string; json: any }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: testPort,
          path: endpoint,
          ...options,
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(data); } catch {}
            resolve({ status: res.statusCode ?? 0, body: data, json });
          });
        }
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('serves health check on GET /health', async () => {
    const res = await request('/health');
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.status).toBe('healthy');
    expect(res.json.engineState).toBeDefined();
  });

  it('serves system status on GET /status', async () => {
    const res = await request('/status');
    expect(res.status).toBe(200);
    expect(res.json.snapshot).toBeDefined();
    expect(res.json.pcEco).toBeDefined();
    expect(res.json.iosEco).toBeDefined();
  });

  it('serves recap on GET /recap', async () => {
    const res = await request('/recap');
    expect(res.status).toBe(200);
    expect(res.json).toBeDefined();
  });

  it('handles farm stop command on POST /api/farm/stop', async () => {
    const res = await request('/api/farm/stop', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
  });

  it('handles device lock on POST /api/device/lock', async () => {
    const res = await request('/api/device/lock', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
  });

  it('serves web dashboard HTML on GET /', async () => {
    const res = await request('/');
    expect(res.status).toBe(200);
    expect(res.body).toContain('iOS Traffic Automation Server');
    expect(res.body).toContain('Быстрое управление фермой');
  });

  it('returns 404 for unknown endpoints', async () => {
    const res = await request('/unknown-route');
    expect(res.status).toBe(404);
  });
});
