import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

// The desktop bundle (apps/web/dist-desktop, CLIMBOS_UI=vite) served by the
// local server itself, on the same origin as the Supabase stand-in and the
// session cookie (stage 5): no interface process of its own. The same rules
// as the bundle's former server (apps/web/src/desktop/server/serve.mjs):
// files under the bundle only, hashed assets cached for good, every other path
// gets index.html (the router draws the page). Pages carry a Content Security
// Policy: the bundle's own scripts (and the before-paint script, by hash),
// connections to this server and to the error-tracking host only.

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
};

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

/** The origin error reports go to, from a Sentry/GlitchTip DSN (https://key@host/project), or null. */
export function reportOrigin(dsn: string | undefined | null): string | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** sha256 sources for the page's inline scripts (the before-paint script), as CSP wants them. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (m[1]!.trim()) out.push(`'sha256-${createHash("sha256").update(m[1]!).digest("base64")}'`);
  }
  return out;
}

/** The scheme the shell serves the bundle on in window mode (src-tauri/src/app_scheme.rs, stage 5 step 1). */
export const APP_SCHEME_ORIGIN = "climbos://localhost";

/**
 * The window's Content Security Policy for the bundle's pages. `scheme`: served on climbos:// by the shell (window
 * mode), where the page also reaches the shell's IPC (window dragging) and the scheme is named besides 'self'.
 */
export function contentSecurityPolicy(html: string, dsn?: string | null, opts: { scheme?: boolean } = {}): string {
  const report = reportOrigin(dsn);
  const self = opts.scheme ? "'self' climbos:" : "'self'";
  const ipc = opts.scheme ? " ipc: http://ipc.localhost" : "";
  return [
    `default-src ${self}`,
    `script-src ${self} 'wasm-unsafe-eval' ${inlineScriptHashes(html).join(" ")}`.trim(),
    // Tailwind and component libraries set style attributes.
    `style-src ${self} 'unsafe-inline'`,
    // Company logos and favicons come from the companies' own sites.
    `img-src ${self} data: blob: https:`,
    `font-src ${self} data:`,
    `connect-src ${self}${ipc}${report ? ` ${report}` : ""}`,
    `worker-src ${self} blob:`,
    `frame-src ${self}`,
    "object-src 'none'",
    `base-uri ${self}`,
    `form-action ${self}`,
    "frame-ancestors 'none'",
  ].join("; ");
}

export type StaticUi = { handle(req: IncomingMessage, res: ServerResponse, path: string, method: string): boolean };

/** Serves the bundle in `root` (index.html and assets/); `dsn` is the build's error-tracking address, if any. */
export function staticUi(root: string, dsn?: string | null): StaticUi {
  let cached: { html: Buffer; csp: string; mtime: number } | null = null;
  const index = () => {
    const file = join(root, "index.html");
    const mtime = statSync(file).mtimeMs;
    // Re-read when the bundle is rebuilt (development: the window picks it up on reload).
    if (!cached || cached.mtime !== mtime) {
      const html = readFileSync(file);
      cached = { html, csp: contentSecurityPolicy(html.toString("utf8"), dsn), mtime };
    }
    return cached;
  };
  const fileFor = (pathname: string): string | null => {
    if (pathname === "/" || pathname.endsWith("/")) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    const file = normalize(join(root, decoded));
    if (!file.startsWith(root + sep)) return null;
    try {
      return statSync(file).isFile() ? file : null;
    } catch {
      return null;
    }
  };
  return {
    handle(_req, res, path, method) {
      if (method !== "GET" && method !== "HEAD") return false;
      if (path === "/api/health") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: true, ui: "vite" }));
        return true;
      }
      const file = fileFor(path);
      if (file && !file.endsWith(`${sep}index.html`)) {
        const immutable = file.startsWith(join(root, "assets") + sep);
        res.writeHead(200, {
          ...SECURITY,
          "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
          "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        });
        if (method === "HEAD") res.end();
        else createReadStream(file).pipe(res);
        return true;
      }
      // An /api/ path the bundle has no twin for: not a page.
      if (path.startsWith("/api/")) {
        res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ message: "Not available in the desktop app." }));
        return true;
      }
      const page = index();
      res.writeHead(200, { ...SECURITY, "content-type": TYPES[".html"]!, "cache-control": "no-store", "content-security-policy": page.csp });
      res.end(method === "HEAD" ? undefined : page.html);
      return true;
    },
  };
}

/**
 * The desktop bundle beside the interface server's path (dist-web/apps/web/desktop) when the build is the bundle
 * alone (CLIMBOS_UI=vite): then the local server serves it and no interface process starts. Null for a Next.js or
 * hybrid build (next-server.js beside it), which still runs its server.
 */
export function bundleRoot(webServer: string): string | null {
  const dir = join(webServer, "..");
  try {
    if (statSync(join(dir, "next-server.js")).isFile()) return null;
  } catch {
    // No Next.js beside it.
  }
  try {
    return statSync(join(dir, "desktop", "index.html")).isFile() ? join(dir, "desktop") : null;
  } catch {
    return null;
  }
}
