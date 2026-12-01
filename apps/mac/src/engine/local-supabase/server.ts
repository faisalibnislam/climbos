import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { sessionCookie, type LocalAuth, type LocalUser } from "./auth";
import { createGateway, type Caller, type Gateway } from "./gateway";
import type { Claims, LocalPg, Role } from "./pg";
import { RestError, type RpcOverrides } from "./rest";
import type { SchemaCache } from "./schema";
import type { ObjectStore } from "./storage-core";
import type { StaticUi } from "./static-ui";

// One HTTP server on 127.0.0.1 (a random port) that is the web app's whole
// world on this computer: /rest/v1, /auth/v1 and /storage/v1 stand in for
// Supabase (answered by gateway.ts, which the background window also runs
// in-process), and every other path goes to the web app's own Next.js server.
// The window opens /__climbos/launch with a one-time token, which signs the
// local user in with a session cookie.

export type LocalServerDeps = {
  pg: LocalPg;
  auth: LocalAuth;
  storage: ObjectStore;
  schema: () => SchemaCache;
  publishableKey: string;
  secretKey: string;
  /** The Next.js server's port once it's running. */
  nextPort: () => number | null;
  /** The desktop bundle served here (CLIMBOS_UI=vite, static-ui.ts) instead of proxying to an interface server. */
  ui?: StaticUi | null;
  currentUser: () => LocalUser | null;
  /** Whether a signed-in session for this person still works (the Mac app: only the person signed in now). Default: every valid session. */
  sessionAllowed?: (sub: string) => boolean;
  /** What to show while the web app is still starting (status text for the waiting page). */
  startupStatus: () => string;
  /** The engine's own endpoints under /__climbos/ (sync state, devices), for the web UI in the Mac app. */
  localApi?: (method: string, path: string, body: unknown, caller: { role: Role; claims: Claims }) => Promise<{ status: number; body: unknown }>;
  /** RPCs the engine answers itself (the Directory's Parquet search, the local file chooser). */
  rpcOverrides?: RpcOverrides;
  /** Answers /rest/v1, /auth/v1 and /storage/v1 elsewhere (the background window, CLIMBOS_RUNTIME=window); null means answer here. */
  supabase?: (request: Request) => Promise<Response | null>;
};

export type LocalServer = { port: number; baseUrl: string; newLaunchToken(): string; close(): Promise<void> };

export type LocalHandlerDeps = Pick<LocalServerDeps, "pg" | "auth" | "storage" | "schema" | "publishableKey" | "secretKey" | "sessionAllowed" | "localApi" | "rpcOverrides" | "supabase">;

/**
 * The local server's answers without the server (stage 5, step 1): the window mode with the desktop bundle opens no
 * port. The shell's `climbos://` protocol passes the engine's own endpoints (/__climbos/) and the RPCs it answers
 * itself here as the signed-in person (`caller`), and the worker's tasks reach Supabase through a fetch routed here
 * (`routeInternalFetch`), with their secret key in the headers. Null: not a path this answers.
 */
export function createLocalHandler(deps: LocalHandlerDeps): { gateway: Gateway; handle(request: Request, caller?: Caller): Promise<Response | null> } {
  const gateway = createGateway({
    pg: deps.pg,
    auth: deps.auth,
    storage: deps.storage,
    schema: deps.schema,
    publishableKey: deps.publishableKey,
    secretKey: deps.secretKey,
    sessionAllowed: deps.sessionAllowed,
    rpcOverrides: deps.rpcOverrides,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const reply = (status: number, body: unknown) =>
    new Response(status === 204 || body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  return {
    gateway,
    async handle(request, caller) {
      const path = new URL(request.url).pathname;
      const method = request.method.toUpperCase();
      if (path.startsWith("/__climbos/")) {
        if (!deps.localApi) return null;
        const who = caller ?? (await gateway.who(request.headers));
        let body: unknown;
        if (method !== "GET" && method !== "HEAD") {
          const text = await request.text();
          try {
            body = text ? JSON.parse(text) : undefined;
          } catch {
            return reply(400, { message: "Couldn't read the JSON body" });
          }
        }
        const out = await deps.localApi(method, path, body, who);
        return reply(out.status, out.body);
      }
      if (path.startsWith("/rest/v1/") || path.startsWith("/auth/v1/") || path.startsWith("/storage/v1/") || path.startsWith("/realtime/v1/")) {
        // A trusted caller is answered here (the RPCs this engine overrides); the worker's calls go where the data is.
        if (!caller && deps.supabase) {
          const out = await deps.supabase(request.clone());
          if (out) return out;
        }
        return gateway.handle(request, caller);
      }
      return null;
    },
  };
}

/**
 * Sends this process's fetches to `base` (an address that never reaches the network) to `handle` instead: the
 * worker's tasks and supabase-js read SUPABASE_URL from their settings, and with no local server they reach the
 * data this way. Every other address goes to the real fetch. Returns the undo.
 */
export function routeInternalFetch(base: string, handle: (request: Request) => Promise<Response | null>): () => void {
  const real = globalThis.fetch;
  const prefix = `${base.replace(/\/+$/, "")}/`;
  const routed = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(prefix)) return real(input, init);
    return (await handle(new Request(input, init))) ?? new Response(JSON.stringify({ message: "Not found." }), { status: 404, headers: { "content-type": "application/json" } });
  };
  globalThis.fetch = routed as typeof fetch;
  return () => {
    if (globalThis.fetch === routed) globalThis.fetch = real;
  };
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  const text = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(status === 204 ? undefined : text);
};

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function parseJson(buf: Buffer): unknown {
  if (!buf.length) return undefined;
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw new RestError(400, "PGRST102", "Couldn't read the JSON body");
  }
}

export async function startLocalServer(deps: LocalServerDeps): Promise<LocalServer> {
  const launchTokens = new Set<string>();
  let baseUrl = "";

  const gateway: Gateway = createGateway({
    pg: deps.pg,
    auth: deps.auth,
    storage: deps.storage,
    schema: deps.schema,
    publishableKey: deps.publishableKey,
    secretKey: deps.secretKey,
    sessionAllowed: deps.sessionAllowed,
    rpcOverrides: deps.rpcOverrides,
    log: (line) => process.stderr.write(`${line}\n`),
  });

  async function who(req: IncomingMessage): Promise<{ role: Role; claims: Claims }> {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(",") : v);
    // The web UI's own fetches to /__climbos/ carry the session cookie instead of a header.
    const fallback = req.url?.startsWith("/__climbos/") ? sessionFromCookie(String(req.headers.cookie ?? "")) : null;
    return gateway.who(headers, fallback);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", baseUrl);
    const path = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    if (path === "/__climbos/launch") {
      const token = url.searchParams.get("token") ?? "";
      const user = deps.currentUser();
      if (!launchTokens.delete(token) || !user) {
        res.writeHead(302, { location: "/" });
        res.end();
        return;
      }
      const session = await deps.auth.createSession(user.id);
      const cookie = sessionCookie(baseUrl, session);
      const next = url.searchParams.get("next") ?? "/app";
      res.writeHead(302, {
        location: next.startsWith("/") ? next : "/app",
        "set-cookie": `${cookie.name}=${cookie.value}; Path=/; Max-Age=34560000; SameSite=Lax`,
      });
      res.end();
      return;
    }

    if (path === "/__climbos/signed-out") {
      // Where the web app's Sign out lands for a moment, until the window goes back to climbOS's sign-in screen.
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(waitingPage("Taking you to the sign-in screen", { title: "Signing out", refresh: false }));
      return;
    }

    if (path.startsWith("/__climbos/") && deps.localApi) {
      const caller = await who(req);
      const body = method === "GET" ? undefined : parseJson(await readBody(req));
      const out = await deps.localApi(method, path, body, caller);
      json(res, out.status, out.body, { "cache-control": "no-store" });
      return;
    }

    if (path.startsWith("/rest/v1/") || path.startsWith("/auth/v1/") || path.startsWith("/storage/v1/") || path.startsWith("/realtime/v1/")) {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(",") : v);
      const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
      const request = new Request(url, { method, headers, ...(body?.length ? { body: new Uint8Array(body) } : {}) });
      const out = (deps.supabase ? await deps.supabase(request.clone()) : null) ?? (await gateway.handle(request));
      const outHeaders: Record<string, string> = {};
      out.headers.forEach((v, k) => (outHeaders[k] = v));
      const data = out.body ? Buffer.from(await out.arrayBuffer()) : null;
      res.writeHead(out.status, outHeaders);
      res.end(method === "HEAD" ? undefined : (data ?? undefined));
      return;
    }

    if (deps.ui) {
      // The bundle's pages wait for nothing: they show their own loading state while the engine finishes starting.
      if (deps.ui.handle(req, res, path, method)) return;
      json(res, 405, { message: "Not allowed." });
      return;
    }
    const port = deps.nextPort();
    if (!port) {
      res.writeHead(503, { "content-type": "text/html; charset=utf-8", "retry-after": "1" });
      res.end(waitingPage(deps.startupStatus()));
      return;
    }
    proxy(req, res, port, baseUrl);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) json(res, 500, { message: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;

  return {
    port,
    baseUrl,
    newLaunchToken() {
      const t = randomBytes(24).toString("base64url");
      launchTokens.add(t);
      return t;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The access token from @supabase/ssr's session cookie (possibly split into .0, .1 … parts). */
function sessionFromCookie(header: string): string | null {
  const jar = new Map(header.split(/;\s*/).map((c) => [c.slice(0, c.indexOf("=")), decodeURIComponent(c.slice(c.indexOf("=") + 1))] as const));
  const name = [...jar.keys()].find((k) => /^sb-.+-auth-token(\.0)?$/.test(k))?.replace(/\.0$/, "");
  if (!name) return null;
  let raw = jar.get(name) ?? "";
  for (let i = 0; !raw && jar.has(`${name}.${i}`); i++) raw += jar.get(`${name}.${i}`);
  for (let i = 1; jar.has(`${name}.${i}`); i++) raw += jar.get(`${name}.${i}`);
  try {
    const text = raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64url").toString("utf8") : raw;
    return (JSON.parse(text) as { access_token?: string }).access_token ?? null;
  } catch {
    return null;
  }
}

function proxy(req: IncomingMessage, res: ServerResponse, port: number, baseUrl: string) {
  const publicHost = new URL(baseUrl).host;
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port,
      method: req.method,
      path: req.url,
      // The web app builds absolute links and redirects from these, so they must name this server, not its own port.
      headers: { ...req.headers, host: publicHost, "x-forwarded-host": publicHost, "x-forwarded-proto": "http", "x-forwarded-port": publicHost.split(":")[1] },
    },
    (up) => {
      const headers = { ...up.headers };
      const loc = headers.location;
      if (typeof loc === "string") headers.location = loc.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1):${port}`), baseUrl);
      res.writeHead(up.statusCode ?? 502, headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/html; charset=utf-8", "retry-after": "1" });
      res.end(waitingPage("Reconnecting to climbOS"));
    } else res.end();
  });
  req.pipe(upstream);
}

/** Shown (and refreshed every second) while the web app is starting. Always a progress bar with what's happening. */
function waitingPage(status: string, opts: { title?: string; refresh?: boolean } = {}): string {
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  return `<!doctype html><meta charset="utf-8">${opts.refresh === false ? "" : '<meta http-equiv="refresh" content="1">'}<title>climbOS</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f2f2f0;font:14px/20px -apple-system,system-ui,sans-serif;color:rgb(22 24 21/.92)}
.w{width:288px}.t{font-weight:600;font-size:16px}.b{margin-top:12px;height:6px;border-radius:999px;background:rgb(22 24 21/.1);overflow:hidden}
.f{height:100%;width:40%;border-radius:999px;background:#2f5d3a;animation:m 1.2s ease-in-out infinite}@keyframes m{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
.d{margin-top:8px;color:rgb(22 24 21/.64);font-size:12px}</style>
<div class="w"><div class="t">${esc(opts.title ?? "Opening climbOS")}</div><div class="b"><div class="f"></div></div><div class="d">${esc(status)}</div></div>`;
}
