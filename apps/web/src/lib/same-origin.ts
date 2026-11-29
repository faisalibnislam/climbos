/**
 * True when a request was started from a climbOS page (not a link on another site).
 * Browsers send Sec-Fetch-Site on every request; older ones fall back to Origin or Referer.
 */
export function fromThisSite(headers: Headers, origin: string): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const from = headers.get("origin") ?? headers.get("referer");
  if (!from) return false;
  try {
    return new URL(from).origin === origin;
  } catch {
    return false;
  }
}
