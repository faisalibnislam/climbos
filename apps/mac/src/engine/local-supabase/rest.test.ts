import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { openLocalPg, type LocalPg } from "./pg";
import { handleRest, parseQuery, parseSelect, RestError, type RestRequest } from "./rest";
import { loadSchema, type SchemaCache } from "./schema";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let userId: string;
let otherId: string;
let workspaceId: string;

function req(method: string, path: string, opts: { query?: string; body?: unknown; headers?: Record<string, string>; as?: string | null } = {}): RestRequest {
  const sub = opts.as === undefined ? userId : opts.as;
  return {
    method,
    path,
    query: new URLSearchParams(opts.query ?? ""),
    headers: opts.headers ?? {},
    body: opts.body,
    role: sub === null ? "service_role" : "authenticated",
    claims: sub === null ? {} : { sub, email: "owner@example.com" },
  };
}
const call = (r: RestRequest) => handleRest(pg, () => schema, r);

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  schema = await loadSchema(pg.db);
  const add = async (email: string) =>
    (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ($1, '{}') returning id", [email])).rows[0]!.id;
  userId = await add("owner@example.com");
  otherId = await add("other@example.com");
  const ws = await call(req("POST", "rpc/create_workspace", { body: { ws_name: "Formkit", ws_slug: "formkit" } }));
  workspaceId = ws.body as string;
}, 120_000);

describe("select and filter parsing", () => {
  it("reads columns, aliases, casts, JSON paths, embeds, hints and counts", () => {
    expect(parseSelect("id, name:full_name, created_at::text, payload->>audit_id, companies!company_id(name), items:plan_items!inner(id), contacts(count)")).toEqual([
      { kind: "col", path: "id", alias: "id", cast: undefined },
      { kind: "col", path: "full_name", alias: "name", cast: undefined },
      { kind: "col", path: "created_at", alias: "created_at", cast: "text" },
      { kind: "col", path: "payload->>audit_id", alias: "audit_id", cast: undefined },
      { kind: "embed", name: "companies", alias: "companies", hint: "company_id", inner: false, children: [{ kind: "col", path: "name", alias: "name", cast: undefined }] },
      { kind: "embed", name: "plan_items", alias: "items", hint: undefined, inner: true, children: [{ kind: "col", path: "id", alias: "id", cast: undefined }] },
      { kind: "embed", name: "contacts", alias: "contacts", hint: undefined, inner: false, children: [{ kind: "count", alias: "count" }] },
    ]);
  });

  it("reads filters, or trees, order, limit and embed options", () => {
    const pq = parseQuery(new URLSearchParams("status=eq.done&or=(a.is.null,and(b.gte.4,c.neq.x))&order=rank.asc.nullslast,id.desc&limit=5&plan_items.order=rank.desc&plan_items.limit=2"));
    expect(pq.filters.get("")).toHaveLength(2);
    expect(pq.order.get("")).toEqual([{ col: "rank", dir: "asc", nulls: "last" }, { col: "id", dir: "desc", nulls: undefined }]);
    expect(pq.limit.get("")).toBe(5);
    expect(pq.order.get("plan_items")).toEqual([{ col: "rank", dir: "desc", nulls: undefined }]);
    expect(pq.limit.get("plan_items")).toBe(2);
  });
});

describe("local PostgREST against the real migrations", () => {
  it("created the workspace through RPC", () => {
    expect(workspaceId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("inserts, reads back with embeds and counts, and filters", async () => {
    const company = await call(
      req("POST", "companies", { body: { workspace_id: workspaceId, name: "Acme Dental", domain: "acme.example" }, headers: { prefer: "return=representation" }, query: "select=id,name" }),
    );
    expect(company.status).toBe(201);
    const companyId = (company.body as { id: string }[])[0]!.id;
    await call(
      req("POST", "contacts", {
        body: [
          { workspace_id: workspaceId, full_name: "Ana Diaz", email: "ana@acme.example", company_id: companyId },
          { workspace_id: workspaceId, full_name: "Ben Ito", email: "ben@acme.example", company_id: companyId },
        ],
      }),
    );

    const contacts = await call(req("GET", "contacts", { query: "select=full_name,email,companies(name,domain)&workspace_id=eq." + workspaceId + "&order=full_name.asc" }));
    expect(contacts.body).toEqual([
      { full_name: "Ana Diaz", email: "ana@acme.example", companies: { name: "Acme Dental", domain: "acme.example" } },
      { full_name: "Ben Ito", email: "ben@acme.example", companies: { name: "Acme Dental", domain: "acme.example" } },
    ]);

    const withCount = await call(req("GET", "companies", { query: `select=name,contacts(count)&id=eq.${companyId}`, headers: { accept: "application/vnd.pgrst.object+json" } }));
    expect(withCount.body).toEqual({ name: "Acme Dental", contacts: [{ count: 2 }] });

    const filtered = await call(
      req("GET", "contacts", { query: `select=full_name&or=(full_name.ilike.*ana*,email.eq.nobody@x.example)&email=in.("ana@acme.example","zed@x.example")`, headers: { prefer: "count=exact" } }),
    );
    expect(filtered.body).toEqual([{ full_name: "Ana Diaz" }]);
    expect(filtered.headers["content-range"]).toBe("0-0/1");
  });

  it("takes supabase-js's quoted ?columns= on a multi-row insert", async () => {
    const r = await call(
      req("POST", "companies", {
        query: `columns=${encodeURIComponent('"workspace_id","name"')}&select=name`,
        body: [
          { workspace_id: workspaceId, name: "Quoted One" },
          { workspace_id: workspaceId, name: "Quoted Two" },
        ],
        headers: { prefer: "return=representation" },
      }),
    );
    expect(r.status).toBe(201);
    expect(r.body).toEqual([{ name: "Quoted One" }, { name: "Quoted Two" }]);
    await call(req("DELETE", "companies", { query: "name=like.Quoted*" }));
  });

  it("embeds a table's relations in a function's rows (contacts_not_suppressed() with companies)", async () => {
    const r = await call(req("POST", "rpc/contacts_not_suppressed", { query: "select=full_name,companies(name,domain)&order=full_name.asc", body: { ws: workspaceId } }));
    expect(r.body).toEqual([
      { full_name: "Ana Diaz", companies: { name: "Acme Dental", domain: "acme.example" } },
      { full_name: "Ben Ito", companies: { name: "Acme Dental", domain: "acme.example" } },
    ]);
  });

  it("updates and deletes with filters and returns rows", async () => {
    const up = await call(req("PATCH", "contacts", { query: "email=eq.ben@acme.example&select=full_name,role", body: { role: "Owner" }, headers: { prefer: "return=representation" } }));
    expect(up.body).toEqual([{ full_name: "Ben Ito", role: "Owner" }]);
    const del = await call(req("DELETE", "contacts", { query: "email=eq.ben@acme.example" }));
    expect(del.status).toBe(204);
    const left = await call(req("GET", "contacts", { query: "select=email" }));
    expect(left.body).toEqual([{ email: "ana@acme.example" }]);
  });

  it("applies row-level security: another user sees nothing and can't write", async () => {
    const seen = await call(req("GET", "contacts", { query: "select=id", as: otherId }));
    expect(seen.body).toEqual([]);
    await expect(call(req("POST", "contacts", { body: { workspace_id: workspaceId, full_name: "Intruder" }, as: otherId }))).rejects.toBeInstanceOf(RestError);
  });

  it("answers single() with 406 when no row matches, like PostgREST", async () => {
    await expect(call(req("GET", "contacts", { query: "email=eq.none@x.example", headers: { accept: "application/vnd.pgrst.object+json" } }))).rejects.toMatchObject({ status: 406, code: "PGRST116" });
  });
});
