import { describe, expect, it, vi } from 'vitest';
import { resolveInstagramPostId } from './instagram-post-link.js';

describe('Instagram share links', () => {
  it('resolves an Instagram redirect to a canonical post ID', async () => {
    const request = vi.fn(async () => new Response(null, { status: 302, headers: { location: '/reel/ABCD1234/?x=1' } }));
    expect(await resolveInstagramPostId('https://www.instagram.com/share/reel/xyz', new AbortController().signal, request as typeof fetch)).toBe('ABCD1234');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('never follows a redirect outside Instagram', async () => {
    const request = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://example.com/reel/ABCD1234/' } }));
    expect(await resolveInstagramPostId('https://www.instagram.com/share/reel/xyz', new AbortController().signal, request as typeof fetch)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
