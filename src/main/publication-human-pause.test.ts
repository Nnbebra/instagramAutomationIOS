import { describe, expect, it } from 'vitest';
import { captionTypingChunks, humanPauseMs } from './publication-human-pause.js';

describe('publication human pause profiles', () => {
  it('keeps UI pauses independent and within the configured ranges', () => {
    expect(humanPauseMs('beforeTap', () => 0)).toBe(350);
    expect(humanPauseMs('beforeTap', () => 1)).toBeLessThanOrEqual(700);
    expect(humanPauseMs('afterTransition', () => 0.5)).toBe(1_150);
    expect(humanPauseMs('beforeShare', () => 0)).toBe(1_000);
    expect(humanPauseMs('captionTyping', () => 1)).toBeLessThanOrEqual(110);
  });
  it('splits captions on word boundaries while preserving exact whitespace', () => {
    const caption = '4.2x profit in 6s. App in bio. #cs2 #counterstrike2 #cs2clips';
    expect(captionTypingChunks(caption).join('')).toBe(caption);
    expect(captionTypingChunks(caption).some(chunk => chunk.trim() === '#counterstrike2')).toBe(true);
  });
});
