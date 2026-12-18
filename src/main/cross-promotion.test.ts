import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import {
  loadCrossPromoRegistry,
  saveCrossPromoRegistry,
  recordNewPublicationForCrossPromo,
  getEligibleCrossPromoTarget,
  markCrossPromoBoosted,
  type CrossPromoRegistry,
} from './cross-promotion.js';

describe('Cross-Promotion & Self-Boost Registry', () => {
  let tempDir: string;
  const originalEnv = process.env.CROSS_PROMO_REGISTRY_PATH;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'cross-promo-test-'));
    process.env.CROSS_PROMO_REGISTRY_PATH = path.join(tempDir, 'test-registry.json');
  });

  afterEach(async () => {
    if (originalEnv) {
      process.env.CROSS_PROMO_REGISTRY_PATH = originalEnv;
    } else {
      delete process.env.CROSS_PROMO_REGISTRY_PATH;
    }
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it('loads and saves cross-promo registry with fallback', async () => {
    const empty = await loadCrossPromoRegistry();
    expect(empty).toBeDefined();
    expect(Array.isArray(empty.items)).toBe(true);
  });

  it('records a new publication and immediately attributes self-boost to author', async () => {
    const item = await recordNewPublicationForCrossPromo('leah742621', 'IMG_2691.MOV');
    expect(item.publisherProfileId).toBe('leah742621');
    expect(item.mediaFileName).toBe('IMG_2691.MOV');
    expect(item.boostedBy).toContain('leah742621');

    // The author cannot be targeted for organic cross-promo of its own post
    const selfTarget = await getEligibleCrossPromoTarget('leah742621');
    expect(selfTarget?.publisherProfileId).not.toBe('leah742621');
  });

  it('provides eligible target to a secondary account that has not boosted it yet', async () => {
    await recordNewPublicationForCrossPromo('dollface6381', 'test_video.mov');

    const targetForSecondary = await getEligibleCrossPromoTarget('softdreamer68');
    expect(targetForSecondary).toBeDefined();
    expect(targetForSecondary?.publisherProfileId).toBe('dollface6381');

    // After secondary boosts it, it should no longer be eligible for that secondary account
    if (targetForSecondary) {
      await markCrossPromoBoosted(targetForSecondary.id, 'softdreamer68');
      const targetAfter = await getEligibleCrossPromoTarget('softdreamer68');
      expect(targetAfter?.id).not.toBe(targetForSecondary.id);
    }
  });

  it('filters out stale publications older than 48 hours', async () => {
    const staleTime = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
    const registry: CrossPromoRegistry = {
      version: 1,
      items: [
        {
          id: 'old-post-1',
          publisherProfileId: 'ancient_acc',
          publishedAt: staleTime,
          boostedBy: ['ancient_acc'],
        },
      ],
    };
    await saveCrossPromoRegistry(registry);

    const target = await getEligibleCrossPromoTarget('some_new_account');
    expect(target).toBeNull();
  });
});
