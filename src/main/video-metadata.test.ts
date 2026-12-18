import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  formatDurationLabel,
  galleryLabelMatchesVideo,
  parseDurationLabelSeconds,
  parseGalleryLabelDate,
  parseVideoMetadata,
  readVideoMetadataFromFile,
} from './video-metadata.js';

function resolveSampleVideoPath(name: string): string {
  const direct = path.resolve('video-queue', name);
  if (existsSync(direct)) return direct;
  const archived = path.resolve('video-queue', 'archived-dirty', name);
  if (existsSync(archived)) return archived;
  return direct;
}

describe('video metadata parser', () => {
  it('formats durations exactly like the iPhone gallery labels', () => {
    expect(formatDurationLabel(9)).toBe('0:09');
    expect(formatDurationLabel(65)).toBe('1:05');
    expect(formatDurationLabel(755)).toBe('12:35');
  });

  it('parses duration labels from gallery text', () => {
    expect(parseDurationLabelSeconds('Миниатюра видео, длительность видео: 0:25, ЧЕТВЕРГ, ИЮЛЯ 30, 2026')).toBe(25);
    expect(parseDurationLabelSeconds('длительность видео: 12:35')).toBe(755);
    expect(parseDurationLabelSeconds('Видео, 23 сек.')).toBe(23);
    expect(parseDurationLabelSeconds('Video, 45 seconds')).toBe(45);
    expect(parseDurationLabelSeconds('no duration here')).toBeNull();
    expect(parseDurationLabelSeconds('видео: 1:60')).toBeNull();
  });

  it('parses gallery label dates in Russian and English', () => {
    expect(parseGalleryLabelDate('Миниатюра видео, длительность видео: 0:23, СУББОТА, МАЯ 23, 2026'))
      .toEqual({ year: 2026, month: 4, day: 23 });
    expect(parseGalleryLabelDate('thumbnail video, duration: 0:23, SATURDAY, MAY 23, 2026'))
      .toEqual({ year: 2026, month: 4, day: 23 });
    // Real Russian iOS 15 day-first format
    expect(parseGalleryLabelDate('Миниатюра видео, длительность видео: 0:23, 23 мая 2026 г.'))
      .toEqual({ year: 2026, month: 4, day: 23 });
    expect(parseGalleryLabelDate('Видео, 0:25, 14 сентября 2026 г.'))
      .toEqual({ year: 2026, month: 8, day: 14 });
    expect(parseGalleryLabelDate('Видео, 0:25, сегодня, 14:30'))
      .toEqual({ year: new Date().getFullYear(), month: new Date().getMonth(), day: new Date().getDate() });
    expect(parseGalleryLabelDate('no date here')).toBeNull();
  });

  it('parses real durations AND creation dates from the actual PC video queue', () => {
    const samples = ['IMG_2688.MOV', 'IMG_2689.MOV', 'IMG_2705.MOV'];
    for (const name of samples) {
      const samplePath = resolveSampleVideoPath(name);
      if (!existsSync(samplePath)) continue;
      const buffer = readFileSync(samplePath);
      const meta = parseVideoMetadata(buffer);
      expect(meta, `${name} must expose mvhd metadata`).not.toBeNull();
      expect(meta!.durationSeconds).toBeGreaterThan(5);
      expect(meta!.createdAt).not.toBeNull();
      // These clips were created 2026-08-30 (operator-provided fact).
      expect(meta!.createdAt!.toISOString()).toContain('2026-08-3');
    }
  });

  it('ignores orphaned mvhd inside mdat and reads real moov->mvhd duration (IMG_2672 bug regression)', () => {
    // Construct a synthetic MOV with ftyp (20B) + mdat (containing fake 10s mvhd) + moov (containing real 25s mvhd)
    const ftyp = Buffer.alloc(20);
    ftyp.writeUInt32BE(20, 0);
    ftyp.write('ftypqt  ', 4, 'ascii');

    const fakeMvhd = Buffer.alloc(32);
    fakeMvhd.writeUInt32BE(32, 0);
    fakeMvhd.write('mvhd', 4, 'ascii');
    fakeMvhd.writeUInt8(0, 8); // version 0
    fakeMvhd.writeUInt32BE(3870000000, 12); // creation
    fakeMvhd.writeUInt32BE(600, 20); // timescale = 600
    fakeMvhd.writeUInt32BE(6000, 24); // fake duration = 10s

    const mdatSize = 8 + fakeMvhd.length;
    const mdatHeader = Buffer.alloc(8);
    mdatHeader.writeUInt32BE(mdatSize, 0);
    mdatHeader.write('mdat', 4, 'ascii');

    const realMvhd = Buffer.alloc(32);
    realMvhd.writeUInt32BE(32, 0);
    realMvhd.write('mvhd', 4, 'ascii');
    realMvhd.writeUInt8(0, 8); // version 0
    realMvhd.writeUInt32BE(3875000000, 12); // creation
    realMvhd.writeUInt32BE(600, 20); // timescale = 600
    realMvhd.writeUInt32BE(15288, 24); // real duration = 25.48s -> rounds to 25s

    const moovSize = 8 + realMvhd.length;
    const moovHeader = Buffer.alloc(8);
    moovHeader.writeUInt32BE(moovSize, 0);
    moovHeader.write('moov', 4, 'ascii');

    const fullMov = Buffer.concat([ftyp, mdatHeader, fakeMvhd, moovHeader, realMvhd]);
    const meta = parseVideoMetadata(fullMov);
    expect(meta).not.toBeNull();
    expect(meta!.durationSeconds).toBe(25);
    expect(meta!.durationLabel).toBe('0:25');
  });

  it('returns null for buffers without an mvhd box', () => {
    expect(parseVideoMetadata(Buffer.from('not a video at all'))).toBeNull();
    expect(parseVideoMetadata(Buffer.alloc(0))).toBeNull();
  });

  it('reads only the bounded moov atom from disk for file metadata', async () => {
    const filePath = path.resolve('video-metadata-stream-reader.fixture.mov');
    const mvhd = Buffer.alloc(32);
    mvhd.writeUInt32BE(32, 0);
    mvhd.write('mvhd', 4, 'ascii');
    mvhd.writeUInt8(0, 8);
    mvhd.writeUInt32BE(600, 20);
    mvhd.writeUInt32BE(15288, 24);
    const moov = Buffer.alloc(8);
    moov.writeUInt32BE(8 + mvhd.length, 0);
    moov.write('moov', 4, 'ascii');
    const mediaPayload = Buffer.alloc(4 * 1024 * 1024, 0);
    const mdat = Buffer.alloc(8);
    mdat.writeUInt32BE(mediaPayload.length + mdat.length, 0);
    mdat.write('mdat', 4, 'ascii');
    await writeFile(filePath, Buffer.concat([mdat, mediaPayload, moov, mvhd]));
    try {
      const metadata = await readVideoMetadataFromFile(filePath);
      expect(metadata?.durationSeconds).toBe(25);
      expect(metadata?.durationLabel).toBe('0:25');
    } finally {
      await unlink(filePath).catch(() => {});
    }
  });

  it('matches a gallery label only when duration AND creation date agree', () => {
    // Self-contained 23-second MOV created on 2026-08-30.
    const mvhd = Buffer.alloc(32);
    mvhd.writeUInt32BE(32, 0);
    mvhd.write('mvhd', 4, 'ascii');
    mvhd.writeUInt32BE(Math.floor((Date.UTC(2026, 7, 30) - Date.UTC(1904, 0, 1)) / 1000), 12);
    mvhd.writeUInt32BE(600, 20);
    mvhd.writeUInt32BE(23 * 600, 24);
    const moov = Buffer.alloc(8);
    moov.writeUInt32BE(8 + mvhd.length, 0);
    moov.write('moov', 4, 'ascii');
    const buffer = Buffer.concat([moov, mvhd]);
    const meta = parseVideoMetadata(buffer)!;
    const created = meta.createdAt!;
    const months = ['ЯНВАРЯ', 'ФЕВРАЛЯ', 'МАРТА', 'АПРЕЛЯ', 'МАЯ', 'ИЮНЯ', 'ИЮЛЯ', 'АВГУСТА', 'СЕНТЯБРЯ', 'ОКТЯБРЯ', 'НОЯБРЯ', 'ДЕКАБРЯ'];
    const matchingLabel = `Миниатюра видео, длительность видео: ${meta.durationLabel}, ${months[created.getUTCMonth()]} ${created.getUTCDate()}, ${created.getUTCFullYear()}`;
    expect(galleryLabelMatchesVideo(matchingLabel, meta)).toBe(true);

    // Same duration but a DIFFERENT day -> must NOT match (the false positive
    // that shipped a wrong video in the operator's test).
    const wrongDayLabel = `Миниатюра видео, длительность видео: ${meta.durationLabel}, МАЯ 23, 2026`;
    expect(galleryLabelMatchesVideo(wrongDayLabel, meta)).toBe(false);
  });

  it('refuses duration-only matches when the PC file has no creation date', () => {
    const noDate = { durationSeconds: 23, createdAt: null };
    expect(galleryLabelMatchesVideo('длительность видео: 0:23, МАЯ 23, 2026', noDate)).toBe(false);
  });
});
