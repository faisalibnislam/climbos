import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalAuth, type LocalUser } from "./auth";
import { openLocalPg, type LocalPg } from "./pg";
import { loadSchema } from "./schema";
import { startLocalServer, type LocalServer } from "./server";
import { LocalStorage } from "./storage";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let auth: LocalAuth;
let server: LocalServer;
let current: LocalUser | null = null;

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  const dir = mkdtempSync(join(tmpdir(), "local-server-"));
  auth = await LocalAuth.open(pg, join(dir, "auth-key.json"), "climbos-local");
  const schema = await loadSchema(pg.db);
  server = await startLocalServer({
    pg,
    auth,
    storage: new LocalStorage(join(dir, "storage"), "secret"),
    schema: () => schema,
    publishableKey: "pk",
    secretKey: "sk",
    nextPort: () => null,
    currentUser: () => current,
    sessionAllowed: (sub) => current?.id === sub,
    startupStatus: () => "Starting",
    localApi: async (_m, _p, _b, caller) => ({ status: 200, body: { role: caller.role } }),
  });
});

afterAll(async () => {
  await server.close();
  await pg.close();
});

describe("the local server after a sign-out", () => {
  it("only accepts the signed-in person's sessions", async () => {
    const a = await auth.ensureUser("a@example.com", "A");
    const b = await auth.ensureUser("b@example.com", "B");
    const tokenA = (await auth.createSession(a.id)).access_token;
    const tokenB = (await auth.createSession(b.id)).access_token;
    const role = async (token: string) => ((await (await fetch(`${server.baseUrl}/__climbos/whoami`, { headers: { authorization: `Bearer ${token}` } })).json()) as { role: string }).role;
    current = a;
    expect(await role(tokenA)).toBe("authenticated");
    expect(await role(tokenB)).toBe("anon");
    // Signed out: nobody's session works.
    current = null;
    expect(await role(tokenA)).toBe("anon");
  });

  it("shows a signing-out page with a progress bar while the window goes back to sign-in", async () => {
    const r = await fetch(`${server.baseUrl}/__climbos/signed-out`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Signing out");
    expect(html).not.toContain('http-equiv="refresh"');
  });

  it("answers /rest/v1, /auth/v1 and /storage/v1 through the gateway", async () => {
    const svc = { apikey: "sk", authorization: "Bearer sk" };
    const r = await fetch(`${server.baseUrl}/rest/v1/workspaces?select=id`, { headers: svc });
    expect(r.status).toBe(200);
    expect(Array.isArray(await r.json())).toBe(true);
    const head = await fetch(`${server.baseUrl}/rest/v1/workspaces?select=id`, { method: "HEAD", headers: { ...svc, prefer: "count=exact" } });
    expect(head.status).toBe(200);
    expect((await fetch(`${server.baseUrl}/auth/v1/.well-known/jwks.json`)).status).toBe(200);
    const put = await fetch(`${server.baseUrl}/storage/v1/object/files/a/b.txt`, { method: "POST", headers: { ...svc, "content-type": "text/plain" }, body: "hello" });
    expect(put.status).toBe(200);
    const got = await fetch(`${server.baseUrl}/storage/v1/object/files/a/b.txt`, { headers: svc });
    expect(got.headers.get("content-type")).toBe("text/plain");
    expect(await got.text()).toBe("hello");
    const bad = await fetch(`${server.baseUrl}/rest/v1/rpc/no_such_fn`, { method: "POST", headers: { ...svc, "content-type": "application/json" }, body: "{" });
    expect(bad.status).toBe(400);
  });
});

