// 1.1.02's new data sources on the worker, end to end on PGlite (migration
// 20261209100000_sources_1102.sql). Answers are the recordings in
// packages/leads/src/fixtures (no network); hand-written ones say so in their names.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { fixture } from "../packages/leads/src/test-helpers";
import { BRREG_API } from "../packages/leads/src/brreg";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { ALL_INTEL_ON, loadNationalRegisters } from "../apps/worker/src/intel-sources";
import { makeIntentWatch } from "../apps/worker/src/tasks/intent-watch";
import { makeNewsWatch } from "../apps/worker/src/tasks/news-watch";
import { makeJobBoardWatch } from "../apps/worker/src/tasks/job-board-watch";
import { cappedProvider, loadEmailProviders } from "../apps/worker/src/email-providers";
import { SourceError } from "../packages/leads/src/intel-sources";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asService = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const ctx = { log: createLog({ level: "error", write: () => {} }), attempts: 1, maxAttempts: 1 };
const res = (body: string, status = 200, type = "application/json") => new Response(body, { status, headers: { "content-type": type } });
const urlOf = (input: string | URL | Request) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const addCompany = async (name: string, extra: Record<string, unknown> = {}) => {
  const cols = ["workspace_id", "name", ...Object.keys(extra)];
  const vals = [ws, name, ...Object.values(extra).map((v) => (typeof v === "object" && v !== null ? JSON.stringify(v) : v))];
  const id = (await svc<{ id: string }>(`insert into public.companies (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, vals))[0]!.id;
  await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, `${name} deal`, id]);
  return id;
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
}, 120_000);

describe("national registers", () => {
  it("are switched on by default, Australia only with its GUID", async () => {
    expect(await asService((q) => loadNationalRegisters(q, {}))).toEqual({ off: {}, abrGuid: null });
    await svc("update public.platform_settings set value = 'false' where key = 'source_registry_fr'");
    expect((await asService((q) => loadNationalRegisters(q, { ABR_GUID: "guid-fixture" }))).off).toEqual({ recherche_entreprises: true });
    expect((await asService((q) => loadNationalRegisters(q, { ABR_GUID: "guid-fixture" }))).abrGuid).toBe("guid-fixture");
    await svc("update public.platform_settings set value = 'true' where key = 'source_registry_fr'");
  });

  it("the weekly register check signals a status change (verified), roles without names, and nothing on the first reading", async () => {
    const company = await addCompany("Equinor", { domain: "equinor.com", facts: { registry_ids: { value: { brreg: "923609016" }, at: "2026-11-01" } } });
    let unit = JSON.parse(fixture("registries/brreg-enhet-923609016.json")) as Record<string, unknown>;
    const fetch = (async (input: string | URL | Request) => {
      const url = urlOf(input);
      if (url === `${BRREG_API}/enheter/923609016`) return res(JSON.stringify(unit));
      if (url === `${BRREG_API}/enheter/923609016/roller`) return res(fixture("registries/brreg-roller-923609016.redacted.json"));
      return res("not found", 404, "text/plain");
    }) as typeof globalThis.fetch;
    const run = () =>
      makeIntentWatch({ db: workerDb(), companiesHouseKey: async () => null, intel: { fetch, flags: async () => ALL_INTEL_ON }, sleep: async () => {}, now: () => Date.parse("2026-12-01T00:00:00Z") })({ only: ["registers"] }, ctx);
    await run();
    expect(await svc("select 1 from public.company_signals where company_id = $1", [company])).toEqual([]);
    const state = (await svc<{ state: { register: string; reading: { status: string; officers: string[] } } }>("select state from public.company_intent_checks where company_id = $1 and detector = 'registers'", [company]))[0]!.state;
    expect(state).toMatchObject({ register: "brreg", reading: { status: "Active" } });
    expect(JSON.stringify(state)).not.toMatch(/Person/);

    // A week later the register says bankrupt.
    unit = { ...unit, konkurs: true };
    await svc("update public.company_intent_checks set checked_at = now() - interval '8 days' where company_id = $1", [company]);
    await run();
    const signals = await svc<{ kind: string; title: string; source: string; verification: string; category: string }>(
      "select kind, title, source, verification, category from public.company_signals where company_id = $1",
      [company],
    );
    expect(signals).toEqual([{ kind: "registry", title: "Brønnøysund: status changed from Active to Bankrupt", source: "brreg", verification: "verified", category: "registry" }]);
  });

  it("keeps the verified source list, kinds and key slots extended, not replaced", async () => {
    const v = await svc<{ v: string }>("select public.signal_verification(s, 'registry', '{}', null) as v from unnest(array['brreg', 'recherche_entreprises', 'prh', 'abr', 'usajobs', 'companies_house', 'gdelt']) s");
    expect(v.map((x) => x.v)).toEqual(["verified", "verified", "verified", "verified", "verified", "verified", "reported"]);
    expect((await svc<{ k: string[] }>("select public.intent_detector_kinds('registers') as k"))[0]!.k).toEqual(["registry", "leadership"]);
    expect((await svc<{ k: string[] }>("select public.intent_detector_kinds('compliance') as k"))[0]!.k).toEqual(["compliance", "competitor"]);
    for (const p of ["abr_guid", "tomba", "snov", "pdl", "usajobs", "hunter", "serper"]) {
      await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ($1, 'Fixture', 'sealed-fixture', 'ture')", [p]);
    }
    for (const p of ["tomba", "snov", "pdl", "hunter", "dataforseo"]) {
      await svc("insert into public.intel_provider_spend (provider, month, requests) values ($1, date_trunc('month', now())::date, 1) on conflict do nothing", [p]);
    }
  });
});

describe("Tomba, Snov.io and People Data Labs on the worker", () => {
  it("each stays off without its key or with its switch off, and keeps to its monthly cap", async () => {
    const none = await asService((q) => loadEmailProviders(q, {}));
    expect([none.tomba, none.snov, none.pdl]).toEqual([null, null, null]);
    expect(none.caps).toEqual({ tomba: 25, snov: 50, pdl: 100 });
    const env = { TOMBA_KEY: "ta_fixture", TOMBA_SECRET: "ts_fixture", PDL_API_KEY: "pdl_fixture" };
    expect((await asService((q) => loadEmailProviders(q, env))).tomba).toEqual({ key: "ta_fixture", secret: "ts_fixture" });
    await svc("update public.platform_settings set value = 'false' where key = 'source_tomba'");
    expect((await asService((q) => loadEmailProviders(q, env))).tomba).toBeNull();
    await svc("update public.platform_settings set value = 'true' where key = 'source_tomba'");

    await svc("delete from public.intel_provider_spend where provider = 'pdl'");
    const call = cappedProvider(workerDb(), "pdl", 2);
    let ran = 0;
    const one = () => call(1, async () => (ran++, { credits: 1 }));
    expect(await one()).toEqual({ credits: 1 });
    expect(await one()).toEqual({ credits: 1 });
    expect(await one()).toBeNull();
    expect(ran).toBe(2);
    expect((await svc<{ credits: string }>("select credits::text from public.intel_provider_spend where provider = 'pdl'"))[0]!.credits).toBe("2.00");
    // A refusal stops the provider for the run.
    const refusing = cappedProvider(workerDb(), "tomba", 100);
    expect(await refusing(1, async () => { throw new SourceError("refused", 401, true); })).toBeNull();
    expect(await refusing(1, async () => (ran++, { credits: 1 }))).toBeNull();
    expect(ran).toBe(2);
  });
});

describe("the daily news watch", () => {
  const FEED = "https://www.google.com/alerts/feeds/00000000000000000000/1111111111111111111";

  it("only the Owner and Admins save Google Alerts feeds, and only feed links", async () => {
    const member = await createUser(db, "m@example.com");
    await joinTeam(db, member, "member");
    await expect(as(db, { userId: member }, (tx) => tx.query("select public.save_alert_feeds($1, $2)", [ws, [FEED]]))).rejects.toThrow(/Owner and Admins/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.save_alert_feeds($1, $2)", [ws, ["https://example.com/feed"]]))).rejects.toThrow(/Google Alerts RSS feed links only/);
    await as(db, { userId: owner }, (tx) => tx.query("select public.save_alert_feeds($1, $2)", [ws, [FEED]]));
    await expect(as(db, { userId: member }, (tx) => tx.query("update public.intent_settings set alert_feeds = '{}' where workspace_id = $1", [ws]))).rejects.toThrow();
    expect((await svc<{ f: string[] }>("select alert_feeds f from public.intent_settings where workspace_id = $1", [ws]))[0]!.f).toEqual([FEED]);
  });

  it("turns alert entries into news for the company they name, once, and records the run", async () => {
    const company = await addCompany("Equinor Energy", { domain: "equinorenergy.com" });
    // The feed (hand-written) names "Equinor": point it at this company's name.
    const xml = fixture("news/google-alerts-equinor.handwritten.xml").replace(/Equinor(?!&)/g, "Equinor Energy").replace(/&lt;b&gt;Equinor&lt;\/b&gt;/g, "&lt;b&gt;Equinor Energy&lt;/b&gt;");
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      calls.push(urlOf(input));
      return urlOf(input) === FEED ? res(xml, 200, "application/atom+xml") : res("not found", 404, "text/plain");
    }) as typeof globalThis.fetch;
    const run = () => makeNewsWatch({ db: workerDb(), fetch, searchKeys: async () => ({ serper: null, brave: null, dataforseo: null }), sleep: async () => {}, now: () => Date.parse("2026-12-01T10:00:00Z") })({ only: ["google_alerts"] }, ctx);
    await run();
    const signals = await svc<{ source: string; verification: string; source_url: string }>("select source, verification, source_url from public.company_signals where company_id = $1", [company]);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.source === "google_alerts" && s.verification === "reported" && !s.source_url.includes("google.com"))).toBe(true);
    await svc("delete from public.worker_cache");
    await run();
    expect((await svc("select 1 from public.company_signals where company_id = $1", [company])).length).toBe(signals.length);
    expect((await svc<{ last_error: string | null }>("select last_error from public.intel_source_status where source = 'google_alerts'"))[0]).toEqual({ last_error: null });
  });

  it("asks GDELT about watched companies only when news otherwise goes through a paid search", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => (calls.push(urlOf(input)), res('{"articles":[]}'))) as typeof globalThis.fetch;
    const deps = { db: workerDb(), fetch, sleep: async () => {}, gapMs: 0, now: () => Date.parse("2026-12-01T10:00:00Z") };
    await makeNewsWatch({ ...deps, searchKeys: async () => ({ serper: null, brave: null, dataforseo: null }) })({ only: ["gdelt"] }, ctx);
    expect(calls).toEqual([]);
    await makeNewsWatch({ ...deps, searchKeys: async () => ({ serper: "fixture", brave: null, dataforseo: null }) })({ only: ["gdelt"] }, ctx);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((u) => u.startsWith("https://api.gdeltproject.org/api/v2/doc/doc?"))).toBe(true);
    const checked = await svc<{ n: number }>("select count(*)::int n from public.company_intent_checks where detector = 'gdelt'");
    expect(checked[0]!.n).toBe(calls.length);
  });
});

describe("the daily job board watch", () => {
  it("records Remote OK posts once for the company named exactly (unverified), and USAJOBS posts for .gov agencies (verified)", async () => {
    const vonage = await addCompany("Vonage Inc", { domain: "vonage.com" });
    const va = await addCompany("Department of Veterans Affairs", { domain: "va.gov" });
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = urlOf(input);
      calls.push(url);
      if (url === "https://remoteok.com/api") return res(fixture("jobs/remoteok-api-2026-12-01.trimmed.json"));
      if (url.startsWith("https://data.usajobs.gov/api/Search?")) return res(fixture("jobs/usajobs-search.handwritten.json"));
      return res("not found", 404, "text/plain");
    }) as typeof globalThis.fetch;
    const run = () => makeJobBoardWatch({ db: workerDb(), fetch, sleep: async () => {}, usajobsKey: async () => "ops@example.test:fixture-key-123", now: () => Date.parse("2026-12-01T10:00:00Z") })({}, ctx);
    await run();
    await run();
    const rows = await svc<{ company_id: string; source: string; verification: string; source_url: string }>(
      "select company_id, source, verification, source_url from public.company_signals where source in ('remoteok', 'usajobs') order by source",
    );
    expect(rows).toEqual([
      { company_id: vonage, source: "remoteok", verification: "unverified", source_url: expect.stringMatching(/^https:\/\/remoteok\.com\//) },
      { company_id: va, source: "usajobs", verification: "verified", source_url: "https://www.usajobs.gov/job/800000001" },
    ]);
    // Remote OK's feed is read once (cached), USAJOBS once per agency per week.
    expect(calls.filter((u) => u === "https://remoteok.com/api")).toHaveLength(1);
    expect(calls.filter((u) => u.startsWith("https://data.usajobs.gov/"))).toHaveLength(1);
    expect((await svc<{ source: string; last_error: string | null }>("select source, last_error from public.intel_source_status where source in ('remoteok', 'usajobs') order by source"))).toEqual([
      { source: "remoteok", last_error: null },
      { source: "usajobs", last_error: null },
    ]);
  });
});
