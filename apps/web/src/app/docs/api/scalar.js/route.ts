import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Serves Scalar's standalone browser bundle (MIT, @scalar/api-reference,
// pinned in package.json) from our own origin, so the API reference works
// under the site's Content-Security-Policy (script-src 'self').
// The bundle isn't in the package's exports, so it is read from node_modules
// (the app's directory when run with `next dev` / `next start`).
const FILE = join("node_modules", "@scalar", "api-reference", "dist", "browser", "standalone.js");

let bundle: Promise<Buffer> | null = null;
const load = () =>
  (bundle ??= readFile(join(process.cwd(), FILE)).catch(() => readFile(join(process.cwd(), "apps", "web", FILE))));

export async function GET() {
  try {
    return new Response(new Uint8Array(await load()), {
      // The page asks for ?v=<version>, so a year is safe; Vercel's edge serves it after the
      // first request, so the function doesn't read 3 MB from disk on every visit.
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        "cdn-cache-control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    bundle = null;
    return new Response("// Scalar is not installed.", { status: 503, headers: { "content-type": "text/javascript" } });
  }
}
