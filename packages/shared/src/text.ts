/**
 * Small string helpers that replace regular expressions which take quadratic time on hostile input.
 * `s.replace(/\/+$/, "")` looks harmless, but on a long run of slashes that does not end the string the engine
 * retries the run from every position (a request path like "////...x" in the session guard reached it).
 */

/** The string without the slashes it ends with ("https://a.b///" -> "https://a.b"). Linear time. */
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 0x2f) end--;
  return end === s.length ? s : s.slice(0, end);
}

/** The text with every character a regular expression treats specially escaped, to match it literally. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
