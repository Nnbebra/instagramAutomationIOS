import { describe, expect, it, vi } from 'vitest';
import { resolveExternalIp } from './network-diagnostics.js';

describe('resolveExternalIp', () => {
  it('returns a validated address from the diagnostic endpoint', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ ip: '203.0.113.7' }), { status: 200 }));
    await expect(resolveExternalIp(request as typeof fetch)).resolves.toEqual({
      ip: '203.0.113.7', message: 'Внешний IP определён',
    });
  });

  it('returns a friendly offline result instead of throwing', async () => {
    const request = vi.fn(async () => { throw new Error('offline'); });
    await expect(resolveExternalIp(request as typeof fetch)).resolves.toEqual({
      ip: null, message: 'Не удалось определить внешний IP',
    });
  });
});
