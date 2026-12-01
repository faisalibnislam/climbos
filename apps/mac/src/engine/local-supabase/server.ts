import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { sessionCookie, type LocalAuth, type LocalUser } from "./auth";
import type { Claims, LocalPg, Role } from "./pg";
import { handleRest, pgError, RestError, type RpcOverrides } from "./rest";
import type { SchemaCache } from "./schema";
import type { LocalStorage } from "./storage";

// One HTTP server on 127.0.0.1 (a random port) that is the web app's whole
// world on this computer: /rest/v1, /auth/v1 and /storage/v1 stand in for
// Supabase, and every other path goes to the web app's own Next.js server.
// The window opens /__climbos/launch with a one-time token, which signs the
// local user in with a session cookie.

export type LocalServerDeps = {
  pg: LocalPg;
  auth: LocalAuth;
  storage: LocalStorage;
  schema: () => SchemaCache;
  publishableKey: string;
  secretKey: string;
  /** The Next.js server's port once it's running. */
  nextPort: () => number | null;
  currentUser: () => LocalUser | null;
  /** Whether a signed-in session for this person still works (the Mac app: only the person signed in now). Default: every valid session. */
  sessionAllowed?: (sub: string) => boolean;
  /** What to show while the web app is still starting (status text for the waiting page). */
  startupStatus: () => string;
  /** The engine's own endpoints under /__climbos/ (sync state, devices), for the web UI in the Mac app. */
  localApi?: (method: string, path: string, body: unknown, caller: { role: Role; claims: Claims }) => Promise<{ status: number; body: unknown }>;
  /** RPCs the engine answers itself (the Directory's Parquet search, the local file chooser). */
  rpcOverrides?: RpcOverrides;
};

export type LocalServer = { port: number; baseUrl: string; newLaunchToken(): string; close(): Promise<void> };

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

  async function who(req: IncomingMessage): Promise<{ role: Role; claims: Claims }> {
    const apikey = String(req.headers["apikey"] ?? "");
    let bearer = String(req.headers["authorization"] ?? "").replace(/^Bearer\s+/i, "");
    // The web UI's own fetches to /__climbos/ carry the session cookie instead of a header.
    if (!bearer && req.url?.startsWith("/__climbos/")) bearer = sessionFromCookie(String(req.headers.cookie ?? "")) ?? "";
    if (bearer && bearer !== deps.publishableKey && bearer !== deps.secretKey) {
      const claims = await deps.auth.verify(bearer);
      if (claims?.sub && (deps.sessionAllowed?.(claims.sub) ?? true)) return { role: "authenticated", claims };
    }
    if (apikey === deps.secretKey || bearer === deps.secretKey) return { role: "service_role", claims: { role: "service_role" } };
    return { role: "anon", claims: { role: "anon" } };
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

    if (path.startsWith("/rest/v1/")) {
      const caller = await who(req);
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(",") : v;
      try {
        const out = await handleRest(deps.pg, deps.schema, {
          method,
          path: decodeURIComponent(path.slice("/rest/v1/".length)),
          query: url.searchParams,
          headers,
          body: method === "GET" || method === "HEAD" ? undefined : parseJson(await readBody(req)),
          role: caller.role,
          claims: caller.claims,
        }, deps.rpcOverrides);
        if (out.status === 204 || method === "HEAD") {
          res.writeHead(out.status, out.headers);
          res.end();
        } else json(res, out.status, out.body, out.headers);
      } catch (e) {
        const err = e instanceof RestError ? e : pgError(e, caller.role);
        // Gaps in the local stand-in show up here (expected "no row" answers aside).
        if (err.code !== "PGRST116") process.stderr.write(`[local-supabase] ${method} ${path}${url.search} -> ${err.status} ${err.code} ${err.message}\n`);
        json(res, err.status, err.body());
      }
      return;
    }

    if (path.startsWith("/auth/v1/")) return handleAuth(req, res, url, method);
    if (path.startsWith("/storage/v1/")) return handleStorage(req, res, url, method);
    if (path.startsWith("/realtime/v1/")) {
      // Live updates aren't served locally yet; screens fall back to refreshing.
      json(res, 404, { message: "Realtime isn't available in the Mac app yet" });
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

  async function handleAuth(req: IncomingMessage, res: ServerResponse, url: URL, method: string) {
    const sub = url.pathname.slice("/auth/v1/".length);
    if (sub === ".well-known/jwks.json") return json(res, 200, deps.auth.jwks());
    if (sub === "settings") return json(res, 200, { external: {}, disable_signup: true, mailer_autoconfirm: true });
    if (sub === "user" && method === "GET") {
      const caller = await who(req);
      const user = caller.claims.sub ? await deps.auth.userRecord(caller.claims.sub) : null;
      return user ? json(res, 200, user) : json(res, 401, { code: 401, error_code: "bad_jwt", msg: "Invalid or expired session" });
    }
    if (sub === "token" && method === "POST") {
      const body = parseJson(await readBody(req)) as { refresh_token?: string } | undefined;
      if (url.searchParams.get("grant_type") === "refresh_token" && body?.refresh_token) {
        const s = await deps.auth.refresh(body.refresh_token);
        if (s) return json(res, 200, s);
      }
      return json(res, 400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
    }
    if (sub === "logout") {
      const caller = await who(req);
      if (caller.claims.sub) await deps.auth.signOut(caller.claims.sub);
      return json(res, 204, undefined);
    }
    if (sub === "authorize") {
      // Google sign-in isn't used locally: the window signs people in on launch.
      res.writeHead(302, { location: "/app" });
      res.end();
      return;
    }
    const admin = /^admin\/users\/([0-9a-f-]{36})$/.exec(sub);
    if (admin && method === "DELETE") {
      const caller = await who(req);
      if (caller.role !== "service_role") return json(res, 403, { msg: "Not allowed" });
      await deps.pg.db.query("delete from auth.users where id = $1", [admin[1]]);
      return json(res, 200, {});
    }
    return json(res, 404, { code: 404, msg: `Not available in the Mac app: /auth/v1/${sub}` });
  }

  async function handleStorage(req: IncomingMessage, res: ServerResponse, url: URL, method: string) {
    const rest = decodeURIComponent(url.pathname.slice("/storage/v1/object/".length));
    const caller = await who(req);
    const signedIn = caller.role !== "anon";
    const split = (s: string) => {
      const i = s.indexOf("/");
      return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
    };
    try {
      if (rest.startsWith("list/") && method === "POST") {
        if (!signedIn) return json(res, 401, { message: "Sign in first" });
        const body = (parseJson(await readBody(req)) ?? {}) as { prefix?: string; limit?: number; offset?: number };
        const items = deps.storage.list(rest.slice(5), body.prefix ?? "");
        return json(res, 200, items.slice(body.offset ?? 0, (body.offset ?? 0) + (body.limit ?? 100)));
      }
      if (rest.startsWith("upload/sign/")) {
        const [bucket, path] = split(rest.slice("upload/sign/".length));
        if (method === "POST") {
          if (!signedIn) return json(res, 401, { message: "Sign in first" });
          const token = deps.storage.sign(bucket!, path!, 7200, "upload");
          return json(res, 200, { url: `/object/upload/sign/${bucket}/${path}?token=${token}`, token });
        }
        if (method === "PUT" || method === "POST") {
          if (!deps.storage.checkSigned(bucket!, path!, url.searchParams.get("token") ?? "", "upload")) return json(res, 400, { message: "Invalid or expired upload link" });
          const out = deps.storage.put(bucket!, path!, await readBody(req), String(req.headers["content-type"] ?? "application/octet-stream"), true);
          return json(res, 200, { Key: out.Key });
        }
      }
      if (rest.startsWith("sign/")) {
        const target = rest.slice(5);
        if (method === "GET") {
          const [bucket, path] = split(target);
          if (!deps.storage.checkSigned(bucket!, path!, url.searchParams.get("token") ?? "", "read")) return json(res, 400, { message: "Invalid or expired link" });
          return sendFile(res, deps.storage.get(bucket!, path!));
        }
        if (!signedIn) return json(res, 401, { message: "Sign in first" });
        const body = (parseJson(await readBody(req)) ?? {}) as { expiresIn?: number; paths?: string[] };
        const expires = body.expiresIn ?? 3600;
        if (body.paths) {
          return json(
            res,
            200,
            body.paths.map((p) => ({ error: null, path: p, signedURL: `/object/sign/${target}/${p}?token=${deps.storage.sign(target, p, expires, "read")}` })),
          );
        }
        const [bucket, path] = split(target);
        return json(res, 200, { signedURL: `/object/sign/${bucket}/${path}?token=${deps.storage.sign(bucket!, path!, expires, "read")}` });
      }
      if (rest.startsWith("public/") && method === "GET") {
        const [bucket, path] = split(rest.slice(7));
        const pub = await deps.pg.db.query<{ public: boolean }>("select public from storage.buckets where id = $1", [bucket]);
        if (!pub.rows[0]?.public) return json(res, 404, { message: "Not found" });
        return sendFile(res, deps.storage.get(bucket!, path!));
      }
      if (rest.startsWith("authenticated/") && method === "GET") {
        if (!signedIn) return json(res, 401, { message: "Sign in first" });
        const [bucket, path] = split(rest.slice("authenticated/".length));
        return sendFile(res, deps.storage.get(bucket!, path!));
      }
      if (!signedIn) return json(res, 401, { message: "Sign in first" });
      const [bucket, path] = split(rest);
      if (method === "DELETE") {
        const body = (parseJson(await readBody(req)) ?? {}) as { prefixes?: string[] };
        return json(res, 200, deps.storage.remove(bucket!, body.prefixes ?? []));
      }
      if (method === "POST" || method === "PUT") {
        const out = deps.storage.put(bucket!, path!, await readBody(req), String(req.headers["content-type"] ?? "application/octet-stream"), method === "PUT" || req.headers["x-upsert"] === "true");
        return json(res, 200, { Key: out.Key, Id: out.Key });
      }
      if (method === "GET") return sendFile(res, deps.storage.get(bucket!, path!));
      return json(res, 405, { message: "Not supported" });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 400;
      return json(res, status, { statusCode: String(status), error: "Error", message: (e as Error).message });
    }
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

function sendFile(res: ServerResponse, file: { data: Buffer; contentType: string } | null) {
  if (!file) return json(res, 404, { statusCode: "404", error: "not_found", message: "Object not found" });
  res.writeHead(200, { "content-type": file.contentType, "content-length": String(file.data.length), "cache-control": "private, max-age=60" });
  res.end(file.data);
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
