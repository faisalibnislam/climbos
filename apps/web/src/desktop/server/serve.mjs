// The Mac app's interface server for the desktop bundle (stage 4). The build
// (apps/mac/scripts/build-web.mjs with CLIMBOS_UI=vite or hybrid) copies this
// to dist-web/apps/web/server.js, where the engine starts it exactly as it
// starts Next.js's server today (PORT, HOSTNAME; it checks /api/health), and
// the engine's local server proxies every non-Supabase request here. So the
// engine doesn't change: the bundle is served on the same origin as the local
// Supabase stand-in and the session cookie.
//
// - vite:   every page comes from the bundle (desktop/); a page that hasn't
//           moved shows "hasn't moved yet".
// - hybrid: next-server.js (Next.js's own server.js, renamed) runs beside it;
//           the moved pages (desktop/routes.json) come from the bundle and
//           everything else (other pages, /api, /auth, server actions) from
//           Next.js, so every page works while conversion goes on.
//
// Plain Node, no dependencies (it ships inside the app bundle).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, createReadStream } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "desktop");
const nextServer = join(here, "next-server.js");
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOSTNAME ?? "127.0.0.1";

const TYPES = {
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
  ".webmanifest": "application/manifest+json",
};

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

// Read per request: small, and a rebuilt bundle is picked up without restarting.
const indexHtml = () => readFileSync(join(root, "index.html"));
const patterns = (() => {
  try {
    return JSON.parse(readFileSync(join(root, "routes.json"), "utf8")).patterns ?? [];
  } catch {
    return [];
  }
})();

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const matchers = patterns.map(
  (p) =>
    new RegExp(
      `^${p
        .split("/")
        .map((s) => (s === "*" ? ".+" : s.startsWith(":") ? "[^/]+" : escape(s)))
        .join("/")}/?$`,
    ),
);
const converted = (pathname) => matchers.some((re) => re.test(pathname));

/** A file in the bundle for this path, or null (never outside desktop/). */
function staticFile(pathname) {
  if (pathname === "/" || pathname.endsWith("/")) return null;
  let decoded;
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
}

function sendFile(res, file, method) {
  const immutable = file.startsWith(join(root, "assets") + sep);
  res.writeHead(200, {
    ...SECURITY,
    "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

function sendIndex(res, method) {
  res.writeHead(200, { ...SECURITY, "content-type": TYPES[".html"], "cache-control": "no-store" });
  res.end(method === "HEAD" ? undefined : indexHtml());
}

// ---- hybrid: Next.js beside the bundle ----

let nextPort = null;
let nextReady = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function answers(p) {
  return new Promise((resolve) => {
    const r = request({ host: "127.0.0.1", port: p, path: "/api/health", method: "GET", timeout: 1000 }, (res) => {
      res.resume();
      resolve(true);
    });
    r.on("error", () => resolve(false));
    r.on("timeout", () => {
      r.destroy();
      resolve(false);
    });
    r.end();
  });
}

async function startNext() {
  nextPort = await freePort();
  const child = spawn(process.execPath, [nextServer], {
    cwd: here,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PORT: String(nextPort), HOSTNAME: "127.0.0.1" },
  });
  // The interface server and Next.js stop together (the engine watches this process).
  child.once("exit", (code) => {
    process.stderr.write(`[interface] Next.js stopped (code ${code ?? "none"})\n`);
    process.exit(code ?? 1);
  });
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => {
    child.kill(sig);
    process.exit(0);
  });
  const t0 = Date.now();
  while (!(await answers(nextPort))) {
    if (Date.now() - t0 > 60_000) throw new Error("Next.js didn't start within a minute");
    await new Promise((r) => setTimeout(r, 200));
  }
}

function proxy(req, res) {
  const forward = () => {
    const up = request({ host: "127.0.0.1", port: nextPort, method: req.method, path: req.url, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "retry-after": "1" });
      res.end("Reconnecting to climbOS");
    });
    req.pipe(up);
  };
  if (!nextReady) {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ message: "Not available in the desktop bundle." }));
  }
  nextReady.then(forward, () => {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end("The web pages didn't start.");
  });
}

// ---- requests ----

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const method = (req.method ?? "GET").toUpperCase();
  const path = url.pathname;
  if (path === "/api/health") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(JSON.stringify({ ok: true, ui: nextReady ? "hybrid" : "vite" }));
  }
  if (method === "GET" || method === "HEAD") {
    const file = staticFile(path);
    if (file) return sendFile(res, file, method);
    // A page: from the bundle when it has moved (or always, without Next.js). A Next.js client navigation
    // (RSC request) to a moved page gets the bundle's HTML, which makes Next.js load it as a full page.
    if (!nextReady || converted(path)) {
      if (/^\/(api|auth)\//.test(path) && !nextReady) {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end(JSON.stringify({ message: "Not available in the desktop bundle." }));
      }
      return sendIndex(res, method);
    }
  }
  return proxy(req, res);
});

if (existsSync(nextServer)) {
  nextReady = startNext();
  nextReady.catch((e) => process.stderr.write(`[interface] ${e.message}\n`));
}

server.listen(port, host, () => process.stderr.write(`[interface] desktop bundle on http://${host}:${port}${nextReady ? " (hybrid with Next.js)" : ""}\n`));
