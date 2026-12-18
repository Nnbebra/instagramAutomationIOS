import { describe, expect, it } from 'vitest';
import { WdaRelayService } from './wda-relay-service.js';

describe('WdaRelayService', () => {
  it('instantiates with default configuration', () => {
    const service = new WdaRelayService();
    expect(service).toBeDefined();
  });

  it('handles status check gracefully when unreachable', async () => {
    const service = new WdaRelayService('127.0.0.1', 59999);
    const status = await service.checkStatus();
    expect(status.reachable).toBe(false);
    expect(status.ready).toBe(false);
    expect(status.message).toContain('WDA недоступен');
  });
});
