import { describe, expect, it } from 'vitest';
import { instagramSelectors } from './instagram-selectors.js';
import { classifyReelsAction } from './reels-engagement-verification.js';

describe('Reels engagement action classification', () => {
  it('classifies the scoped Reels selectors', () => {
    expect(classifyReelsAction(instagramSelectors.reels.like)).toBe('like');
    expect(classifyReelsAction(instagramSelectors.reels.likeScoped)).toBe('like');
    expect(classifyReelsAction(instagramSelectors.reels.repost)).toBe('repost');
    expect(classifyReelsAction(instagramSelectors.reels.repostScoped)).toBe('repost');
    expect(classifyReelsAction(instagramSelectors.reels.send)).toBe('share-sheet');
    expect(classifyReelsAction('~unknown')).toBe('unknown');
  });

  it('uses the Instagram 410 selected value for an active like', () => {
    expect(instagramSelectors.reels.likeActive).toContain('name == "like-button" AND value == "1"');
  });
});
