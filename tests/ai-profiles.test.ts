// Company profiles and job-post needs on the worker (feat/ai-profiles,
// migration 20261216100000_ai_profiles.sql) on PGlite: the company_profile job
// kind and its Cancel, a profile saved on the company and as a public fact,
// the fit score reading it, the freshness skip, another workspace reusing the
// fact, cancelling, and job-post needs stored once with their signals.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { prepareJobNeeds, queueProfile, rescoreOne, runCompanyProfile, writeJobNeeds } from "../apps/worker/src/profiles";
import { makeCompanyProfile } from "../apps/worker/src/tasks/company-profile";
import { MIGRATION_JOB_KINDS } from "../apps/mac/src/engine/directory/search";
import { Cancelled, type CompanyProfile } from "../packages/leads/src/profile";

let db: PGlite;
let owner: string;
let ws: string;
let wsB: string;
const ids: Record<string, string> = {};

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });

const HOME = `<html lang="en"><head><title>Roofline Roofing | Roofer in Leeds</title><meta name="description" content="Roofline Roofing is a family-run roofing contractor fixing roofs for homeowners across West Yorkshire since 1998."></head>
<body><a href="/services">Services</a><a href="/contact">Contact</a>
<p>We are a roofing contractor. Why do Leeds homeowners choose Roofline? Free roof surveys for homeowners and families.</p>
<p>Roofline is ISO 9001 certified for quality management.</p></body></html>`;
const SERVICES = `<html><body><h2>Flat roof repairs</h2><p>Flat roof repairs for homes.</p><h2>Chimney repairs</h2><p>Chimney repairs done safely.</p></body></html>`;
const CONTACT = `<html><body><address>12 Mill Lane, Leeds, LS1 4AB</address><p>Call 0113 496 0000</p></body></html>`;

let fetches = 0;
const site = (async (url: string | URL) => {
  fetches++;
  const u = String(url);
  const html = (b: string) => new Response(b, { headers: { "content-type": "text/html" } });
  if (u.endsWith("/robots.txt")) return new Response("", { status: 404 });
  if (u === "https://roofline.test/") return html(HOME);
  if (u === "https://roofline.test/services") return html(SERVICES);
  if (u === "https://roofline.test/contact") return html(CONTACT);
  return new Response("", { status: 404 });
}) as unknown as typeof fetch;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  wsB = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('bravo', 'bravo') as id")).rows[0]!.id);
  for (const [k, w] of [["a", ws], ["b", wsB]] as const) {
    ids[k] = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Roofline Roofing', 'https://roofline.test/', 'roofline.test') returning id", [w]))[0]!.id;
  }
  await svc("insert into public.lead_settings (workspace_id, target_categories) values ($1, array['contractors']) on conflict (workspace_id) do update set target_categories = excluded.target_categories", [ws]);
});

describe("the company_profile job kind", () => {
  it("is a kind editors can queue, the Mac's list knows it, and Cancel ends a queued run", async () => {
    expect(MIGRATION_JOB_KINDS).toContain("company_profile");
    const id = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'company_profile', $2::jsonb) id", [ws, JSON.stringify({ company_id: ids.a })])).rows[0]!.id);
    const r = await as(db, { userId: owner }, async (tx) => (await tx.query<{ s: string }>("select public.cancel_profile_request($1) s", [id])).rows[0]!.s);
    expect(r).toBe("done");
    const [row] = await svc<{ status: string; result: { cancelled: boolean } }>("select status, result from public.job_requests where id = $1", [id]);
    expect(row).toMatchObject({ status: "done", result: { cancelled: true } });
  });
});

describe("cancelling: one column, two functions", () => {
  it("the manual runs' cancel and the profile cancel share job_requests.cancel_requested_at, each for its own kinds", async () => {
    const cols = await svc<{ n: number }>("select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = 'job_requests' and column_name = 'cancel_requested_at'");
    expect(cols[0]!.n).toBe(1);
    const profileRun = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'company_profile', $2::jsonb) id", [ws, JSON.stringify({ company_id: ids.a })])).rows[0]!.id);
    await svc("update public.job_requests set status = 'running' where id = $1", [profileRun]);
    expect(await as(db, { userId: owner }, async (tx) => (await tx.query<{ s: string }>("select public.cancel_profile_request($1) s", [profileRun])).rows[0]!.s)).toBe("running");
    expect((await svc<{ c: string | null }>("select cancel_requested_at::text c from public.job_requests where id = $1", [profileRun]))[0]!.c).toBeTruthy();
    // Each function keeps to its own kinds.
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.cancel_job_request($1)", [profileRun]))).rejects.toThrow();
    const manual = (await svc<{ id: string }>("insert into public.job_requests (workspace_id, kind, payload, requested_by) values ($1, 'enrich_now', '{}'::jsonb, $2) returning id", [ws, owner]))[0]!.id;
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.cancel_profile_request($1)", [manual]))).rejects.toThrow(/Only profile runs/);
    expect(await as(db, { userId: owner }, async (tx) => (await tx.query<{ s: string }>("select public.cancel_job_request($1) s", [manual])).rows[0]!.s)).toBe("done");
    await svc("update public.job_requests set status = 'done' where id = $1", [profileRun]);
  });
});

describe("a profile", () => {
  it("is saved on the company and as the public fact, and the fit score reads its business model", async () => {
    fetches = 0;
    const r = await runCompanyProfile(workerDb(), ws, ids.a!, { fetch: site, now: () => new Date("2026-12-01T10:00:00Z") });
    expect(r.skipped).toBeUndefined();
    expect(r.pages).toBe(3);
    const [c] = await svc<{ profile: CompanyProfile; fit_score: number; score_reasons: { factor: string; text: string }[] }>("select profile, fit_score, score_reasons from public.companies where id = $1", [ids.a]);
    // The business model didn't pass the gate: read, held back, not used.
    expect(c!.profile.fields.business_model).toBeUndefined();
    expect(c!.profile.held).toContain("business_model");
    expect(c!.profile.fields.certifications?.items[0]).toMatchObject({ value: "ISO 9001", quote: "Roofline is ISO 9001 certified for quality management." });
    for (const f of Object.values(c!.profile.fields)) for (const i of f!.items) expect(i.url).toMatch(/^https:\/\/roofline\.test\//);
    expect(c!.score_reasons.find((x) => x.factor === "category")!.text).toBe("Category unknown.");
    // Once a business model is shown (a later gate), re-scoring reads it from the stored profile.
    const shown = { ...c!.profile, fields: { ...c!.profile.fields, business_model: { items: [{ value: "contractor_trades", url: "https://roofline.test/", quote: "We are a roofing contractor." }], confidence: 0.8, method: "rules", model: null, stated: true } } };
    await svc("update public.companies set profile = $2::jsonb where id = $1", [ids.a, JSON.stringify(shown)]);
    await as(db, { role: "service_role" }, (tx) => rescoreOne(tx as unknown as Queryable, ws, ids.a!));
    const [after] = await svc<{ score_reasons: { factor: string; text: string }[] }>("select score_reasons from public.companies where id = $1", [ids.a]);
    expect(after!.score_reasons.find((x) => x.factor === "category")!.text).toMatch(/type "contractor", matching "contractors" \(company profile\)/);
    const [fact] = await svc<{ subject: string; value: CompanyProfile }>("select subject, value from public.public_facts where kind = 'site_profile'");
    expect(fact!.subject).toBe("roofline.test");
    expect(fact!.value.version).toBe(c!.profile.version);
  });

  it("is skipped while fresh, and Refresh (force) reads the site again", async () => {
    fetches = 0;
    const r = await runCompanyProfile(workerDb(), ws, ids.a!, { fetch: site, now: () => new Date("2026-12-05T10:00:00Z") });
    expect(r.skipped).toBe("fresh");
    expect(fetches).toBe(0);
    expect(await svc("select 1 from public.job_requests where kind = 'company_profile' and payload ->> 'trigger' = 'enrich'")).toHaveLength(0);
    expect(await as(db, { role: "service_role" }, (tx) => queueProfile(tx as unknown as Queryable, ws, ids.a!, { now: new Date("2026-12-05T10:00:00Z") }))).toBeNull();
    const forced = await runCompanyProfile(workerDb(), ws, ids.a!, { fetch: site, force: true, now: () => new Date("2026-12-05T10:00:00Z") });
    expect(forced.skipped).toBeUndefined();
    expect(fetches).toBeGreaterThan(0);
  });

  it("another workspace reuses the fresh public fact without reading the site", async () => {
    fetches = 0;
    const r = await runCompanyProfile(workerDb(), wsB, ids.b!, { fetch: site, now: () => new Date("2026-12-06T10:00:00Z") });
    expect(r.skipped).toBe("shared");
    expect(fetches).toBe(0);
    expect((await svc<{ profile: CompanyProfile | null }>("select profile from public.companies where id = $1", [ids.b]))[0]!.profile?.fields.certifications).toBeTruthy();
  });

  it("enrichment queues a run when the profile is stale, once", async () => {
    await svc("update public.companies set profile = null where id = $1", [ids.b]);
    const q = (fn: (q: Queryable) => Promise<string | null>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
    const first = await q((x) => queueProfile(x, wsB, ids.b!));
    expect(first).toBeTruthy();
    expect(await q((x) => queueProfile(x, wsB, ids.b!))).toBeNull();
    // More stale companies join the same background run instead of making a request each (bulk enrichment of 500).
    const more = await svc<{ id: string }>("insert into public.companies (workspace_id, name, website) select $1, 'Co ' || g, 'https://co' || g || '.test/' from generate_series(1, 3) g returning id", [wsB]);
    for (const m of more) expect(await q((x) => queueProfile(x, wsB, m.id))).toBe(first);
    const [row] = await svc<{ payload: { company_ids: string[] } }>("select payload from public.job_requests where id = $1", [first]);
    expect(row!.payload.company_ids).toEqual([ids.b, ...more.map((m) => m.id)]);
  });

  it("stops when cancelled and writes nothing", async () => {
    await svc("update public.companies set profile = null, profile_at = null where id = $1", [ids.a]);
    const ac = new AbortController();
    ac.abort();
    await expect(runCompanyProfile(workerDb(), ws, ids.a!, { fetch: site, signal: ac.signal, force: true })).rejects.toBeInstanceOf(Cancelled);
    expect((await svc<{ profile: unknown }>("select profile from public.companies where id = $1", [ids.a]))[0]!.profile).toBeNull();
  });

  it("the job answers 'cancelled' when Cancel is pressed while it runs", async () => {
    const id = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'company_profile', $2::jsonb) id", [ws, JSON.stringify({ company_id: ids.a, force: true })])).rows[0]!.id);
    let calls = 0;
    // The first page read marks the run cancelled, as cancel_profile_request() does for a running job.
    const slow = (async (url: string | URL) => {
      if (++calls === 2) await svc("update public.job_requests set cancel_requested_at = now() where id = $1", [id]);
      await new Promise((r) => setTimeout(r, 2100));
      return site(url);
    }) as unknown as typeof fetch;
    await makeCompanyProfile({ db: workerDb(), fetch: slow })({ request_id: id, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 });
    const [row] = await svc<{ status: string; result: { cancelled?: boolean } }>("select status, result from public.job_requests where id = $1", [id]);
    expect(row).toMatchObject({ status: "done", result: { cancelled: true } });
    expect((await svc<{ profile: unknown }>("select profile from public.companies where id = $1", [ids.a]))[0]!.profile).toBeNull();
  }, 30_000);
});

describe("job-post needs", () => {
  const t = () => ({ workspace_id: ws, company_id: ids.a!, website: "https://roofline.test/", domain: "roofline.test", name: "Roofline Roofing" });
  const posts = ["Salesforce Developer", "CRM Administrator", "Sales Operations Analyst"].map((title, i) => ({
    title,
    location: "Leeds",
    url: `https://jobs.roofline.test/${i}`,
    source: "greenhouse",
    text: `${title}. You will work daily in Salesforce to keep our customer records clean as we grow across Yorkshire. ${"We value safety and care. ".repeat(4)}`,
  }));

  it("stores each post's needs once as facts and adds the aggregate signal once", async () => {
    const at = new Date("2026-12-01T10:00:00Z");
    const first = await prepareJobNeeds(workerDb(), t(), posts, { now: at });
    expect(first).toMatchObject({ reused: 0, read: 3 });
    const added = await as(db, { role: "service_role" }, (tx) => writeJobNeeds(tx as unknown as Queryable, t(), first.needs, { at: at.toISOString() }));
    expect(added.map((s) => s.title)).toEqual(["Hiring 3 roles mentioning Salesforce: CRM investment likely"]);
    expect(await svc("select 1 from public.public_facts where kind = 'job_needs' and subject = 'roofline.test'")).toHaveLength(3);
    const [sig] = await svc<{ verification: string; category: string; source_url: string }>("select verification, category, source_url from public.company_signals where source = 'job_needs'");
    expect(sig).toMatchObject({ verification: "inferred", category: "technology", source_url: "https://jobs.roofline.test/0" });

    // A week later: the same posts are reused from the facts, not read again; the signal isn't repeated.
    const again = await prepareJobNeeds(workerDb(), t(), posts, { now: new Date("2026-12-04T10:00:00Z") });
    expect(again).toMatchObject({ reused: 3, read: 0 });
    const twice = await as(db, { role: "service_role" }, (tx) => writeJobNeeds(tx as unknown as Queryable, t(), again.needs, { at: "2026-12-04T10:00:00Z" }));
    expect(twice).toEqual([]);
    expect(await svc("select 1 from public.company_signals where source = 'job_needs'")).toHaveLength(1);
  });
});
