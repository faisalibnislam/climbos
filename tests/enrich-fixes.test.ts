// Enrichment fixes (supabase/migrations/20261201080000_enrichment_fixes.sql):
// keys from the admin console (Reacher, BetterContact, every search provider),
// the shared search cache and the one meter, paid answers kept per workspace,
// phone lookups for owners only, companies.tech and company_tools agreeing,
// and a company's website found from its people's emails.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createWebSearch, type CompanyEnrichment } from "../packages/leads/src";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { loadBetterContactKey, loadReacherConfig, loadSearchKeys } from "../apps/worker/src/platform-keys";
import { dbSearchCache, dbSearchMeter, searchesLeft } from "../apps/worker/src/search";
import { seal } from "../apps/worker/src/secrets";
import { dbPaidCache, makeEnrichCompany, type EnrichOptions } from "../apps/worker/src/tasks/enrich-company";
import { recordTools } from "../apps/worker/src/tasks/watch-signals";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let ws: string;
let other: string;
let outsider: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const rows = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asService = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "r@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  // One team sees every workspace (team roles), so the Owner makes the second one too.
  other = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('rival', 'rival') as id")).rows[0]!.id);
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
});

describe("keys from the admin console", () => {
  it("reads Reacher, BetterContact and every search provider, with the environment as the fallback", async () => {
    const key = randomBytes(32);
    const env = { CONNECTIONS_KEY: key.toString("base64"), REACHER_FROM_EMAIL: "hello@climbos.app" };
    const add = (provider: string, plain: string) => svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ($1, 'x', $2, 'abcd')", [provider, seal(plain, key)]);
    await add("reacher", "https://climbos-reacher.fly.dev s3cret");
    await add("bettercontact", "bc-key");
    await add("dataforseo", "me@x.com:pw");
    await add("brave_search", "brave-key");
    expect(await asService((q) => loadReacherConfig(q, env))).toEqual({ baseUrl: "https://climbos-reacher.fly.dev", secret: "s3cret", fromEmail: "hello@climbos.app" });
    expect(await asService((q) => loadBetterContactKey(q, env))).toBe("bc-key");
    expect(await asService((q) => loadSearchKeys(q, { ...env, SERPER_API_KEY: "serper-env" }))).toEqual({ serper: "serper-env", brave: "brave-key", dataforseo: { login: "me@x.com", password: "pw" } });
    // Without CONNECTIONS_KEY (or with another one): the environment.
    expect(await asService((q) => loadReacherConfig(q, { REACHER_URL: "https://r.env", REACHER_SECRET: "e" }))).toEqual({ baseUrl: "https://r.env", secret: "e" });
    expect(await asService((q) => loadBetterContactKey(q, {}))).toBeNull();
    await svc("delete from public.platform_secrets");
  });
});

describe("the one search meter and the shared cache", () => {
  it("counts paid searches per workspace and purpose against the cap; cached answers are free", async () => {
    const calls: string[] = [];
    const fetch = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ organic: [{ title: "Acme", link: "https://acme.test/", snippet: "" }], news: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof globalThis.fetch;
    const wdb = workerDb();
    const service = (workspace: string) => createWebSearch({ keys: { serper: "k" }, fetch, cache: dbSearchCache(wdb), meter: dbSearchMeter(wdb, workspace) });
    await service(ws).web("acme dental leeds", { purpose: "website" });
    await service(ws).web('"Ana Lee" "Acme" site:linkedin.com/in', { purpose: "profile" });
    await service(ws).news('"Acme"');
    // The same query from another workspace: from the shared cache, nobody pays.
    await service(other).web("Acme Dental  Leeds", { purpose: "website" });
    expect(calls).toHaveLength(3);
    const usage = await rows<{ u: { cap: number; used: number; by_purpose: Record<string, number> } }>(viewer, "select public.web_search_usage_month($1) as u", [ws]);
    expect(usage[0]!.u).toMatchObject({ cap: 300, used: 3, by_purpose: { website: 1, profile: 1, news: 1 }, phone_cost_credits: 10 });
    expect(await asService((q) => searchesLeft(q, ws))).toBe(297);
    expect(await asService((q) => searchesLeft(q, other))).toBe(300);
    // Members see only their workspace's meter; nobody writes it but the service role.
    expect(await rows(outsider, "select public.web_search_usage_month($1) as u", [other])).toEqual([{ u: null }]);
    await expect(rows(editor, "insert into public.web_search_usage (workspace_id, purpose, provider) values ($1, 'website', 'serper')", [ws])).rejects.toThrow(/permission denied/);
    await expect(rows(editor, "select * from public.web_search_cache")).rejects.toThrow(/permission denied/);
    // The cap is the admin's setting.
    await svc("insert into public.platform_settings (key, value) values ('web_search_monthly_cap', '3') on conflict (key) do update set value = excluded.value");
    await expect(service(ws).web("something new", { purpose: "discovery" })).rejects.toThrow(/used up/);
    await svc("update public.platform_settings set value = '300' where key = 'web_search_monthly_cap'");
  });

  it("keeps paid answers per workspace", async () => {
    const cache = dbPaidCache(workerDb(), ws);
    await cache.set("bettercontact:e:ana|lee|acme.test||", { result: { email: "ana@acme.test" } }, 60);
    expect(await cache.get("bettercontact:e:ana|lee|acme.test||")).toEqual({ result: { email: "ana@acme.test" } });
    expect(await dbPaidCache(workerDb(), other).get("bettercontact:e:ana|lee|acme.test||")).toBeNull();
    await expect(rows(owner, "select * from public.paid_lookup_cache")).rejects.toThrow(/permission denied/);
  });
});

describe("phone lookups", () => {
  it("only owners turn them on, like paid lookups", async () => {
    await expect(rows(editor, "insert into public.lead_settings (workspace_id, enrich_phone) values ($1, true)", [ws])).rejects.toThrow(/Only an Owner or Admin/);
    await rows(owner, "insert into public.lead_settings (workspace_id, allow_paid_lookups, monthly_paid_cap_credits, enrich_phone) values ($1, true, 100, true)", [ws]);
    await expect(rows(editor, "update public.lead_settings set enrich_phone = false where workspace_id = $1", [ws])).rejects.toThrow(/Only an Owner or Admin/);
  });

  it("enrichment reserves for an email and a phone per person and passes BetterContact's key, phone choice and cache", async () => {
    const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Phone Co', 'https://phone.test', 'phone.test') returning id", [ws]))[0]!.id;
    const seen: EnrichOptions[] = [];
    const outcome: CompanyEnrichment = {
      facts: { url: "https://phone.test/", title: null, description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null },
      pattern: null,
      companyEmail: null,
      people: [],
      log: [{ source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 1 }],
      costCredits: 0,
    };
    const task = makeEnrichCompany({ db: workerDb(), paidCostCredits: 1, loadBetterContactKey: async () => "bc", enrich: async (_c, o) => (seen.push(o), outcome) });
    const id = (await rows<{ id: string }>(editor, "select public.enqueue_job($1, 'enrich_company', $2::jsonb) as id", [ws, JSON.stringify({ company_id: company })]))[0]!.id;
    await task({ request_id: id, workspace_id: ws }, ctx);
    // 15 people at the worst case of 1 + 10 credits, within the cap of 100.
    expect(seen[0]).toMatchObject({ allowPaid: true, budgetCredits: 100, betterContactKey: "bc", enrichPhone: true, phoneCostCredits: 10 });
    expect(seen[0]!.paidCache).toBeTruthy();
    // No BetterContact key anywhere: nothing is reserved.
    const none = makeEnrichCompany({ db: workerDb(), paidCostCredits: 1, loadBetterContactKey: async () => null, enrich: async (_c, o) => (seen.push(o), outcome) });
    const id2 = (await rows<{ id: string }>(editor, "select public.enqueue_job($1, 'enrich_company', $2::jsonb) as id", [ws, JSON.stringify({ company_id: company })]))[0]!.id;
    await none({ request_id: id2, workspace_id: ws }, ctx);
    expect(seen[1]).toMatchObject({ allowPaid: false, budgetCredits: 0 });
  });
});

describe("companies.tech and company_tools agree", () => {
  it("tools newly in a company's tech appear in company_tools, and the watch's tools appear in tech", async () => {
    const c = (await svc<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Tool Co') returning id", [ws]))[0]!.id;
    await svc(`update public.companies set tech = '[{"name":"WordPress","category":"CMS"},{"name":"HubSpot","category":"CRM"},{"name":"Meta Pixel","category":"Analytics"}]' where id = $1`, [c]);
    expect(await rows(viewer, "select name, grp, missing, removed_at from public.company_tools where company_id = $1 order by name", [c])).toEqual([
      { name: "HubSpot", grp: "crm", missing: 0, removed_at: null },
      { name: "Meta Pixel", grp: "ads", missing: 0, removed_at: null },
      // Intelligence step 2: every technology has a history, the website platform included.
      { name: "WordPress", grp: "cms", missing: 0, removed_at: null },
    ]);
    // The weekly watch saw Calendly too, and HubSpot is still there: companies.tech lists both.
    await asService((q) =>
      recordTools(q, { workspace_id: ws, company_id: c, website: "https://tool.test", domain: "tool.test" }, [
        { name: "HubSpot", group: "crm", source: "climbos" },
        { name: "Calendly", group: "booking", source: "webappanalyzer" },
      ], "https://tool.test/"),
    );
    const tech = (await rows<{ tech: { name: string }[] }>(viewer, "select tech from public.companies where id = $1", [c]))[0]!.tech.map((t) => t.name);
    expect(tech).toEqual(["WordPress", "HubSpot", "Meta Pixel", "Calendly"]);
    // A missed tool isn't reset by the sync (the watch counts misses before calling it gone).
    expect((await rows<{ missing: number }>(viewer, "select missing from public.company_tools where company_id = $1 and name = 'Meta Pixel'", [c]))[0]!.missing).toBe(1);
  });
});

describe("a company's website from places already known", () => {
  it("uses its people's work email domain before any web search", async () => {
    const c = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, email) values ($1, 'Domain Co', 'domainco@gmail.com') returning id", [ws]))[0]!.id;
    await svc("insert into public.contacts (workspace_id, company_id, full_name, email, kind, consent) values ($1, $2, 'Ana Lee', 'ana@domainco.test', 'business', 'none')", [ws, c]);
    const sites: string[] = [];
    const task = makeEnrichCompany({
      db: workerDb(),
      paidCostCredits: 0,
      loadSearch: async () => ({ provider: "serper", apiKey: "k" }),
      enrich: async (company) => {
        sites.push(company.website);
        return {
          facts: { url: company.website, title: null, description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null },
          pattern: null,
          companyEmail: null,
          people: [],
          log: [{ source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 1 }],
          costCredits: 0,
        };
      },
    });
    const id = (await rows<{ id: string }>(editor, "select public.enqueue_job($1, 'enrich_company', $2::jsonb) as id", [ws, JSON.stringify({ company_id: c })]))[0]!.id;
    await task({ request_id: id, workspace_id: ws }, ctx);
    expect(sites).toEqual(["https://domainco.test/"]);
    expect(await rows(viewer, "select 1 from public.enrichment_log where company_id = $1 and source = 'web_search'", [c])).toEqual([]);
    expect(await rows(viewer, "select website, domain from public.companies where id = $1", [c])).toEqual([{ website: "https://domainco.test/", domain: "domainco.test" }]);
    const log = await rows<{ source: string; note: string }>(viewer, "select source, note from public.enrichment_log where company_id = $1 order by id limit 1", [c]);
    expect(log[0]).toMatchObject({ source: "website_lookup", note: expect.stringMatching(/people's work email/) });
  });
});

describe("platform keys", () => {
  it("accepts Reacher and DataForSEO keys", async () => {
    await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ('reacher', 'Fly', 'v1.a.b.c', 'abcd'), ('dataforseo', 'Main', 'v1.a.b.c', 'abcd')");
    await expect(svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ('made_up', 'x', 'v1.a.b.c', 'abcd')")).rejects.toThrow(/check constraint/);
    await svc("delete from public.platform_secrets");
  });
});
