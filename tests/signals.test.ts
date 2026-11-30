// Buying signals and company facts (supabase/migrations/20261130110000_signals.sql):
// who reads and writes signals, the page snapshots, which companies the
// weekly watch looks at, the watch task itself, and enrichment writing
// facts, hiring, directors and signals.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import type { HiringSummary, SiteSnapshot } from "../packages/leads/src";
import type { CompanyEnrichment } from "../packages/leads/src/people";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { loadCompaniesHouseKey, makeEnrichCompany, type EnrichOptions } from "../apps/worker/src/tasks/enrich-company";
import { makeWatchSignals } from "../apps/worker/src/tasks/watch-signals";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;
let company: string;

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0]!.id);
const rows = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const addCompany = async (workspace: string, name: string, website: string | null = null) =>
  (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website) values ($1, $2, $3) returning id", [workspace, name, website]))[0]!.id;

const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await newWorkspace(owner, "acme");
  rivalWs = await newWorkspace(rival, "rival");
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
  company = await addCompany(ws, "Smile", "https://smile.test");
});

describe("company_signals", () => {
  it("members read their workspace's signals; nobody writes them directly", async () => {
    await svc("insert into public.company_signals (workspace_id, company_id, kind, title, detail) values ($1, $2, 'website_change', 'Pricing page changed', '{\"page\":\"pricing\"}')", [ws, company]);
    expect(await rows(viewer, "select kind, title from public.company_signals where company_id = $1", [company])).toEqual([{ kind: "website_change", title: "Pricing page changed" }]);
    expect(await rows(rival, "select * from public.company_signals")).toEqual([]);
    await expect(rows(editor, "insert into public.company_signals (workspace_id, company_id, kind, title) values ($1, $2, 'hiring', 'x')", [ws, company])).rejects.toThrow(/permission denied/);
    await expect(rows(editor, "update public.company_signals set seen_at = now()")).rejects.toThrow(/permission denied/);
    await expect(rows(owner, "delete from public.company_signals")).rejects.toThrow(/permission denied/);
  });

  it("keeps kinds, titles and links in check", async () => {
    const theirs = await addCompany(rivalWs, "Theirs");
    await expect(svc("insert into public.company_signals (workspace_id, company_id, kind, title) values ($1, $2, 'gossip', 'x')", [ws, company])).rejects.toThrow(/check constraint/);
    await expect(svc("insert into public.company_signals (workspace_id, company_id, kind, title) values ($1, $2, 'hiring', '')", [ws, company])).rejects.toThrow(/check constraint/);
    await expect(svc("insert into public.company_signals (workspace_id, company_id, kind, title) values ($1, $2, 'hiring', 'x')", [ws, theirs])).rejects.toThrow(/another workspace/);
  });

  it("record_company_signals: editors add hiring and registry signals, at most 5 at a time", async () => {
    const add = (userId: string, target: string, signals: unknown) => rows<{ n: number }>(userId, "select public.record_company_signals($1, $2::jsonb) as n", [target, JSON.stringify(signals)]);
    expect((await add(editor, company, [{ kind: "hiring", title: "Hiring: 3 open roles", detail: { open_roles: 3 } }, { kind: "registry", title: "New director", detail: "not an object" }]))[0]!.n).toBe(2);
    const added = await svc<{ kind: string; detail: unknown }>("select kind, detail from public.company_signals where company_id = $1 and kind <> 'website_change' order by kind", [company]);
    expect(added).toEqual([{ kind: "hiring", detail: { open_roles: 3 } }, { kind: "registry", detail: {} }]);
    await expect(add(viewer, company, [{ kind: "hiring", title: "x" }])).rejects.toThrow(/Only owners and editors/);
    await expect(add(rival, company, [{ kind: "hiring", title: "x" }])).rejects.toThrow(/Only owners and editors/);
    await expect(add(editor, company, [{ kind: "website_change", title: "x" }])).rejects.toThrow(/Only hiring and registry/);
    await expect(add(editor, company, Array.from({ length: 6 }, () => ({ kind: "hiring", title: "x" })))).rejects.toThrow(/At most 5/);
    await expect(rows(viewer, "select public.record_company_signals($1, '{}'::jsonb)", [company])).rejects.toThrow(/Only owners and editors/);
  });

  it("mark_company_signals_seen: editors mark a company's signals seen for everyone", async () => {
    await expect(rows(viewer, "select public.mark_company_signals_seen($1)", [company])).rejects.toThrow(/Only owners and editors/);
    await expect(rows(rival, "select public.mark_company_signals_seen($1)", [company])).rejects.toThrow(/Only owners and editors/);
    const [{ n }] = (await rows<{ n: number }>(editor, "select public.mark_company_signals_seen($1) as n", [company])) as [{ n: number }];
    expect(n).toBe(3);
    expect(await rows(viewer, "select 1 from public.company_signals where company_id = $1 and seen_at is null", [company])).toEqual([]);
  });

  it("goes with its company", async () => {
    const gone = await addCompany(ws, "Gone");
    await svc("insert into public.company_signals (workspace_id, company_id, kind, title) values ($1, $2, 'hiring', 'x')", [ws, gone]);
    await rows(owner, "delete from public.companies where id = $1", [gone]);
    expect(await svc("select 1 from public.company_signals where company_id = $1", [gone])).toEqual([]);
  });
});

describe("company facts, hiring and snapshots", () => {
  it("stores facts and hiring as objects (hiring may be empty)", async () => {
    await rows(editor, "update public.companies set facts = '{\"employees\":{\"value\":\"11-50\",\"count\":20}}', hiring = null where id = $1", [company]);
    await expect(rows(editor, "update public.companies set facts = '[]' where id = $1", [company])).rejects.toThrow(/check constraint/);
    await expect(rows(editor, "update public.companies set hiring = 'null'::jsonb where id = $1", [company])).rejects.toThrow(/check constraint/);
  });

  it("keeps page snapshots for the worker only", async () => {
    await svc("insert into public.company_page_snapshots (company_id, workspace_id, kind, url, hash) values ($1, $2, 'home', 'https://smile.test/', $3)", [company, ws, "a".repeat(64)]);
    await expect(rows(owner, "select * from public.company_page_snapshots")).rejects.toThrow(/permission denied/);
    await expect(svc("insert into public.company_page_snapshots (company_id, workspace_id, kind, url, hash) values ($1, $2, 'blog', 'x', $3)", [company, ws, "a".repeat(64)])).rejects.toThrow(/check constraint/);
    await svc("delete from public.company_page_snapshots");
  });

  it("accepts a Companies House key in the admin console's secrets", async () => {
    await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ('companies_house', 'CH', 'x', '1234')");
    await svc("delete from public.platform_secrets where provider = 'companies_house'");
  });
});

describe("signal_watch_targets", () => {
  it("picks companies with a website on an open deal or in a list, least recently checked first, within the caps", async () => {
    const w2 = await newWorkspace(owner, "watch");
    const onDeal = await addCompany(w2, "On deal", "https://a.test");
    const won = await addCompany(w2, "Won deal", "https://b.test");
    const listed = await addCompany(w2, "Listed", "https://c.test");
    const noSite = await addCompany(w2, "No site");
    const fresh = await addCompany(w2, "Checked yesterday", "https://d.test");
    await addCompany(w2, "Untouched", "https://e.test");
    await svc("insert into public.deals (workspace_id, title, company_id, stage) values ($1, 'a', $2, 'qualified'), ($1, 'b', $3, 'won'), ($1, 'c', $4, 'lead'), ($1, 'd', $5, 'lead')", [w2, onDeal, won, noSite, fresh]);
    const list = (await svc<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'L', 'static') returning id", [w2]))[0]!.id;
    await svc("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, listed, w2]);
    await svc("update public.companies set signals_checked_at = now() - interval '1 day' where id = $1", [fresh]);
    await svc("update public.companies set signals_checked_at = now() - interval '8 days' where id = $1", [listed]);
    const targets = async (per: number, total: number) =>
      (await svc<{ company_id: string }>("select company_id from public.signal_watch_targets($1, $2, '6 days') where workspace_id = $3", [per, total, w2])).map((r) => r.company_id);
    expect(await targets(10, 100)).toEqual([onDeal, listed]); // never checked first
    expect(await targets(1, 100)).toEqual([onDeal]);
    // A suspended workspace isn't watched.
    await svc("update public.workspaces set suspended_at = now() where id = $1", [w2]);
    expect(await targets(10, 100)).toEqual([]);
    await svc("update public.workspaces set suspended_at = null where id = $1", [w2]);
    await expect(rows(owner, "select * from public.signal_watch_targets(1, 1, '1 day')")).rejects.toThrow(/permission denied/);
  });
});

describe("watch_signals task", () => {
  const hiring = (n: number): HiringSummary => ({ provider: "lever", board_url: "https://jobs.lever.co/bake", open_roles: n, more: false, departments: [], titles: ["Baker"], locations: [], checked_at: "2026-11-29T00:00:00Z" });
  const page = (kind: "home" | "pricing", content: string, hash: string) => ({ kind, url: `https://bake.test/${kind === "home" ? "" : kind}`, content, hash: hash.repeat(64).slice(0, 64) });

  it("stores snapshots the first time, then signals changed pages and more hiring", async () => {
    const w3 = await newWorkspace(owner, "bakery");
    const bake = await addCompany(w3, "Bake", "https://bake.test");
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Bake deal', $2)", [w3, bake]);
    let snap: SiteSnapshot = { url: "https://bake.test/", pages: [page("home", "Welcome", "a"), page("pricing", "Loaf £3. Cake £20.", "b")], boards: [{ provider: "lever", token: "bake", url: "https://jobs.lever.co/bake" }] };
    let roles = 2;
    const seen: string[] = [];
    const task = makeWatchSignals({ db: workerDb(), snapshot: async (w) => (seen.push(w), snap), hiring: async () => hiring(roles) });
    const signals = () => svc<{ kind: string; title: string; detail: Record<string, unknown> }>("select kind, title, detail from public.company_signals where company_id = $1 order by detected_at, title", [bake]);

    await task({}, ctx);
    expect(seen).toContain("https://bake.test");
    expect((await signals()).map((s) => s.title)).toEqual(["Hiring: 2 open roles on Lever"]);
    expect(await svc("select kind, hash from public.company_page_snapshots where company_id = $1 order by kind", [bake])).toEqual([
      { kind: "home", hash: "a".repeat(64) },
      { kind: "pricing", hash: "b".repeat(64) },
    ]);
    expect((await svc<{ hiring: HiringSummary; checked: boolean }>("select hiring, signals_checked_at is not null as checked from public.companies where id = $1", [bake]))[0]).toMatchObject({ hiring: { open_roles: 2 }, checked: true });

    // Checked a moment ago: the next run leaves it alone.
    seen.length = 0;
    await task({}, ctx);
    expect(seen).not.toContain("https://bake.test");

    // A week later: the pricing page changed and they're hiring a lot more.
    await svc("update public.companies set signals_checked_at = now() - interval '7 days' where id = $1", [bake]);
    snap = { ...snap, pages: [page("home", "Welcome", "a"), page("pricing", "Loaf £4. Cake £25. Delivery now free.", "c")] };
    roles = 9;
    await task({}, ctx);
    const all = await signals();
    expect(all.map((s) => s.title).sort()).toEqual(["Hiring surge: 9 open roles, up from 2", "Hiring: 2 open roles on Lever", "Pricing page changed"]);
    expect(all.find((s) => s.title === "Pricing page changed")!.detail).toMatchObject({ page: "pricing", before: expect.stringContaining("£3"), after: expect.stringContaining("£4") });
    expect((await svc<{ changed: boolean }>("select changed_at is not null as changed from public.company_page_snapshots where company_id = $1 and kind = 'pricing'", [bake]))[0]!.changed).toBe(true);
    // Members see the signals.
    expect(await rows(owner, "select count(*)::int as n from public.company_signals where company_id = $1", [bake])).toEqual([{ n: 3 }]);
  });

  it("marks a company checked even when its site can't be read, keeping its hiring summary", async () => {
    const w4 = await newWorkspace(owner, "broken");
    const broken = await addCompany(w4, "Broken", "https://broken.test");
    await svc("update public.companies set hiring = $2::jsonb where id = $1", [broken, JSON.stringify(hiring(5))]);
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'x', $2)", [w4, broken]);
    const task = makeWatchSignals({ db: workerDb(), snapshot: async (w) => { if (w.includes("broken")) throw new Error("down"); return { url: w, pages: [], boards: [] }; }, hiring: async () => null });
    await task({}, ctx);
    expect((await svc<{ open_roles: number; checked: boolean }>("select (hiring->>'open_roles')::int as open_roles, signals_checked_at is not null as checked from public.companies where id = $1", [broken]))[0]).toEqual({ open_roles: 5, checked: true });
  });

  it("rereads a job board enrichment found elsewhere on the site", async () => {
    const w5 = await newWorkspace(owner, "elsewhere");
    const shop = await addCompany(w5, "Shop", "https://shop.test");
    await svc("update public.companies set hiring = $2::jsonb where id = $1", [shop, JSON.stringify(hiring(1))]);
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'x', $2)", [w5, shop]);
    const asked: string[] = [];
    const task = makeWatchSignals({
      db: workerDb(),
      snapshot: async (w) => ({ url: w, pages: [page("home", "Shop", "d")], boards: [] }),
      hiring: async (boards) => (asked.push(...boards.map((b) => `${b.provider}:${b.token}`)), hiring(6)),
    });
    await task({}, ctx);
    expect(asked).toContain("lever:bake");
    expect((await svc<{ title: string }>("select title from public.company_signals where company_id = $1", [shop])).map((s) => s.title)).toEqual(["Hiring surge: 6 open roles, up from 1"]);
  });
});

describe("enrich_company: facts, hiring, directors and signals", () => {
  it("writes them with the run, and reads the Companies House key from the admin console", async () => {
    const key = randomBytes(32);
    await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ('companies_house', 'CH', $1, '7890')", [seal("ch-secret-7890", key)]);
    expect(await as(db, { role: "service_role" }, (tx) => loadCompaniesHouseKey(tx as unknown as Queryable, { CONNECTIONS_KEY: key.toString("base64") }))).toBe("ch-secret-7890");
    expect(await as(db, { role: "service_role" }, (tx) => loadCompaniesHouseKey(tx as unknown as Queryable, { COMPANIES_HOUSE_API_KEY: "from-env" }))).toBe("from-env");
    await svc("delete from public.platform_secrets where provider = 'companies_house'");
    expect(await as(db, { role: "service_role" }, (tx) => loadCompaniesHouseKey(tx as unknown as Queryable, {}))).toBeNull();

    const target = await addCompany(ws, "Smile Dental", "https://smiledental.test");
    const hire: HiringSummary = { provider: "greenhouse", board_url: "https://job-boards.greenhouse.io/smile", open_roles: 3, more: false, departments: [{ name: "Clinical", count: 3 }], titles: ["Dental nurse"], locations: [], checked_at: "2026-11-29T00:00:00Z" };
    const outcome: CompanyEnrichment = {
      facts: { url: "https://smiledental.test/", title: null, description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null },
      pattern: null,
      companyEmail: null,
      people: [
        { name: "Nia New", firstName: "Nia", lastName: "New", role: "Director", seniority: "director", linkedin: null, foundOn: "https://find-and-update.company-information.service.gov.uk/company/1/officers", source: "companies_house", appointedOn: new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10), email: null, phone: null, log: [], costCredits: 0 },
      ],
      log: [
        { source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 5 },
        { source: "hiring", ok: true, fields: ["hiring"], confidence: 0.95, costCredits: 0, ms: 5, note: "3 open roles on Greenhouse (Clinical)." },
        { source: "companies_house", ok: true, fields: ["founded", "industry"], confidence: 0.9, costCredits: 0, ms: 5 },
      ],
      costCredits: 0,
      hiring: hire,
      registry: { facts: { founded: { value: "2012-03-04", year: 2012, source: "companies_house", at: "2026-11-29T00:00:00Z" }, registry_ids: { value: { companies_house: "1" }, at: "2026-11-29T00:00:00Z" } }, directors: [], log: [] },
    };
    const seen: EnrichOptions[] = [];
    const task = makeEnrichCompany({ db: workerDb(), paidCostCredits: 0, enrich: async (_c, opts) => (seen.push(opts), outcome), loadCompaniesHouseKey: async () => "ch-key" });
    const id = (await rows<{ id: string }>(editor, "select public.enqueue_job($1, 'enrich_company', $2::jsonb) as id", [ws, JSON.stringify({ company_id: target })]))[0]!.id;
    await task({ request_id: id, workspace_id: ws }, ctx);
    expect(seen[0]).toMatchObject({ companiesHouseKey: "ch-key" });

    const c = (await rows<{ facts: Record<string, any>; hiring: HiringSummary; score_reasons: { factor: string }[] }>(viewer, "select facts, hiring, score_reasons from public.companies where id = $1", [target]))[0]!;
    expect(c.facts).toMatchObject({ founded: { year: 2012, source: "companies_house" }, registry_ids: { value: { companies_house: "1" } } });
    expect(c.hiring).toMatchObject({ open_roles: 3 });
    expect(c.score_reasons.map((r) => r.factor)).toContain("hiring");
    expect(await rows(viewer, "select full_name, role, consent, source->>'kind' as source from public.contacts where company_id = $1", [target])).toEqual([
      { full_name: "Nia New", role: "Director", consent: "none", source: "companies_house" },
    ]);
    expect((await rows<{ kind: string; title: string }>(viewer, "select kind, title from public.company_signals where company_id = $1 order by kind", [target])).map((s) => s.kind)).toEqual(["hiring", "registry"]);
    expect((await rows<{ source: string }>(viewer, "select source from public.enrichment_log where company_id = $1 order by id", [target])).map((l) => l.source)).toEqual(["website", "hiring", "companies_house"]);
  });
});
