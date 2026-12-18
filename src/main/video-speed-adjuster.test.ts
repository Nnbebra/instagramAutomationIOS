import { describe, expect, it } from 'vitest';
import { calculateSpeedFactor, buildFfmpegSpeedArgs } from './video-speed-adjuster.js';

describe('video-speed-adjuster', () => {
  it('does not speed up videos at or below threshold', () => {
    expect(calculateSpeedFactor(15, 18)).toBe(1.0);
    expect(calculateSpeedFactor(18, 18)).toBe(1.0);
  });

  it('calculates 1.3x speed factor for medium videos', () => {
    expect(calculateSpeedFactor(22, 18)).toBe(1.3);
    expect(calculateSpeedFactor(26, 18)).toBe(1.3);
  });

  it('calculates 1.4x speed factor for long videos (> 26s)', () => {
    expect(calculateSpeedFactor(27, 18)).toBe(1.4);
    expect(calculateSpeedFactor(30, 18)).toBe(1.4);
  });

  it('builds valid ffmpeg filter arguments', () => {
    const args = buildFfmpegSpeedArgs('input.mp4', 'output.mp4', 1.35);
    expect(args).toContain('-i');
    expect(args).toContain('input.mp4');
    expect(args).toContain('output.mp4');
    expect(args.some(a => a.includes('setpts=') && a.includes('atempo='))).toBe(true);
  });
});
