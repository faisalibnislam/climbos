import type { LocalAuthCore } from "./auth-core";
import type { Claims, LocalPg, Role } from "./pg-core";
import { handleRest, pgError, RestError, type RpcOverrides } from "./rest";
import type { SchemaCache } from "./schema";
import type { ObjectStore } from "./storage-core";

// The local Supabase stand-in as one function from a Fetch API Request to a
// Response: /rest/v1 (PostgREST), /auth/v1 and /storage/v1. No Node APIs, so
// the same code answers
// - the Node engine's HTTP server on 127.0.0.1 (server.ts), for the Next.js interface;
// - supabase-js in the app's windows, through a fetch that calls it in-process
//   (src/window/client.ts), with no HTTP at all.
// Row-level security applies per call: each request runs as its caller's
// role with their JWT claims, exactly as on Supabase.

export type Caller = { role: Role; claims: Claims };

export type GatewayDeps = {
  pg: LocalPg;
  auth: LocalAuthCore;
  storage: ObjectStore;
  schema: () => SchemaCache;
  publishableKey: string;
  secretKey: string;
  /** Whether a signed-in session for this person still works (the Mac app: only the person signed in now). Default: every valid session. */
  sessionAllowed?: (sub: string) => boolean;
  /** RPCs answered outside the database (the Directory's Parquet search, Admin › Data). */
  rpcOverrides?: RpcOverrides;
  /** Gaps in the stand-in (unexpected errors), for the log. */
  log?: (line: string) => void;
};

export type Gateway = {
  /** Answers one request under /rest/v1, /auth/v1 or /storage/v1. `caller` skips the headers (in-process callers that are already trusted). */
  handle(request: Request, caller?: Caller): Promise<Response>;
  /** Who a request is from, by its apikey and Authorization headers (or a bearer token found elsewhere). */
  who(headers: Headers, bearerFallback?: string | null): Promise<Caller>;
};

const JSON_TYPE = "application/json; charset=utf-8";

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const noBody = status === 204 || status === 304 || body === undefined;
  return new Response(noBody ? null : JSON.stringify(body), { status, headers: { "content-type": JSON_TYPE, ...headers } });
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new RestError(400, "PGRST102", "Couldn't read the JSON body");
  }
}

function sendFile(file: { data: Uint8Array; contentType: string } | null): Response {
  if (!file) return jsonResponse(404, { statusCode: "404", error: "not_found", message: "Object not found" });
  return new Response(file.data as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-type": file.contentType, "content-length": String(file.data.length), "cache-control": "private, max-age=60" } });
}

export function createGateway(deps: GatewayDeps): Gateway {
  async function who(headers: Headers, bearerFallback?: string | null): Promise<Caller> {
    const apikey = headers.get("apikey") ?? "";
    let bearer = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!bearer && bearerFallback) bearer = bearerFallback;
    if (bearer && bearer !== deps.publishableKey && bearer !== deps.secretKey) {
      const claims = await deps.auth.verify(bearer);
      if (claims?.sub && (deps.sessionAllowed?.(claims.sub) ?? true)) return { role: "authenticated", claims };
    }
    if (apikey === deps.secretKey || bearer === deps.secretKey) return { role: "service_role", claims: { role: "service_role" } };
    return { role: "anon", claims: { role: "anon" } };
  }

  async function rest(request: Request, url: URL, caller: Caller): Promise<Response> {
    const method = request.method.toUpperCase();
    const headers: Record<string, string | undefined> = {};
    request.headers.forEach((v, k) => (headers[k] = v));
    try {
      const out = await handleRest(
        deps.pg,
        deps.schema,
        {
          method,
          path: decodeURIComponent(url.pathname.slice("/rest/v1/".length)),
          query: url.searchParams,
          headers,
          body: method === "GET" || method === "HEAD" ? undefined : await readJson(request),
          role: caller.role,
          claims: caller.claims,
        },
        deps.rpcOverrides,
      );
      if (out.status === 204 || method === "HEAD") return new Response(null, { status: out.status, headers: out.headers });
      return jsonResponse(out.status, out.body, out.headers);
    } catch (e) {
      const err = e instanceof RestError ? e : pgError(e, caller.role);
      // Gaps in the local stand-in show up here (expected "no row" answers aside).
      if (err.code !== "PGRST116") deps.log?.(`[local-supabase] ${method} ${url.pathname}${url.search} -> ${err.status} ${err.code} ${err.message}`);
      return jsonResponse(err.status, err.body());
    }
  }

  async function auth(request: Request, url: URL, caller: Caller): Promise<Response> {
    const method = request.method.toUpperCase();
    const sub = url.pathname.slice("/auth/v1/".length);
    if (sub === ".well-known/jwks.json") return jsonResponse(200, deps.auth.jwks());
    if (sub === "settings") return jsonResponse(200, { external: {}, disable_signup: true, mailer_autoconfirm: true });
    if (sub === "user" && method === "GET") {
      const user = caller.claims.sub ? await deps.auth.userRecord(caller.claims.sub) : null;
      return user ? jsonResponse(200, user) : jsonResponse(401, { code: 401, error_code: "bad_jwt", msg: "Invalid or expired session" });
    }
    if (sub === "token" && method === "POST") {
      const body = (await readJson(request)) as { refresh_token?: string } | undefined;
      if (url.searchParams.get("grant_type") === "refresh_token" && body?.refresh_token) {
        const s = await deps.auth.refresh(body.refresh_token);
        if (s) return jsonResponse(200, s);
      }
      return jsonResponse(400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
    }
    if (sub === "logout") {
      if (caller.claims.sub) await deps.auth.signOut(caller.claims.sub);
      return jsonResponse(204, undefined);
    }
    if (sub === "authorize") {
      // Google sign-in isn't used locally: the window signs people in on launch.
      return new Response(null, { status: 302, headers: { location: "/app" } });
    }
    const admin = /^admin\/users\/([0-9a-f-]{36})$/.exec(sub);
    if (admin && method === "DELETE") {
      if (caller.role !== "service_role") return jsonResponse(403, { msg: "Not allowed" });
      await deps.pg.db.query("delete from auth.users where id = $1", [admin[1]]);
      return jsonResponse(200, {});
    }
    return jsonResponse(404, { code: 404, msg: `Not available in the Mac app: /auth/v1/${sub}` });
  }

  async function storage(request: Request, url: URL, caller: Caller): Promise<Response> {
    const method = request.method.toUpperCase();
    const rest = decodeURIComponent(url.pathname.slice("/storage/v1/object/".length));
    const signedIn = caller.role !== "anon";
    const store = deps.storage;
    // supabase-js in a browser sends a File or Blob as multipart form data; the object is its file part.
    const bytes = async () => {
      if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
        const form = await request.formData();
        const file = [...form.values()].find((v): v is File => typeof v !== "string");
        if (file) return { data: new Uint8Array(await file.arrayBuffer()), type: file.type || "application/octet-stream" };
      }
      return { data: new Uint8Array(await request.arrayBuffer()), type: request.headers.get("content-type") ?? "application/octet-stream" };
    };
    const split = (s: string) => {
      const i = s.indexOf("/");
      return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
    };
    try {
      if (rest.startsWith("list/") && method === "POST") {
        if (!signedIn) return jsonResponse(401, { message: "Sign in first" });
        const body = ((await readJson(request)) ?? {}) as { prefix?: string; limit?: number; offset?: number };
        const items = await store.list(rest.slice(5), body.prefix ?? "");
        return jsonResponse(200, items.slice(body.offset ?? 0, (body.offset ?? 0) + (body.limit ?? 100)));
      }
      if (rest.startsWith("upload/sign/")) {
        const [bucket, path] = split(rest.slice("upload/sign/".length));
        if (method === "POST") {
          if (!signedIn) return jsonResponse(401, { message: "Sign in first" });
          const token = await store.sign(bucket!, path!, 7200, "upload");
          return jsonResponse(200, { url: `/object/upload/sign/${bucket}/${path}?token=${token}`, token });
        }
        if (method === "PUT" || method === "POST") {
          if (!(await store.checkSigned(bucket!, path!, url.searchParams.get("token") ?? "", "upload"))) return jsonResponse(400, { message: "Invalid or expired upload link" });
          const file = await bytes();
          const out = await store.put(bucket!, path!, file.data, file.type, true);
          return jsonResponse(200, { Key: out.Key });
        }
      }
      if (rest.startsWith("sign/")) {
        const target = rest.slice(5);
        if (method === "GET") {
          const [bucket, path] = split(target);
          if (!(await store.checkSigned(bucket!, path!, url.searchParams.get("token") ?? "", "read"))) return jsonResponse(400, { message: "Invalid or expired link" });
          return sendFile(await store.get(bucket!, path!));
        }
        if (!signedIn) return jsonResponse(401, { message: "Sign in first" });
        const body = ((await readJson(request)) ?? {}) as { expiresIn?: number; paths?: string[] };
        const expires = body.expiresIn ?? 3600;
        if (body.paths) {
          return jsonResponse(
            200,
            await Promise.all(body.paths.map(async (p) => ({ error: null, path: p, signedURL: `/object/sign/${target}/${p}?token=${await store.sign(target, p, expires, "read")}` }))),
          );
        }
        const [bucket, path] = split(target);
        return jsonResponse(200, { signedURL: `/object/sign/${bucket}/${path}?token=${await store.sign(bucket!, path!, expires, "read")}` });
      }
      if (rest.startsWith("public/") && method === "GET") {
        const [bucket, path] = split(rest.slice(7));
        const pub = await deps.pg.db.query<{ public: boolean }>("select public from storage.buckets where id = $1", [bucket]);
        if (!pub.rows[0]?.public) return jsonResponse(404, { message: "Not found" });
        return sendFile(await store.get(bucket!, path!));
      }
      if (rest.startsWith("authenticated/") && method === "GET") {
        if (!signedIn) return jsonResponse(401, { message: "Sign in first" });
        const [bucket, path] = split(rest.slice("authenticated/".length));
        return sendFile(await store.get(bucket!, path!));
      }
      if (!signedIn) return jsonResponse(401, { message: "Sign in first" });
      const [bucket, path] = split(rest);
      if (method === "DELETE") {
        const body = ((await readJson(request)) ?? {}) as { prefixes?: string[] };
        return jsonResponse(200, await store.remove(bucket!, body.prefixes ?? []));
      }
      if (method === "POST" || method === "PUT") {
        const file = await bytes();
        const out = await store.put(bucket!, path!, file.data, file.type, method === "PUT" || request.headers.get("x-upsert") === "true");
        return jsonResponse(200, { Key: out.Key, Id: out.Key });
      }
      if (method === "GET") return sendFile(await store.get(bucket!, path!));
      return jsonResponse(405, { message: "Not supported" });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 400;
      return jsonResponse(status, { statusCode: String(status), error: "Error", message: (e as Error).message });
    }
  }

  return {
    who,
    async handle(request, given) {
      const url = new URL(request.url);
      const path = url.pathname;
      try {
        const caller = given ?? (await who(request.headers));
        if (path.startsWith("/rest/v1/")) return await rest(request, url, caller);
        if (path.startsWith("/auth/v1/")) return await auth(request, url, caller);
        if (path.startsWith("/storage/v1/")) return await storage(request, url, caller);
        // Live updates aren't served locally yet; screens fall back to refreshing.
        if (path.startsWith("/realtime/v1/")) return jsonResponse(404, { message: "Realtime isn't available in the Mac app yet" });
        return jsonResponse(404, { message: `Not part of the local Supabase: ${path}` });
      } catch (e) {
        if (e instanceof RestError) return jsonResponse(e.status, e.body());
        return jsonResponse(500, { message: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}
