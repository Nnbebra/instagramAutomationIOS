import { describe, expect, it } from 'vitest';
import { clearFingerprintCache, getVideoFingerprint } from './video-fingerprint.js';
import { writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';

describe('VideoFingerprint Utility', () => {
  const tmpFile1 = path.resolve('video-fingerprint-test-1.tmp');
  const tmpFile2 = path.resolve('video-fingerprint-test-2.tmp');

  it('computes deterministic SHA-256 and detects identical files with different names', async () => {
    clearFingerprintCache();
    const content = Buffer.from('TEST_VIDEO_PAYLOAD_CS2_DEMO_STREAM_DATA_12345');
    await writeFile(tmpFile1, content);
    await writeFile(tmpFile2, content);

    try {
      const fp1 = await getVideoFingerprint(tmpFile1);
      const fp2 = await getVideoFingerprint(tmpFile2);

      expect(fp1.sha256).toBeDefined();
      expect(fp1.sha256.length).toBe(64);
      expect(fp1.sha256).toBe(fp2.sha256);
      expect(fp1.sizeBytes).toBe(content.length);
      expect(fp2.sizeBytes).toBe(content.length);
      expect(fp1.fileName).not.toBe(fp2.fileName);
    } finally {
      await unlink(tmpFile1).catch(() => {});
      await unlink(tmpFile2).catch(() => {});
    }
  });

  it('detects different hashes for different video content', async () => {
    clearFingerprintCache();
    await writeFile(tmpFile1, Buffer.from('VIDEO_A'));
    await writeFile(tmpFile2, Buffer.from('VIDEO_B'));

    try {
      const fp1 = await getVideoFingerprint(tmpFile1);
      const fp2 = await getVideoFingerprint(tmpFile2);

      expect(fp1.sha256).not.toBe(fp2.sha256);
    } finally {
      await unlink(tmpFile1).catch(() => {});
      await unlink(tmpFile2).catch(() => {});
    }
  });
});
