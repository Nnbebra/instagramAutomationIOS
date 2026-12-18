/** Extract a stable post shortcode; share redirects are not post identity. */
export function instagramPostIdFromLink(text: string): string | null {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname.toLowerCase())
      || url.username || url.password || url.port) return null;
  const match = /^\/(?:reel|reels|p)\/([A-Za-z0-9_-]{5,32})\/?$/u.exec(url.pathname);
  return match?.[1] ?? null;
}

/** Resolve Instagram's share links only through HTTPS redirects on Instagram itself. */
export async function resolveInstagramPostId(text: string, signal: AbortSignal,
  request: typeof fetch = fetch): Promise<string | null> {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return null; }
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname.toLowerCase())
      || url.username || url.password || url.port) return null;
    const id = instagramPostIdFromLink(url.href);
    if (id) return id;
    if (redirects === 4 || !url.pathname.startsWith('/share/')) return null;
    signal.throwIfAborted();
    const response = await request(url, { redirect: 'manual', signal });
    if (response.status < 300 || response.status >= 400) return null;
    const location = response.headers.get('location');
    if (!location) return null;
    try { url = new URL(location, url); } catch { return null; }
  }
  return null;
}
