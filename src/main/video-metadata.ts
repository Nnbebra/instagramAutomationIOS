import { open } from 'node:fs/promises';

/**
 * Minimal MP4/MOV metadata parser — reads duration AND creation date straight
 * from the `mvhd` box without any external dependency.
 *
 * Identity matching rationale: the iPhone gallery exposes each asset's
 * DURATION ("длительность видео: 0:23") and CREATION DATE ("СУББОТА, МАЯ 23,
 * 2026") in its accessibility labels, while the PC queue only has files.
 * Duration alone is NOT unique (many clips share 0:23) — the pair
 * (duration, creation date) is the reliable identity anchor.
 */

export interface VideoMetadata {
  /** Duration in whole seconds, rounded (gallery labels show m:ss). */
  durationSeconds: number;
  /** Duration formatted as m:ss (gallery label format). */
  durationLabel: string;
  /** Creation timestamp from mvhd (Mac epoch 1904), or null when absent. */
  createdAt: Date | null;
}

const MAC_EPOCH_OFFSET_MS = Date.UTC(1904, 0, 1);

/**
 * Parse duration + creation date from an MP4/MOV/M4V buffer by locating the
 * `mvhd` box. Supports version 0 (32-bit) and version 1 (64-bit) layouts.
 * Returns null when the box cannot be found (corrupt/unsupported file).
 */
export function parseVideoMetadata(buffer: Buffer): VideoMetadata | null {
  const mvhd = findMvhdFields(buffer);
  if (!mvhd) return null;
  const { timescale, duration, creationSeconds } = mvhd;
  if (!timescale || duration <= 0) return null;
  const durationSeconds = Math.round(duration / timescale);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const createdAt = creationSeconds > 0
    ? new Date(MAC_EPOCH_OFFSET_MS + creationSeconds * 1_000)
    : null;
  return {
    durationSeconds,
    durationLabel: formatDurationLabel(durationSeconds),
    createdAt,
  };
}

/** Reads only MP4/MOV container headers and the bounded `moov` atom from disk. */
export async function readVideoMetadataFromFile(filePath: string, maxMoovBytes = 64 * 1024 * 1024): Promise<VideoMetadata | null> {
  const file = await open(filePath, 'r');
  try {
    const fileSize = (await file.stat()).size;
    let offset = 0;
    while (offset + 8 <= fileSize) {
      const header = Buffer.alloc(16);
      const initial = await file.read(header, 0, 8, offset);
      if (initial.bytesRead < 8) return null;
      let atomSize = header.readUInt32BE(0);
      const atomType = header.subarray(4, 8).toString('ascii');
      let headerSize = 8;
      if (atomSize === 1) {
        const extended = await file.read(header, 8, 8, offset + 8);
        if (extended.bytesRead < 8) return null;
        atomSize = header.readUInt32BE(8) * 0x1_0000_0000 + header.readUInt32BE(12);
        headerSize = 16;
      } else if (atomSize === 0) {
        atomSize = fileSize - offset;
      }
      if (!Number.isSafeInteger(atomSize) || atomSize < headerSize || offset + atomSize > fileSize) return null;
      if (atomType === 'moov') {
        if (atomSize > maxMoovBytes) return null;
        const atom = Buffer.alloc(atomSize);
        const read = await file.read(atom, 0, atomSize, offset);
        if (read.bytesRead !== atomSize) return null;
        return parseVideoMetadata(atom);
      }
      offset += atomSize;
    }
    return null;
  } finally {
    await file.close();
  }
}

/**
 * Backwards-compatible duration-only helper.
 */
export function parseVideoDuration(buffer: Buffer): VideoMetadata | null {
  return parseVideoMetadata(buffer);
}

interface MvhdFields {
  timescale: number;
  duration: number;
  creationSeconds: number;
}

function parseMvhdPayloadAt(buffer: Buffer, typeOffset: number): MvhdFields | null {
  const payload = typeOffset + 4;
  if (payload + 4 > buffer.length) return null;
  const version = buffer.readUInt8(payload);
  // version 0: creation(4) modification(4) timescale(4) duration(4)
  // version 1: creation(8) modification(8) timescale(4) duration(8)
  if (version === 0 && payload + 20 <= buffer.length) {
    const creationSeconds = buffer.readUInt32BE(payload + 4);
    const timescale = buffer.readUInt32BE(payload + 12);
    const duration = buffer.readUInt32BE(payload + 16);
    if (timescale > 0 && duration > 0 && duration !== 0xFFFFFFFF) {
      return { timescale, duration, creationSeconds };
    }
  } else if (version === 1 && payload + 32 <= buffer.length) {
    const creationHi = buffer.readUInt32BE(payload + 4);
    const creationLo = buffer.readUInt32BE(payload + 8);
    const creationSeconds = creationHi * 0x1_0000_0000 + creationLo;
    const timescale = buffer.readUInt32BE(payload + 20);
    const durationHi = buffer.readUInt32BE(payload + 24);
    const durationLo = buffer.readUInt32BE(payload + 28);
    const duration = durationHi * 0x1_0000_0000 + durationLo;
    if (timescale > 0 && duration > 0) {
      return { timescale, duration, creationSeconds };
    }
  }
  return null;
}

const TOP_LEVEL_ATOM_TYPES = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'meta']);

function findMvhdFields(buffer: Buffer): MvhdFields | null {
  const marker = Buffer.from('mvhd', 'ascii');

  // 1. Fast & exact path: walk top-level MP4/MOV boxes so we never false-match
  // an orphaned `mvhd` inside `mdat` media payload (e.g. IMG_2672.MOV).
  if (buffer.length >= 8) {
    const firstType = buffer.subarray(4, 8).toString('ascii');
    if (TOP_LEVEL_ATOM_TYPES.has(firstType)) {
      let pos = 0;
      while (pos + 8 <= buffer.length) {
        let boxSize = buffer.readUInt32BE(pos);
        const boxType = buffer.subarray(pos + 4, pos + 8).toString('ascii');
        let headerSize = 8;
        if (boxSize === 1) {
          if (pos + 16 > buffer.length) break;
          const hi = buffer.readUInt32BE(pos + 8);
          const lo = buffer.readUInt32BE(pos + 12);
          boxSize = hi * 0x1_0000_0000 + lo;
          headerSize = 16;
        } else if (boxSize === 0) {
          boxSize = buffer.length - pos;
        }
        if (boxSize < headerSize || pos + boxSize > buffer.length) break;

        if (boxType === 'moov') {
          const moovSlice = buffer.subarray(pos + headerSize, pos + boxSize);
          let mvhdOffset = moovSlice.indexOf(marker);
          while (mvhdOffset !== -1) {
            const parsed = parseMvhdPayloadAt(moovSlice, mvhdOffset);
            if (parsed) return parsed;
            mvhdOffset = moovSlice.indexOf(marker, mvhdOffset + 4);
          }
        }
        pos += boxSize;
      }
    }
  }

  // 2. Fallback linear scan (supports synthetic test buffers without top-level boxes).
  // Prefer the last valid `mvhd` box in the buffer because QuickTime `.MOV` files
  // place the active `moov` header at the end of the file.
  let offset = buffer.indexOf(marker);
  let lastValid: MvhdFields | null = null;
  while (offset !== -1) {
    const parsed = parseMvhdPayloadAt(buffer, offset);
    if (parsed) {
      lastValid = parsed;
    }
    offset = buffer.indexOf(marker, offset + 4);
  }
  return lastValid;
}

/** 755 -> "12:35"; 65 -> "1:05"; 9 -> "0:09" (gallery label format). */
export function formatDurationLabel(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Parse a duration label like "0:25" / "12:35" from gallery text.
 * Returns whole seconds or null when the text has no duration.
 */
export function parseDurationLabelSeconds(text: string): number | null {
  const match = /(?:^|[^\d:])(\d{1,3}):(\d{2})(?:[^\d:]|$)/u.exec(text);
  if (match) {
    const minutes = Number.parseInt(match[1]!, 10);
    const seconds = Number.parseInt(match[2]!, 10);
    if (!Number.isNaN(minutes) && !Number.isNaN(seconds) && seconds < 60) {
      return minutes * 60 + seconds;
    }
  }

  // Secondary fallback: "23 сек", "23 sec", "23 секунды", "23 seconds"
  const secMatch = /(?:^|[^\d])(\d{1,4})\s*(?:сек(?:унд[а-я]*)?|sec(?:onds?)?)(?:[^\d]|$)/iu.exec(text);
  if (secMatch) {
    const totalSec = Number.parseInt(secMatch[1]!, 10);
    if (!Number.isNaN(totalSec) && totalSec > 0 && totalSec < 7200) {
      return totalSec;
    }
  }

  return null;
}

const RUSSIAN_MONTHS: Record<string, number> = {
  'январ': 0, 'феврал': 1, 'март': 2, 'апрел': 3, 'ма': 4, 'июн': 5,
  'июл': 6, 'август': 7, 'сентябр': 8, 'октябр': 9, 'ноябр': 10, 'декабр': 11,
  'авг': 7, 'сент': 8, 'окт': 9, 'нояб': 10, 'дек': 11, 'янв': 0, 'фев': 1,
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
  jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

/**
 * Parse the creation date from a gallery cell label in Russian or English:
 * - "Миниатюра видео, длительность видео: 0:23, 23 мая 2026 г." (Russian day-first)
 * - "Миниатюра видео, длительность видео: 0:23, СУББОТА, МАЯ 23, 2026" (month-first)
 * - "thumbnail video, duration: 0:23, SATURDAY, MAY 23, 2026"
 * - Relative labels: "сегодня", "вчера", "today", "yesterday"
 */
export function parseGalleryLabelDate(text: string): { year: number; month: number; day: number } | null {
  const upper = text.toUpperCase();

  // 1. Relative dates
  if (upper.includes('СЕГОДНЯ') || upper.includes('TODAY')) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
  }
  if (upper.includes('ВЧЕРА') || upper.includes('YESTERDAY')) {
    const yesterday = new Date(Date.now() - 86_400_000);
    return { year: yesterday.getFullYear(), month: yesterday.getMonth(), day: yesterday.getDate() };
  }

  // 2. Russian day-first format: e.g. "23 МАЯ 2026", "14 СЕНТЯБРЯ 2026 Г."
  const dayFirstMatch = /(?:^|[^\d])(\d{1,2})\s+([А-ЯЁA-Z]+)\.?,?\s+(\d{4})/u.exec(upper);
  if (dayFirstMatch) {
    const day = Number.parseInt(dayFirstMatch[1]!, 10);
    const monthToken = dayFirstMatch[2]!;
    const year = Number.parseInt(dayFirstMatch[3]!, 10);
    if (!Number.isNaN(day) && !Number.isNaN(year)) {
      const monthKey = Object.keys(RUSSIAN_MONTHS).find(key => monthToken.startsWith(key.toUpperCase()));
      if (monthKey) {
        return { year, month: RUSSIAN_MONTHS[monthKey]!, day };
      }
    }
  }

  // 3. Month-first format: e.g. "МАЯ 23, 2026", "MAY 23, 2026"
  const monthFirstMatch = /([А-ЯЁA-Z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/u.exec(upper);
  if (monthFirstMatch) {
    const monthToken = monthFirstMatch[1]!;
    const day = Number.parseInt(monthFirstMatch[2]!, 10);
    const year = Number.parseInt(monthFirstMatch[3]!, 10);
    if (!Number.isNaN(day) && !Number.isNaN(year)) {
      const monthKey = Object.keys(RUSSIAN_MONTHS).find(key => monthToken.startsWith(key.toUpperCase()));
      if (monthKey) {
        return { year, month: RUSSIAN_MONTHS[monthKey]!, day };
      }
    }
  }

  // 4. Numeric date format: e.g. "23.05.2026" or "23/05/2026"
  const numMatch = /(\d{1,2})[./-](\d{1,2})[./-](\d{4})/u.exec(upper);
  if (numMatch) {
    const day = Number.parseInt(numMatch[1]!, 10);
    const month = Number.parseInt(numMatch[2]!, 10) - 1;
    const year = Number.parseInt(numMatch[3]!, 10);
    if (!Number.isNaN(day) && !Number.isNaN(month) && !Number.isNaN(year) && month >= 0 && month <= 11) {
      return { year, month, day };
    }
  }

  return null;
}

/**
 * Identity check between the PC file and a gallery cell label.
 * Duration must match (within ±1s for timescale rounding).
 * When creation dates are available on both sides, they must agree within ±2 calendar days.
 * If cell text has no date (common on iOS Photos cells), matching duration qualifies the asset.
 */
export function galleryLabelMatchesVideo(
  labelText: string,
  video: { durationSeconds: number; createdAt: Date | null },
): boolean {
  const cellDuration = parseDurationLabelSeconds(labelText);
  if (cellDuration === null) return false;
  // Match duration within ±1s for fractional/rounding differences
  if (Math.abs(cellDuration - video.durationSeconds) > 1) return false;

  const cellDate = parseGalleryLabelDate(labelText);
  if (cellDate) {
    if (!video.createdAt) return false;
    const utc = Date.UTC(cellDate.year, cellDate.month, cellDate.day);
    const createdUtc = Date.UTC(
      video.createdAt.getUTCFullYear(),
      video.createdAt.getUTCMonth(),
      video.createdAt.getUTCDate(),
    );
    const dayMs = 24 * 60 * 60 * 1000;
    return Math.abs(utc - createdUtc) <= 2 * dayMs;
  }

  // When cell doesn't expose a date, duration match is valid
  return true;
}

