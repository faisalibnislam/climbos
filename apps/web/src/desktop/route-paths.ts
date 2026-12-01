// How a folder under src/app becomes a route, shared by the router
// (./routes.tsx) and the build (vite.desktop.config.ts writes routes.json for
// the local server's hybrid mode). No React here.

/** A route segment from a folder name, or null to skip the folder. */
export function segmentOf(folder: string): { path?: string; id?: string; splat?: string } | null {
  if (folder.startsWith("@") || folder.startsWith("_")) return null;
  if (/^\(.+\)$/.test(folder)) return { id: folder };
  const catchAll = /^\[\[?\.\.\.(.+?)\]\]?$/.exec(folder);
  if (catchAll) return { path: "$", splat: catchAll[1]! };
  const param = /^\[(.+)\]$/.exec(folder);
  if (param) return { path: `$${param[1]}` };
  return { path: folder };
}

/** Folders under src/app for a file: "../app/app/[slug]/page.desktop.tsx" → ["app", "[slug]"]. */
export function foldersOf(file: string, leaf: string): string[] {
  const normal = file.split("\\").join("/");
  const at = normal.indexOf("/app/");
  let rel = at < 0 ? normal : normal.slice(at + "/app/".length);
  if (rel === leaf) return [];
  if (rel.endsWith(`/${leaf}`)) rel = rel.slice(0, -leaf.length - 1);
  return rel ? rel.split("/") : [];
}

/** The URL pattern of a page's folders ("/app/:slug/settings/team"; a catch-all is "*"), or null when a folder is skipped. */
export function patternOf(folders: string[]): string | null {
  let path = "";
  for (const f of folders) {
    const seg = segmentOf(f);
    if (!seg) return null;
    if (seg.id) continue;
    path += `/${seg.path === "$" ? "*" : seg.path!.replace(/^\$/, ":")}`;
  }
  return path || "/";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does a URL path match a pattern from patternOf()? */
export function matchesPattern(pattern: string, pathname: string): boolean {
  const body = pattern
    .split("/")
    .map((s) => (s === "*" ? ".+" : s.startsWith(":") ? "[^/]+" : escape(s)))
    .join("/");
  return new RegExp(`^${body}/?$`).test(pathname);
}
