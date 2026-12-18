import { describe, expect, it } from 'vitest';
import { createPreWarmupBarrier } from './pre-warmup-barrier.js';

describe('dual-device pre-warmup inventory barrier', () => {
  it('holds a fast device until every publication-capable device finishes inventory', async () => {
    const barrier = createPreWarmupBarrier(['iphone', 'ipad']);
    const order: string[] = [];
    const iphone = (async () => {
      order.push('iphone-inventory-done');
      await barrier.arrive('iphone');
      order.push('iphone-warmup');
    })();

    await Promise.resolve();
    expect(order).toEqual(['iphone-inventory-done']);
    const ipad = (async () => {
      order.push('ipad-inventory-done');
      await barrier.arrive('ipad');
      order.push('ipad-warmup');
    })();
    await Promise.all([iphone, ipad]);
    expect(order).toEqual(['iphone-inventory-done', 'ipad-inventory-done', 'iphone-warmup', 'ipad-warmup']);
  });

  it('fails closed when another device fails before its inventory is complete', async () => {
    const barrier = createPreWarmupBarrier(['iphone', 'ipad']);
    const iphone = barrier.arrive('iphone');
    barrier.fail(new Error('iPad startup inventory failed'));
    await expect(iphone).rejects.toThrow('iPad startup inventory failed');
  });

  it('fails closed on cancellation while a device is waiting', async () => {
    const controller = new AbortController();
    const barrier = createPreWarmupBarrier(['iphone', 'ipad'], controller.signal);
    const iphone = barrier.arrive('iphone');
    controller.abort();
    await expect(iphone).rejects.toThrow(/cancelled/u);
  });

  it('rejects duplicate or unexpected arrivals', async () => {
    const barrier = createPreWarmupBarrier(['iphone']);
    await barrier.arrive('iphone');
    await expect(barrier.arrive('iphone')).rejects.toThrow(/Duplicate/u);
    await expect(barrier.arrive('ipad')).rejects.toThrow(/Unexpected/u);
  });
});
