import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AccountCooldownManager, AccountOnCooldownError } from './account-cooldown-manager.js';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

describe('AccountCooldownManager', () => {
  const tempDir = path.join(os.tmpdir(), `cooldown-test-${Date.now()}`);
  const storagePath = path.join(tempDir, 'account-cooldowns.json');
  const mediaHistoryPath = path.join(tempDir, 'media-history.json');

  beforeEach(async () => {
    await mkdir(tempDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('reports onCooldown: false for an untracked account', async () => {
    const manager = new AccountCooldownManager(storagePath, 14);
    await manager.initialize();

    const status = manager.checkCooldown('herangel626');
    expect(status.onCooldown).toBe(false);
    expect(status.remainingMs).toBe(0);
    expect(() => manager.assertCanPublish('herangel626')).not.toThrow();
  });

  it('starts a 14-hour cooldown upon recording a successful publication', async () => {
    const manager = new AccountCooldownManager(storagePath, 14);
    await manager.initialize();

    const publishTime = Date.parse('2026-09-28T10:00:00.000Z');
    await manager.recordPublication('herangel626', 'video-queue/test.mp4', { test: true }, publishTime);

    // 1 hour later: 13 hours remaining
    const check1h = publishTime + 1 * 3600 * 1000;
    const status1h = manager.checkCooldown('herangel626', check1h);
    expect(status1h.onCooldown).toBe(true);
    expect(status1h.remainingHours).toBe(13);
    expect(status1h.formattedRemaining).toBe('13ч');
    expect(() => manager.assertCanPublish('herangel626', check1h)).toThrow(AccountOnCooldownError);

    // 13.5 hours later: 30 minutes remaining
    const check13_5h = publishTime + 13.5 * 3600 * 1000;
    const status13_5h = manager.checkCooldown('herangel626', check13_5h);
    expect(status13_5h.onCooldown).toBe(true);
    expect(status13_5h.remainingHours).toBe(0);
    expect(status13_5h.remainingMinutes).toBe(30);
    expect(status13_5h.formattedRemaining).toBe('30м');

    // 14 hours and 1 second later: cooldown expired
    const check14h = publishTime + (14 * 3600 + 1) * 1000;
    const status14h = manager.checkCooldown('herangel626', check14h);
    expect(status14h.onCooldown).toBe(false);
    expect(status14h.remainingMs).toBe(0);
    expect(() => manager.assertCanPublish('herangel626', check14h)).not.toThrow();
  });

  it('persists across reboots / re-initializations using PC wall-clock', async () => {
    const publishTime = Date.parse('2026-09-28T08:00:00.000Z');

    // First process runs and publishes
    const manager1 = new AccountCooldownManager(storagePath, 14);
    await manager1.initialize();
    await manager1.recordPublication('wexblood007', 'video-queue/vid.mov', {}, publishTime);

    // App completely shut down. 6 hours later, app starts up again
    const restartedTime = publishTime + 6 * 3600 * 1000;
    const manager2 = new AccountCooldownManager(storagePath, 14);
    await manager2.initialize();

    const statusAfterRestart = manager2.checkCooldown('wexblood007', restartedTime);
    expect(statusAfterRestart.onCooldown).toBe(true);
    expect(statusAfterRestart.remainingHours).toBe(8); // 14 - 6 = 8 hours remaining!
    expect(statusAfterRestart.formattedRemaining).toBe('8ч');
  });

  it('bootstraps from existing media-history.json if cooldown file does not exist', async () => {
    const historicalTime = Date.parse('2026-09-28T02:00:00.000Z');
    await writeFile(
      mediaHistoryPath,
      JSON.stringify({
        version: 2,
        entries: [
          {
            profileId: 'wexbloodsoftware1',
            path: 'video.mp4',
            publishedAt: new Date(historicalTime).toISOString(),
            verifiedOnProfile: true,
          },
        ],
      }),
      'utf8',
    );

    const manager = new AccountCooldownManager(storagePath, 14);
    await manager.initialize(mediaHistoryPath);

    // 4 hours after historical publish: 10 hours remaining
    const checkTime = historicalTime + 4 * 3600 * 1000;
    const status = manager.checkCooldown('wexbloodsoftware1', checkTime);
    expect(status.onCooldown).toBe(true);
    expect(status.remainingHours).toBe(10);
  });
});
