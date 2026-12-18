import { describe, expect, it } from 'vitest';
import { instagramPostIdFromLink } from './instagram-post-link.js';

describe('Instagram post links', () => {
  it('keeps the shortcode and ignores tracking parameters', () => {
    expect(instagramPostIdFromLink('https://www.instagram.com/reel/ABC_123-z/?igsh=tracking')).toBe('ABC_123-z');
    expect(instagramPostIdFromLink('https://instagram.com/p/ABC_123-z/')).toBe('ABC_123-z');
  });
  it('does not infer identity from redirects, untrusted hosts or malformed links', () => {
    for (const value of ['https://instagram.com/share/reel/abc123/', 'https://instagram.com.evil.example/reel/abc123/',
      'http://instagram.com/reel/abc123/', 'https://instagram.com/reel/ab/', 'not a URL']) {
      expect(instagramPostIdFromLink(value)).toBeNull();
    }
  });
});
