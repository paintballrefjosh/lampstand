/**
 * The host of a media address in user-written Markdown that points outside this site, or null for one of ours
 * (`/api/...`, a relative path, `data:`, `blob:`). The page policy (`img-src 'self' data: blob:`, middleware.ts and the
 * Caddyfile) does not load pictures from other sites: one would tell that site who opened the page and when. Such an
 * image is shown as a link instead of a broken picture.
 */
export function outsideMediaHost(src: string): string | null {
  const s = src.trim();
  if (!/^(https?:)?\/\//i.test(s)) return null;
  try {
    return new URL(s, "https://this-site.invalid").host || null;
  } catch {
    return null;
  }
}
