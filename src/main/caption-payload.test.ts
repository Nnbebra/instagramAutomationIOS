import { describe, expect, it } from 'vitest';
import { defaultCaptionTags, generateTestCaption } from './caption-payload.js';

describe('generateTestCaption', () => {
  it('creates APP IN BIO with unique configured CS2 tags', () => {
    const caption = generateTestCaption(() => 0.25);
    const parts = caption.split(' ');
    const tags = parts.slice(3);

    expect(parts.slice(0, 3).join(' ')).toBe('APP IN BIO');
    expect(tags.length).toBeGreaterThanOrEqual(3);
    expect(tags.length).toBeLessThanOrEqual(6);
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags.every(tag => defaultCaptionTags.includes(tag as never))).toBe(true);
  });

  it('varies the selected tags for different random sequences', () => {
    const first = sequenceRandom([0, 0, 0, 0, 0, 0, 0, 0]);
    const second = sequenceRandom([0.99, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3]);
    expect(generateTestCaption(first)).not.toBe(generateTestCaption(second));
  });
});

function sequenceRandom(values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length] ?? 0;
}
