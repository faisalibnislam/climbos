// Any origin works here: it only anchors relative paths so we can see where they resolve.
const BASE = "https://climbos.invalid";

/**
 * Only allow redirects to paths on this site, so a sign-in link can't send people elsewhere.
 * Returns a path (with query and hash), never a full URL.
 */
export function safeNext(next: string | null | undefined, fallback = "/app"): string {
  if (!next || typeof next !== "string" || next.length > 2048) return fallback;
  // Browsers drop tabs and newlines inside URLs and treat "\" like "/", which turns
  // "/\t/evil.com" or "/\evil.com" into "//evil.com". Refuse those characters outright,
  // raw or percent-encoded.
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return fallback;
  if (/%(?:[01][0-9a-f]|7f|5c)/i.test(next)) return fallback;
  if (!next.startsWith("/") || next.startsWith("//")) return fallback;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // A path that normalises to "//host" would be read as another site by the redirect.
  if (path.startsWith("//")) return fallback;
  return path;
}
