// The free public sources on the worker, end to end on PGlite
// (supabase/migrations/20261201100000_free_sources.sql): enrichment saves the
// sources' signals once each with their state, the weekly intent watch runs
// dns, feeds, wayback and crtsh as detectors against the same state, keeps the
// DNS tools on companies.tech, and the platform switches turn sources off.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import type { CompanyEnrichment, DnsResolver, SourceFlags } from "../packages/leads/src";
import { fakeFetch, fixture } from "../packages/leads/src/test-helpers";
import { cdxUrl } from "../packages/leads/src/wayback";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { loadSourceFlags, loadSourceStates, workerSourceCache } from "../apps/worker/src/sources";
import { makeEnrichCompany, type EnrichOptions } from "../apps/worker/src/tasks/enrich-company";
import { makeIntentWatch } from "../apps/worker/src/tasks/intent-watch";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asService = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const noop = async () => ({ signals: [] });
const others = { sec: noop, companies_house: noop, npi: noop, news: noop };
const gaps = { sec: 0, companies_house: 0, npi: 0, news: 0, dns: 0, feeds: 0, wayback: 0, crtsh: 0 };
const signalsOf = (company: string) => svc<{ kind: string; reason: string; source: string; dedupe_key: string }>("select kind, reason, source, dedupe_key from public.company_signals where company_id = $1 order by source, reason", [company]);

const records = (spf: string): DnsResolver => ({
  resolveTxt: async () => [[spf], ["google-site-verification=abc"]],
  resolveMx: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }],
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
});

describe("switches and cache", () => {
  it("every source is on by default; a false platform setting turns one off", async () => {
    expect(await asService(loadSourceFlags)).toEqual({ dns: true, phones: true, feeds: true, wayback: true, crtsh: true });
    await svc("update public.platform_settings set value = 'false' where key = 'source_wayback_machine'");
    expect((await asService(loadSourceFlags)).wayback).toBe(false);
    await svc("update public.platform_settings set value = 'true' where key = 'source_wayback_machine'");
  });

  it("keeps answers in worker_cache", async () => {
    const cache = workerSourceCache(workerDb());
    await cache.set("dns:v1:x.test", { txt: ["a"], mx: [] }, 60_000);
    expect(await cache.get("dns:v1:x.test")).toEqual({ txt: ["a"], mx: [] });
  });
});

describe("enrichment", () => {
  it("passes the switches and last state, saves each source's signals once and its state for the weekly watch", async () => {
    const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Dns Co', 'https://dns.test', 'dns.test') returning id", [ws]))[0]!.id;
    const seen: EnrichOptions[] = [];
    const outcome = (): CompanyEnrichment => ({
      facts: { url: "https://dns.test/", title: null, description: null, emails: [], phones: [], socials: [], people: [], tech: [{ name: "HubSpot", category: "CRM", source: "dns" }], contactPage: null, address: null },
      pattern: null,
      companyEmail: null,
      people: [],
      // enrichCompanyPeople puts the sources' log after its own steps.
      log: [{ source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 1 }, { source: "dns", ok: true, fields: ["tech"], confidence: null, costCredits: 0, ms: 2, note: "Their DNS records show HubSpot." }],
      costCredits: 0,
      sources: {
        log: [{ source: "dns", ok: true, fields: ["tech"], confidence: null, costCredits: 0, ms: 2, note: "Their DNS records show HubSpot." }],
        signals: [{ kind: "tool_change", title: "Started using HubSpot (found in their DNS records)", reason: "Started using HubSpot (CRM)", detail: {}, source: "dns", dedupeKey: "dns:start:hubspot:2026-12-01" }],
        states: { dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } },
        dnsTools: [{ name: "HubSpot", category: "CRM", group: "crm", evidence: "SPF include:x.hubspotemail.net" }],
      },
    });
    const task = makeEnrichCompany({ db: workerDb(), paidCostCredits: 0, enrich: async (_c, o) => (seen.push(o), outcome()) });
    const enqueue = async () => (await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'enrich_company', $2::jsonb) as id", [ws, JSON.stringify({ company_id: company })])).rows[0]!.id));
    await task({ request_id: await enqueue(), workspace_id: ws }, ctx);
    expect(seen[0]!.sources).toMatchObject({ enabled: { dns: true, phones: true, feeds: true, wayback: true, crtsh: true }, prev: {} });
    expect(await signalsOf(company)).toEqual([{ kind: "tool_change", reason: "Started using HubSpot (CRM)", source: "dns", dedupe_key: "dns:start:hubspot:2026-12-01" }]);
    expect(await asService((q) => loadSourceStates(q, ws, company))).toEqual({ dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } });
    expect((await svc<{ tech: unknown }>("select tech from public.companies where id = $1", [company]))[0]!.tech).toEqual([{ name: "HubSpot", category: "CRM", source: "dns" }]);
    const log = await svc<{ source: string; note: string }>("select source, note from public.enrichment_log where company_id = $1 order by id", [company]);
    expect(log.map((l) => l.source)).toEqual(["website", "dns"]);
    // Enriched again: the same event isn't saved twice, and the last state is handed in.
    await task({ request_id: await enqueue(), workspace_id: ws }, ctx);
    expect(await signalsOf(company)).toHaveLength(1);
    expect(seen[1]!.sources!.prev).toEqual({ dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } });
  });
});

describe("weekly intent watch", () => {
  it("runs the four sources as detectors, keeps DNS tools on companies.tech, and signals what changed", async () => {
    const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Watch Co', 'https://watch.test', 'watch.test') returning id", [ws]))[0]!.id;
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Watch deal', $2)", [ws, company]);
    const now = Date.now();
    const crt = "https://crt.sh/?q=%25.watch.test&output=json&exclude=expired&deduplicate=Y";
    const recent = new Date(now - 5 * 86_400_000).toISOString().slice(0, 19);
    // The company enriched above is watched too (its signal made it warm): crt.sh knows nothing about it.
    const empty = { body: "[]", headers: { "content-type": "application/json" } };
    const { fetch, calls } = fakeFetch({
      "https://crt.sh/?q=%25.dns.test&output=json&exclude=expired&deduplicate=Y": empty,
      [crt]: { body: JSON.stringify([{ common_name: "app.watch.test", name_value: "app.watch.test\nwww.watch.test", not_before: "2025-01-01T00:00:00" }]), headers: { "content-type": "application/json" } },
      "https://watch.test/blog/feed/": { body: fixture("sources/feed-rss.xml"), headers: { "content-type": "application/rss+xml" } },
      [cdxUrl("https://watch.test/pricing", now)]: () => ({ body: '[["timestamp","digest","statuscode"]]', headers: { "content-type": "application/json" } }),
    });
    let spf = "v=spf1 include:servers.mcsv.net ~all";
    const flags = async (): Promise<SourceFlags> => ({ dns: true, phones: true, feeds: true, wayback: true, crtsh: true });
    const task = () =>
      makeIntentWatch({
        db: workerDb(),
        detect: others,
        gaps,
        companiesHouseKey: async () => null,
        sources: {
          fetch,
          resolver: { resolveTxt: (d) => records(spf).resolveTxt(d), resolveMx: (d) => records(spf).resolveMx(d) },
          flags,
          site: async () => ({ domain: "watch.test", homeUrl: "https://watch.test/", feeds: ["https://watch.test/blog/feed/"], pages: { pricing: "https://watch.test/pricing" }, teamPeopleNow: null }),
          crtshRetries: 0,
        },
      })({}, ctx);
    await task();
    const checks = await svc<{ detector: string; error: string | null }>("select detector, error from public.company_intent_checks where company_id = $1 order by detector", [company]);
    expect(checks.map((c) => [c.detector, c.error])).toEqual(expect.arrayContaining([["crtsh", null], ["dns", null], ["feeds", null], ["wayback", null]]));
    // DNS: a baseline (no signal), and its tools listed on the company.
    const tech = (await svc<{ tech: { name: string; source?: string }[] }>("select tech from public.companies where id = $1", [company]))[0]!.tech;
    expect(tech.filter((t) => t.source === "dns").map((t) => t.name)).toEqual(["Google Search Console", "Google Workspace", "Mailchimp"]);
    expect((await signalsOf(company)).filter((s) => s.source === "dns")).toEqual([]);
    // crt.sh's first look: app. was first certified long ago, so it's known, not new.
    expect((await signalsOf(company)).filter((s) => s.source === "crtsh")).toEqual([]);
    expect(calls.filter((c) => c.url === crt)).toHaveLength(1);

    // A week later: Salesforce in the SPF, Mailchimp gone, a new shop subdomain.
    spf = "v=spf1 include:_spf.salesforce.com ~all";
    await svc("delete from public.worker_cache");
    const crtRoute = { body: JSON.stringify([{ common_name: "app.watch.test", name_value: "app.watch.test", not_before: "2025-01-01T00:00:00" }, { common_name: "shop.watch.test", name_value: "shop.watch.test", not_before: recent }]), headers: { "content-type": "application/json" } };
    const again = fakeFetch({ [crt]: crtRoute, "https://crt.sh/?q=%25.dns.test&output=json&exclude=expired&deduplicate=Y": empty });
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days' where company_id = $1", [company]);
    await makeIntentWatch({
      db: workerDb(),
      detect: others,
      gaps,
      companiesHouseKey: async () => null,
      sources: { fetch: again.fetch, resolver: { resolveTxt: (d) => records(spf).resolveTxt(d), resolveMx: (d) => records(spf).resolveMx(d) }, flags: async () => ({ dns: true, phones: true, feeds: false, wayback: false, crtsh: true }), crtshRetries: 0 },
    })({}, ctx);
    const after = await signalsOf(company);
    expect(after.filter((s) => s.source !== "rss").map((s) => [s.source, s.reason])).toEqual([
      ["crtsh", "New subdomain: shop.watch.test"],
      ["dns", "Started using Salesforce (CRM)"],
      ["dns", "Stopped using Mailchimp"],
    ]);
    const tech2 = (await svc<{ tech: { name: string; source?: string }[] }>("select tech from public.companies where id = $1", [company]))[0]!.tech;
    expect(tech2.filter((t) => t.source === "dns").map((t) => t.name)).toEqual(["Google Search Console", "Google Workspace", "Salesforce"]);
  });

  it("without the sources set up (tests, older callers) the four detectors don't run", async () => {
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days'");
    const before = await svc<{ n: number }>("select count(*)::int as n from public.company_intent_checks where detector = 'dns' and checked_at > now() - interval '1 day'");
    await makeIntentWatch({ db: workerDb(), detect: others, gaps, companiesHouseKey: async () => null })({}, ctx);
    const after = await svc<{ n: number }>("select count(*)::int as n from public.company_intent_checks where detector = 'dns' and checked_at > now() - interval '1 day'");
    expect(after[0]!.n).toBe(before[0]!.n);
  });
});
