/** Request header the proxy sets to the page's path (see proxy.ts). */
export const PATH_HEADER = "x-climbos-path";

/** The workspace slug in an /app/<slug>/... path, or null. */
export function slugFromPath(path: string | null | undefined): string | null {
  const m = /^\/app\/([^/?#]+)/.exec(path ?? "");
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}
