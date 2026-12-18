import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';

const execFileAsync = promisify(execFile);

export interface VideoSpeedAdjustmentResult {
  originalPath: string;
  outputPath: string;
  originalDurationSeconds: number;
  newDurationSeconds: number;
  speedFactor: number;
  speedApplied: boolean;
  message: string;
}

export interface VideoSpeedOptions {
  minDurationToSpeedup?: number; // e.g. 18s: videos longer than this will be sped up
  targetSpeedFactor?: number; // e.g. 1.3 or 1.4 (default 1.35)
  outputDirectory?: string;
  ffmpegBinary?: string;
  ffprobeBinary?: string;
}

export function calculateSpeedFactor(durationSeconds: number, minThreshold = 18): number {
  if (durationSeconds <= minThreshold) {
    return 1.0;
  }
  // Videos between 18s and 26s: 1.3x; above 26s: 1.4x
  if (durationSeconds > 26) {
    return 1.4;
  }
  return 1.3;
}

export function buildFfmpegSpeedArgs(inputPath: string, outputPath: string, factor: number): string[] {
  // factor e.g. 1.35: video pts is divided by factor, audio tempo is multiplied by factor.
  // Scale down >1080p videos (e.g. 4K 2160x3840) to 1080p so iOS Photos (`UIVideoAtPathIsCompatibleWithSavedPhotosAlbum`)
  // and Instagram Reels (native 1080x1920) accept them without rejection or re-compression artifacts.
  const ptsFactor = (1 / factor).toFixed(4);
  const audioTempo = factor.toFixed(4);
  return [
    '-i', inputPath,
    '-filter_complex', `[0:v]setpts=${ptsFactor}*PTS,scale='min(1080,iw)':-2[v];[0:a]atempo=${audioTempo}[a]`,
    '-map', '[v]',
    '-map', '[a]',
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '20',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    '-y',
    outputPath,
  ];
}

export async function probeVideoDuration(videoPath: string, ffprobeBinary = 'ffprobe'): Promise<number> {
  try {
    const { stdout } = await execFileAsync(ffprobeBinary, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ]);
    const parsed = parseFloat(stdout.trim());
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

export async function adjustVideoSpeedIfNeeded(
  videoPath: string,
  options: VideoSpeedOptions = {},
): Promise<VideoSpeedAdjustmentResult> {
  const minThreshold = options.minDurationToSpeedup ?? 18;
  const ffprobe = options.ffprobeBinary ?? (process.platform === 'win32' ? 'ffprobe' : '/usr/bin/ffprobe');
  const ffmpeg = options.ffmpegBinary ?? (process.platform === 'win32' ? 'ffmpeg' : '/usr/bin/ffmpeg');

  const duration = await probeVideoDuration(videoPath, ffprobe);
  const speedFactor = options.targetSpeedFactor ?? calculateSpeedFactor(duration, minThreshold);

  if (speedFactor <= 1.0 || duration <= minThreshold) {
    return {
      originalPath: videoPath,
      outputPath: videoPath,
      originalDurationSeconds: duration,
      newDurationSeconds: duration,
      speedFactor: 1.0,
      speedApplied: false,
      message: `Duration ${duration.toFixed(1)}s is within limit (<= ${minThreshold}s). No speedup needed.`,
    };
  }

  const outDir = options.outputDirectory ?? path.join(path.dirname(videoPath), 'speed-adjusted');
  await mkdir(outDir, { recursive: true });

  const ext = path.extname(videoPath);
  const baseName = path.basename(videoPath, ext);
  const outputPath = path.join(outDir, `${baseName}_speed_${speedFactor.toFixed(1)}x${ext}`);

  // If already processed and file exists and has size > 0, reuse
  if (existsSync(outputPath)) {
    const cachedDuration = await probeVideoDuration(outputPath, ffprobe);
    if (cachedDuration > 0) {
      return {
        originalPath: videoPath,
        outputPath,
        originalDurationSeconds: duration,
        newDurationSeconds: cachedDuration,
        speedFactor,
        speedApplied: true,
        message: `Reused cached speed-adjusted video (${cachedDuration.toFixed(1)}s, ${speedFactor}x).`,
      };
    }
  }

  const args = buildFfmpegSpeedArgs(videoPath, outputPath, speedFactor);
  try {
    await execFileAsync(ffmpeg, args);
    const newDuration = await probeVideoDuration(outputPath, ffprobe);
    return {
      originalPath: videoPath,
      outputPath,
      originalDurationSeconds: duration,
      newDurationSeconds: newDuration || duration / speedFactor,
      speedFactor,
      speedApplied: true,
      message: `Sped up video by ${speedFactor}x (${duration.toFixed(1)}s -> ${(newDuration || duration / speedFactor).toFixed(1)}s).`,
    };
  } catch (err: any) {
    // If ffmpeg fails, fallback gracefully to original
    return {
      originalPath: videoPath,
      outputPath: videoPath,
      originalDurationSeconds: duration,
      newDurationSeconds: duration,
      speedFactor: 1.0,
      speedApplied: false,
      message: `Speed adjustment error: ${err.message}. Falling back to original.`,
    };
  }
}
