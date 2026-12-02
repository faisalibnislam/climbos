import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, TEMPLATE_DB } from "../../../../../tests/pg-cluster";
import { TEST_PG } from "../../../../../tests/db";
import { LocalAuthCore } from "./auth-core";
import { createGateway, type Caller, type Gateway } from "./gateway";
import { connectNative, type NativeDb } from "./pg-native";
import { LOCAL_TABLES_SQL } from "./native-sql";
import { wrapLocalPg } from "./pg-core";
import { loadSchema } from "./schema";
import { WindowObjectStore } from "../../window/storage";

// Parity between the background window's gateway (TypeScript) and the shell's (Rust, src-tauri/src/gateway/): the
// same requests go to both, each on its own copy of the same database, and the answers must match byte for byte:
// status, headers and body. Values the databases make up themselves (ids, times, tokens) are swapped for
// placeholders in order of appearance first.
//
// Needs the Rust side built once: `cargo build --features gateway-cli --bin climbos-gateway` in apps/mac/src-tauri
// (`pnpm --filter @climbos/mac gateway:parity` builds and runs it). Without the binary these tests are skipped.

const fs = vi.hoisted(() => ({ root: "" }));

// The window's storage goes through the shell (background.rs storage_*); this is the same thing on node:fs.
vi.mock("../../window/shell", async () => {
  const { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const inside = (rel: string) => {
    const r = rel.replace(/^\/+/, "");
    if (r.includes("\0")) throw "Invalid path.";
    const parts = r.split("/").filter((p, i) => p !== "" && !(p === "." && i > 0));
    if (parts.some((p) => p === ".." || p === ".")) throw `Invalid path: ${JSON.stringify(r)}`;
    return join(fs.root, ...parts);
  };
  const objectPath = (key: string) => {
    if (key.endsWith(".__meta")) throw "Invalid object path";
    return inside(key);
  };
  return {
    shell: {
      storagePut: async (key: string, contentType: string, upsert: boolean, data: Uint8Array) => {
        const p = objectPath(key);
        if (!upsert && existsSync(p)) throw "409 The resource already exists";
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, data);
        writeFileSync(`${p}.__meta`, JSON.stringify({ contentType }));
      },
      storageGet: async (key: string) => {
        const p = objectPath(key);
        if (!existsSync(p)) return new Uint8Array();
        let type = "application/octet-stream";
        try {
          type = (JSON.parse(readFileSync(`${p}.__meta`, "utf8")) as { contentType: string }).contentType;
        } catch {
          // No type kept.
        }
        const data = readFileSync(p);
        return new Uint8Array(Buffer.concat([Buffer.from(`${type}\n`), data]));
      },
      storageList: async (bucket: string, prefix: string) => {
        const dir = objectPath(`${bucket}/${prefix}`);
        if (!existsSync(dir)) return [];
        return readdirSync(dir)
          .filter((n) => !n.endsWith(".__meta"))
          .map((name) => {
            const s = statSync(join(dir, name));
            return { name, dir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs), ctime: Math.floor(s.birthtimeMs) };
          });
      },
      storageRemove: async (keys: string[]) => {
        for (const k of keys) {
          const p = objectPath(k);
          for (const f of [p, `${p}.__meta`]) if (existsSync(f)) unlinkSync(f);
        }
      },
    },
  };
});

const BIN = join(__dirname, "..", "..", "..", "src-tauri", "target", "debug", "climbos-gateway");
const BASE = "http://supabase.climbos.internal";
const USER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const SECRET = "sb_secret_parity";
const person = (id: string): Caller => ({ role: "authenticated", claims: { sub: id, email: "owner@example.com", role: "authenticated", aud: "authenticated" } });
const anon: Caller = { role: "anon", claims: { role: "anon" } };
const service: Caller = { role: "service_role", claims: { role: "service_role" } };

type Answer = { status: number; headers: [string, string][]; body: string; ms: number };
type Req = { method?: string; url: string; headers?: Record<string, string>; body?: unknown; raw?: string; caller?: Caller | null };
type Vars = Record<string, string>;
type Side = { name: string; vars: Vars; call(r: Req): Promise<Answer> };

const ready = TEST_PG === "native" && existsSync(BIN);
const suite = ready ? describe : describe.skip;

let socketDir = "";
let port = 5432;
const dbNames: string[] = [];
let tmp = "";
let tsDb: NativeDb;
let tsGateway: Gateway;
let rust: ChildProcessWithoutNullStreams;
const pending = new Map<number, (v: Answer) => void>();
let nextId = 1;
let ts: Side;
let rs: Side;
const times: { ts: number[]; rust: number[] } = { ts: [], rust: [] };

async function makeDb(): Promise<string> {
  const name = `gwp_${process.pid}_${dbNames.length}_${Math.random().toString(36).slice(2, 7)}`;
  const admin = await adminClient({ socketDir, port });
  try {
    await admin.query(`create database ${name} template ${TEMPLATE_DB} strategy file_copy`);
  } finally {
    await admin.end();
  }
  dbNames.push(name);
  const owner = await adminClient({ socketDir, port }, name);
  try {
    await owner.query(LOCAL_TABLES_SQL);
    await owner.query(
      `insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
         ($1, 'owner@example.com', '{"name": "Owner", "10": 1, "full_name": "Owner One"}', '2026-12-01 10:00:00+00'),
         ($2, 'other@example.com', '{}', null)`,
      [USER, OTHER],
    );
  } finally {
    await owner.end();
  }
  return name;
}

function request(r: Req): Request {
  const body = r.raw ?? (r.body === undefined ? undefined : JSON.stringify(r.body));
  return new Request(`${BASE}${r.url}`, { method: r.method ?? "GET", headers: r.headers ?? {}, ...(body !== undefined ? { body } : {}) });
}

async function answerOf(res: Response, ms: number): Promise<Answer> {
  const headers: [string, string][] = [];
  res.headers.forEach((v, k) => headers.push([k, v]));
  return { status: res.status, headers, body: Buffer.from(await res.arrayBuffer()).toString("utf8"), ms };
}

/** Swaps values each database makes up (ids, times, tokens) for numbered placeholders, in order of appearance. */
function normalise(a: Answer): { status: number; headers: [string, string][]; body: string } {
  const seen = new Map<string, string>();
  const swap = (s: string) =>
    s
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "<jwt>")
      // rest.ts numbers table aliases with one counter for the whole process; Postgres's messages name them.
      .replace(/\bt\d+\./g, "t<n>.")
      .replace(/("refresh_token":")[\w-]+"/g, '$1<refresh>"')
      .replace(/token=[\w.-]+/g, "token=<token>")
      .replace(/("token":")[\w.-]+"/g, '$1<token>"')
      .replace(/("(?:expires_at|iat|exp)":)\d+/g, "$1<n>")
      .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:\d\d)?)?/g, (m) => (m.startsWith("2026-12-01") && m.includes("10:00:00") ? m : "<time>"))
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => {
        if (m === USER || m === OTHER) return m;
        if (!seen.has(m)) seen.set(m, `<id${seen.size + 1}>`);
        return seen.get(m)!;
      });
  return { status: a.status, headers: a.headers.map(([k, v]) => [k, swap(v)]), body: swap(a.body) };
}

suite("Rust gateway parity with the window's gateway", () => {
  beforeAll(async () => {
    socketDir = process.env.CLIMBOS_TEST_PG_SOCKET!;
    port = Number(process.env.CLIMBOS_TEST_PG_PORT ?? 5432);
    tmp = mkdtempSync("/tmp/climbos-gwp-");
    const tsData = join(tmp, "ts");
    const rsData = join(tmp, "rust");
    mkdirSync(join(tsData, "storage"), { recursive: true });
    mkdirSync(join(rsData, "storage"), { recursive: true });
    fs.root = join(tsData, "storage");
    const keys = JSON.stringify({ secretKey: SECRET, storageSecret: "storage-secret", connectionsKey: "c", unsubscribeSecret: "u" });
    writeFileSync(join(tsData, "local-keys.json"), keys);
    writeFileSync(join(rsData, "local-keys.json"), keys);

    const [a, b] = [await makeDb(), await makeDb()];
    tsDb = await connectNative({ socketDir, port, database: a, user: "climbos_app", mode: "single", applicationName: "gateway-parity" });
    const pg = wrapLocalPg(tsDb);
    const keyFile = join(tsData, "auth-key.json");
    const auth = await LocalAuthCore.openWith(pg, { read: async () => (existsSync(keyFile) ? readFileSync(keyFile, "utf8") : null), write: async (k) => writeFileSync(keyFile, k) }, "climbos-local");
    copyFileSync(keyFile, join(rsData, "auth-key.json"));
    const schema = await loadSchema(tsDb);
    tsGateway = createGateway({ pg, auth, storage: new WindowObjectStore("storage-secret"), schema: () => schema, publishableKey: "sb_publishable_climbos_local", secretKey: SECRET });

    // A session on each side's database, signed with the shared key.
    const rsDb = await connectNative({ socketDir, port, database: b, user: "climbos_app", mode: "single" });
    const rsAuth = await LocalAuthCore.openWith(wrapLocalPg(rsDb), { read: async () => readFileSync(keyFile, "utf8"), write: async () => {} }, "climbos-local");
    const tsSession = await auth.createSession(USER);
    const rsSession = await rsAuth.createSession(USER);
    await rsDb.close();

    rust = spawn(BIN, ["--socket", socketDir, "--port", String(port), "--database", b, "--data", rsData], { stdio: ["pipe", "pipe", "pipe"] });
    rust.stderr.on("data", () => {});
    const lines = createInterface({ input: rust.stdout });
    const opened = new Promise<void>((resolve) => {
      lines.on("line", (line) => {
        const m = JSON.parse(line) as { ready?: boolean; id?: number; status: number; headers: Record<string, string>; body: string; ms: number };
        if (m.ready) return resolve();
        pending.get(m.id!)?.({ status: m.status, headers: Object.entries(m.headers ?? {}), body: Buffer.from(m.body ?? "", "base64").toString("utf8"), ms: m.ms });
        pending.delete(m.id!);
      });
    });
    await opened;

    ts = {
      name: "ts",
      vars: { access: tsSession.access_token, refresh: tsSession.refresh_token },
      call: async (r) => {
        const t = performance.now();
        const res = await tsGateway.handle(request(r), r.caller === null ? undefined : (r.caller ?? person(USER)));
        return answerOf(res, performance.now() - t);
      },
    };
    rs = {
      name: "rust",
      vars: { access: rsSession.access_token, refresh: rsSession.refresh_token },
      call: (r) =>
        new Promise((resolve) => {
          const id = nextId++;
          pending.set(id, resolve);
          const body = r.raw ?? (r.body === undefined ? undefined : JSON.stringify(r.body));
          const caller = r.caller === null ? null : (r.caller ?? person(USER));
          rust.stdin.write(`${JSON.stringify({ id, method: r.method ?? "GET", url: r.url, headers: r.headers ?? {}, body: body === undefined ? null : Buffer.from(body).toString("base64"), caller })}\n`);
        }),
    };
  }, 120_000);

  afterAll(async () => {
    rust?.kill();
    await tsDb?.close();
    const admin = await adminClient({ socketDir, port }).catch(() => null);
    if (admin) {
      for (const n of dbNames) await admin.query(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    if (times.ts.length) {
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!.toFixed(2);
      const sum = (a: number[]) => a.reduce((s, x) => s + x, 0).toFixed(0);
      console.log(`[gateway-parity] ${times.ts.length} requests: TypeScript median ${med(times.ts)} ms (total ${sum(times.ts)} ms), Rust median ${med(times.rust)} ms (total ${sum(times.rust)} ms)`);
    }
  });

  /** Sends one request to both sides (built from each side's own variables) and compares the answers. */
  async function both(make: (v: Vars) => Req, keep?: (body: string, v: Vars) => void) {
    const a = await ts.call(make(ts.vars));
    const b = await rs.call(make(rs.vars));
    times.ts.push(a.ms);
    times.rust.push(b.ms);
    if (keep) {
      keep(a.body, ts.vars);
      keep(b.body, rs.vars);
    }
    expect(normalise(b), `${make(ts.vars).method ?? "GET"} ${make(ts.vars).url}`).toEqual(normalise(a));
    return a;
  }

  const rep = { prefer: "return=representation" };
  const one = { accept: "application/vnd.pgrst.object+json" };

  it("answers PostgREST reads and writes the same", async () => {
    await both(() => ({ method: "POST", url: "/rest/v1/rpc/create_workspace", body: { ws_name: "Formkit", ws_slug: "formkit" } }), (b, v) => (v.ws = JSON.parse(b) as string));
    await both((v) => ({ method: "POST", url: "/rest/v1/companies?select=id,name,socials,lat", headers: rep, body: { workspace_id: v.ws, name: "Acme Dental", domain: "acme.example", socials: [{ k: 1.5, "2": "x", a: 1e21 }], lat: 51.50 } }), (b, v) => (v.co = (JSON.parse(b) as { id: string }[])[0]!.id));
    await both((v) => ({ method: "POST", url: "/rest/v1/companies", body: { workspace_id: v.ws, name: "Beta Works", domain: "beta.example", fit_score: 70 } }));
    await both((v) => ({
      method: "POST",
      url: "/rest/v1/contacts",
      body: [
        { workspace_id: v.ws, full_name: "Ana Diaz", email: "ana@acme.example", company_id: v.co, source: { kind: "import", n: 12345678901234567890 } },
        { workspace_id: v.ws, full_name: "Ben Ito", email: "ben@acme.example", company_id: v.co },
        { workspace_id: v.ws, full_name: "Cy Moss", email: null },
      ],
    }));
    for (const url of [
      "/rest/v1/contacts?select=full_name,email,companies(name,domain)&order=full_name.asc",
      "/rest/v1/contacts?select=*&order=full_name.desc.nullslast&limit=2&offset=1",
      "/rest/v1/contacts?select=full_name,source->>kind,n:source->n&source->>kind=eq.import",
      "/rest/v1/contacts?select=name:full_name,created_at::text&email=is.null",
      "/rest/v1/contacts?select=full_name&email=not.is.null&order=email.desc",
      "/rest/v1/contacts?select=full_name&or=(full_name.ilike.*ana*,email.eq.ben@acme.example)&order=full_name",
      '/rest/v1/contacts?select=full_name&email=in.("ana@acme.example","zed@x.example")',
      "/rest/v1/contacts?select=full_name&email=in.()",
      "/rest/v1/contacts?select=full_name&and=(full_name.gte.B,or(email.like.*acme*,email.is.null))&order=full_name",
      "/rest/v1/contacts?select=full_name&not.or=(full_name.eq.Ana%20Diaz)",
      "/rest/v1/contacts?select=full_name&full_name=match.^A&order=full_name",
      "/rest/v1/contacts?select=full_name&full_name=fts.ana",
      "/rest/v1/contacts?select=full_name&full_name=wfts(english).ben",
      "/rest/v1/contacts?select=full_name&source=cs.{\"kind\":\"import\"}",
      "/rest/v1/companies?select=name,contacts(full_name)&order=name&contacts.order=full_name.desc&contacts.limit=1",
      "/rest/v1/companies?select=name,contacts!inner(full_name)&contacts.full_name=eq.Ben%20Ito",
      "/rest/v1/companies?select=name,people:contacts(count)&order=name",
      "/rest/v1/companies?select=name,socials,lat,fit_score&order=name",
      "/rest/v1/companies?select=count",
      "/rest/v1/companies?select=name,n:count()",
      "/rest/v1/companies?select=name&fit_score=gt.50",
      "/rest/v1/companies?select=name&fit_score=isdistinct.70",
      "/rest/v1/workspaces?select=name,slug",
    ]) {
      await both(() => ({ url }));
      await both(() => ({ url, headers: { prefer: "count=exact" } }));
    }
    await both(() => ({ method: "HEAD", url: "/rest/v1/contacts?select=id", headers: { prefer: "count=exact" } }));
    await both((v) => ({ url: `/rest/v1/companies?select=name,contacts(count)&id=eq.${v.co}`, headers: one }));
    await both(() => ({ url: "/rest/v1/contacts?email=eq.none@x.example", headers: one }));
    await both(() => ({ url: "/rest/v1/contacts?select=full_name", headers: one }));
    await both((v) => ({ method: "POST", url: `/rest/v1/companies?columns=${encodeURIComponent('"workspace_id","name"')}&select=name`, headers: rep, body: [{ workspace_id: v.ws, name: "Quoted One", x: 1 }, { workspace_id: v.ws, name: "Quoted Two" }] }));
    await both(() => ({ method: "DELETE", url: "/rest/v1/companies?name=like.Quoted*", headers: rep }));
    await both((v) => ({ method: "POST", url: "/rest/v1/companies?select=name,fit_score", headers: { prefer: "return=representation,resolution=merge-duplicates" }, body: { id: v.co, workspace_id: v.ws, name: "Acme Dental Group", fit_score: 90 } }));
    await both((v) => ({ method: "POST", url: "/rest/v1/companies?on_conflict=id&select=name", headers: { prefer: "return=representation,resolution=ignore-duplicates" }, body: { id: v.co, workspace_id: v.ws, name: "Ignored" } }));
    await both(() => ({ method: "POST", url: "/rest/v1/companies", headers: rep, body: [] }));
    await both(() => ({ method: "POST", url: "/rest/v1/companies", body: [] }));
    await both(() => ({ method: "PATCH", url: "/rest/v1/contacts?email=eq.ben@acme.example&select=full_name,role", headers: rep, body: { role: "Owner" } }));
    await both(() => ({ method: "PATCH", url: "/rest/v1/contacts?email=eq.ben@acme.example", body: { role: "Founder" } }));
    await both(() => ({ method: "PATCH", url: "/rest/v1/contacts?email=eq.ben@acme.example", body: {} }));
    await both(() => ({ method: "PATCH", url: "/rest/v1/contacts?email=eq.ben@acme.example", body: [{ role: "Lead" }] }));
    await both(() => ({ method: "DELETE", url: "/rest/v1/contacts?email=eq.ben@acme.example" }));
    await both((v) => ({ method: "POST", url: "/rest/v1/rpc/contacts_not_suppressed?select=full_name,companies(name)&order=full_name.asc", body: { ws: v.ws } }));
    await both((v) => ({ method: "POST", url: "/rest/v1/rpc/contacts_not_suppressed?select=full_name&limit=1", body: { ws: v.ws }, headers: one }));
    await both((v) => ({ url: `/rest/v1/rpc/contacts_not_suppressed?ws=${v.ws}&select=full_name&full_name=eq.Ana%20Diaz` }));
    await both(() => ({ method: "POST", url: "/rest/v1/rpc/create_workspace", body: { ws_name: "Second", ws_slug: "second" }, headers: one }));
  });

  it("times the same page read on both (300 runs each, after a warm-up)", async () => {
    const read = (): Req => ({ url: "/rest/v1/contacts?select=full_name,email,companies(name,domain)&order=full_name.asc", headers: { prefer: "count=exact" } });
    for (let i = 0; i < 20; i++) await both(read);
    const t: number[] = [];
    const r: number[] = [];
    for (let i = 0; i < 300; i++) {
      t.push((await ts.call(read())).ms);
      r.push((await rs.call(read())).ms);
    }
    const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)]!.toFixed(2);
    console.log(`[gateway-parity] page read: TypeScript p50 ${q(t, 0.5)} ms p90 ${q(t, 0.9)} ms; Rust p50 ${q(r, 0.5)} ms p90 ${q(r, 0.9)} ms`);
  });

  it("answers errors the same: PostgREST codes, Postgres errors and row-level security", async () => {
    for (const r of [
      { url: "/rest/v1/nothing_here" },
      { url: "/rest/v1/contacts?select=nope" },
      { url: "/rest/v1/contacts?select=full_name&full_name=zz.1" },
      { url: "/rest/v1/contacts?select=full_name&rank=is.maybe" },
      { url: "/rest/v1/contacts?select=full_name&or=(nodot)" },
      { url: "/rest/v1/contacts?select=nothing(id)" },
      { url: "/rest/v1/contacts?select=full_name&created_at=gt.notadate" },
      { url: "/rest/v1/contacts?select=full_name&full_name=sl.1" },
      { url: "/rest/v1/contacts?select=bad%22name" },
      { url: "/rest/v1/" },
      { url: "/rest/v1/rpc" },
      { method: "POST", url: "/rest/v1/companies", raw: "{" },
      { method: "POST", url: "/rest/v1/companies", raw: "3" },
      { method: "POST", url: "/rest/v1/companies", body: { nope: 1 } },
      { method: "POST", url: "/rest/v1/companies", body: { name: "No workspace" } },
      { method: "PUT", url: "/rest/v1/companies", body: {} },
      { method: "POST", url: "/rest/v1/rpc/no_such_function", body: {} },
      { method: "POST", url: "/rest/v1/rpc/create_workspace", body: { wrong: 1 } },
      { method: "POST", url: "/rest/v1/contacts", body: { workspace_id: USER, full_name: "Intruder" } },
      { method: "POST", url: "/rest/v1/contacts", body: { workspace_id: USER, full_name: "Intruder" }, caller: anon },
      { url: "/rest/v1/contacts?select=id", caller: person(OTHER) },
      { url: "/rest/v1/contacts?select=id", caller: anon },
      { url: "/rest/v1/contacts%ZZ" },
      { url: "/realtime/v1/websocket" },
      { url: "/elsewhere" },
    ] as Req[]) {
      await both(() => r);
    }
  });

  it("answers Auth the same: settings, keys, the user, refresh, sign-out", async () => {
    await both(() => ({ url: "/auth/v1/settings", caller: anon }));
    await both(() => ({ url: "/auth/v1/.well-known/jwks.json", caller: null }));
    await both(() => ({ url: "/auth/v1/user" }));
    await both(() => ({ url: "/auth/v1/user", caller: anon }));
    await both((v) => ({ url: "/auth/v1/user", caller: null, headers: { authorization: `Bearer ${v.access}` } }));
    await both(() => ({ url: "/auth/v1/user", caller: null, headers: { authorization: "Bearer nonsense" } }));
    await both(() => ({ url: "/rest/v1/contacts?select=full_name&order=full_name", caller: null, headers: { apikey: SECRET } }));
    await both((v) => ({ url: "/rest/v1/contacts?select=full_name&order=full_name", caller: null, headers: { apikey: "sb_publishable_climbos_local", authorization: `Bearer ${v.access}` } }));
    await both(() => ({ url: "/rest/v1/contacts?select=full_name", caller: null, headers: { apikey: "sb_publishable_climbos_local" } }));
    await both((v) => ({ method: "POST", url: "/auth/v1/token?grant_type=refresh_token", caller: null, body: { refresh_token: v.refresh } }), (b, v) => (v.refresh2 = (JSON.parse(b) as { refresh_token: string }).refresh_token));
    await both((v) => ({ method: "POST", url: "/auth/v1/token?grant_type=refresh_token", caller: null, body: { refresh_token: v.refresh } }));
    await both(() => ({ method: "POST", url: "/auth/v1/token?grant_type=password", caller: null, body: {} }));
    await both(() => ({ method: "POST", url: "/auth/v1/token?grant_type=refresh_token", caller: null, raw: "{" }));
    await both((v) => ({ method: "POST", url: "/auth/v1/logout", caller: null, headers: { authorization: `Bearer ${v.access}` } }));
    await both((v) => ({ method: "POST", url: "/auth/v1/token?grant_type=refresh_token", caller: null, body: { refresh_token: v.refresh2 } }));
    await both(() => ({ url: "/auth/v1/authorize?provider=google" }));
    await both(() => ({ url: "/auth/v1/signup" }));
    await both(() => ({ method: "DELETE", url: `/auth/v1/admin/users/${OTHER}` }));
    await both(() => ({ method: "DELETE", url: `/auth/v1/admin/users/${OTHER}`, caller: service }));
  });

  it("answers Storage the same: uploads, reads, signed links, lists, removal", async () => {
    const steps: Req[] = [
      { method: "POST", url: "/storage/v1/object/exports/a/report.csv", raw: "x,y\n1,2", headers: { "content-type": "text/csv" } },
      { method: "POST", url: "/storage/v1/object/exports/a/report.csv", raw: "again", headers: { "content-type": "text/csv" } },
      { method: "PUT", url: "/storage/v1/object/exports/a/report.csv", raw: "x,y\n3,4", headers: { "content-type": "text/csv" } },
      { method: "POST", url: "/storage/v1/object/exports/b.txt", raw: "hi", headers: { "content-type": "text/plain", "x-upsert": "true" } },
      { url: "/storage/v1/object/exports/a/report.csv" },
      { url: "/storage/v1/object/exports/a/report.csv", caller: anon },
      { url: "/storage/v1/object/exports/missing.csv" },
      { url: "/storage/v1/object/authenticated/exports/b.txt" },
      { url: "/storage/v1/object/public/exports/b.txt" },
      { url: "/storage/v1/object/exports/x%2F..%2F..%2Fsecret" },
      { url: "/storage/v1/object/exports/a.__meta" },
      { method: "POST", url: "/storage/v1/object/list/exports", body: { prefix: "a" } },
      { method: "POST", url: "/storage/v1/object/list/exports", body: { prefix: "", limit: 1, offset: 5 } },
      { method: "POST", url: "/storage/v1/object/list/exports", body: { prefix: "nothing" } },
      { method: "POST", url: "/storage/v1/object/list/exports", body: { prefix: "a" }, caller: anon },
      { method: "POST", url: "/storage/v1/object/sign/exports/a/report.csv", body: { expiresIn: 60 } },
      { method: "POST", url: "/storage/v1/object/sign/exports", body: { expiresIn: 60, paths: ["a/report.csv", "b.txt"] } },
      { url: "/storage/v1/object/sign/exports/a/report.csv?token=1.abc", caller: anon },
      { method: "POST", url: "/storage/v1/object/upload/sign/exports/c.txt" },
      { method: "PUT", url: "/storage/v1/object/upload/sign/exports/c.txt?token=nope", raw: "x" },
      { method: "PATCH", url: "/storage/v1/object/exports/b.txt", raw: "x" },
      { method: "DELETE", url: "/storage/v1/object/exports", body: { prefixes: ["b.txt", "a/report.csv"] } },
      { url: "/storage/v1/object/exports/a/report.csv" },
      { url: "/storage/v1/bucket" },
    ];
    for (const r of steps) await both(() => r);
    // A signed link made by each side works on that side.
    await both(() => ({ method: "POST", url: "/storage/v1/object/exports/s.txt", raw: "signed", headers: { "content-type": "text/plain" } }));
    await both(() => ({ method: "POST", url: "/storage/v1/object/sign/exports/s.txt", body: { expiresIn: 60 } }), (b, v) => (v.signed = (JSON.parse(b) as { signedURL: string }).signedURL));
    await both((v) => ({ url: `/storage/v1${v.signed}`, caller: anon }));
    await both(() => ({ method: "POST", url: "/storage/v1/object/upload/sign/exports/u.txt" }), (b, v) => (v.upload = (JSON.parse(b) as { url: string }).url));
    await both((v) => ({ method: "PUT", url: `/storage/v1${v.upload}`, raw: "uploaded", headers: { "content-type": "text/plain" }, caller: anon }));
    await both(() => ({ url: "/storage/v1/object/exports/u.txt" }));
  });
});
