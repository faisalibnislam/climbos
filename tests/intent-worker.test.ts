// Buying intent on the worker, end to end on PGlite: the weekly site watch
// (tools and ad tags over time, roles matching the workspace's offer, new
// cities), the weekly register and news watch (resumable checks, watched
// kinds, no duplicates), and the scores that follow.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import type { HiringSummary, SignalDraft, SiteSnapshot } from "../packages/leads/src";
import type { DetectedTool } from "../packages/leads/src/tools";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeWatchSignals } from "../apps/worker/src/tasks/watch-signals";
import { makeIntentWatch, type IntentTarget } from "../apps/worker/src/tasks/intent-watch";
import { playbookServices } from "../apps/worker/src/playbook-services";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const addCompany = async (name: string, website: string | null, extra: Record<string, unknown> = {}) => {
  const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain, city, address, country, category, facts) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) returning id", [
    ws,
    name,
    website,
    extra.domain ?? null,
    extra.city ?? null,
    extra.address ?? null,
    extra.country ?? null,
    extra.category ?? null,
    JSON.stringify(extra.facts ?? {}),
  ]))[0]!.id;
  await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, `${name} deal`, id]);
  return id;
};
const signalsOf = (company: string) =>
  svc<{ kind: string; reason: string; strength: number; source: string; dedupe_key: string }>("select kind, reason, strength, source, dedupe_key from public.company_signals where company_id = $1 order by kind, reason", [company]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await svc("insert into public.business_profiles (workspace_id, offerings) values ($1, 'Payroll software, bookkeeping') on conflict (workspace_id) do update set offerings = excluded.offerings", [ws]);
});

describe("weekly site watch", () => {
  const board = (n: number, cities: string[]): { summary: HiringSummary; jobs: { title: string; department: string | null; location: string | null }[] } => {
    const jobs = Array.from({ length: n }, (_, i) => ({ title: i === 0 ? "Payroll Specialist" : `Engineer ${i}`, department: "Ops", location: cities[i % cities.length]! }));
    return {
      summary: { provider: "greenhouse", board_url: "https://job-boards.greenhouse.io/acme", open_roles: n, more: false, departments: [{ name: "Ops", count: n }], titles: jobs.map((j) => j.title).slice(0, 6), locations: [], cities, checked_at: new Date().toISOString() },
      jobs,
    };
  };

  it("tracks tools, ad tags, roles that mention the offer and new cities", async () => {
    const c = await addCompany("Toolco", "https://toolco.test");
    let tools: DetectedTool[] = [{ name: "HubSpot", group: "crm", source: "climbos" }];
    let read = board(2, ["Austin"]);
    const snap: SiteSnapshot = { url: "https://toolco.test/", pages: [{ kind: "home", url: "https://toolco.test/", hash: "a".repeat(64), content: "Home" }], boards: [{ provider: "greenhouse", token: "acme", url: "https://job-boards.greenhouse.io/acme" }] };
    const task = makeWatchSignals({ db: workerDb(), snapshot: async (_w, o) => (o.onHome("<html></html>", {}), snap), hiring: async () => read, tools: () => tools });

    await task({}, ctx);
    // First week: a baseline for tools (no tool signals), hiring started, and a role for "Payroll".
    expect((await signalsOf(c)).map((s) => [s.kind, s.reason])).toEqual([
      ["hiring", "Hiring 2 ops roles"],
      ["hiring", "Hiring for Payroll software: 1 role"],
    ]);
    expect(await svc("select name, grp, missing from public.company_tools where company_id = $1", [c])).toEqual([{ name: "HubSpot", grp: "crm", missing: 0 }]);

    // A week later: Meta Pixel appears, HubSpot is missing (once), and roles in a new city.
    await svc("update public.companies set signals_checked_at = now() - interval '7 days' where id = $1", [c]);
    tools = [{ name: "Meta Pixel", group: "ads", source: "webappanalyzer" }];
    read = board(9, ["Austin", "Denver"]);
    await task({}, ctx);
    const after = (await signalsOf(c)).map((s) => [s.kind, s.reason]);
    expect(after).toEqual(
      expect.arrayContaining([
        ["advertising", "Started advertising (Meta Pixel)"],
        ["expansion", "Hiring in a new city: Denver"],
        ["hiring", "Hiring surge: 9 open roles, up from 2"],
      ]),
    );
    // The same Payroll role isn't recorded again.
    expect(after.filter(([, r]) => r!.startsWith("Hiring for Payroll"))).toHaveLength(1);
    expect(await svc("select name, missing, removed_at is null as kept from public.company_tools where company_id = $1 order by name", [c])).toEqual([
      { name: "HubSpot", missing: 1, kept: true },
      { name: "Meta Pixel", missing: 0, kept: true },
    ]);
    // The score followed: the company is warm or hot now.
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBeGreaterThanOrEqual(60);
  });

  it("doesn't write kinds a workspace turned off", async () => {
    await svc("insert into public.intent_settings (workspace_id, watch) values ($1, '{\"hiring\": false}')", [ws]);
    const c = await addCompany("Quietco", "https://quietco.test");
    const snap: SiteSnapshot = { url: "https://quietco.test/", pages: [{ kind: "home", url: "https://quietco.test/", hash: "b".repeat(64), content: "Home" }], boards: [{ provider: "greenhouse", token: "q", url: "https://job-boards.greenhouse.io/q" }] };
    await makeWatchSignals({ db: workerDb(), snapshot: async () => snap, hiring: async () => board(3, ["Austin"]) })({}, ctx);
    expect(await signalsOf(c)).toEqual([]);
    await svc("delete from public.intent_settings where workspace_id = $1", [ws]);
  });
});

describe("weekly register and news watch", () => {
  it("runs each detector once a week per company, records each event once, and keeps what it learned", async () => {
    const us = await addCompany("Funded Robotics", null, { domain: "fundedrobotics.test", city: "Austin", address: "Austin, TX 78701", country: "US", category: "Dentist" });
    const uk = await addCompany("British Widgets", null, { country: "United Kingdom", facts: { registry_ids: { value: { companies_house: "01234567" }, at: "2026-01-01" } } });
    const seen: Record<string, string[]> = { sec: [], companies_house: [], npi: [], news: [] };
    const funding: SignalDraft = { kind: "funding", title: "Raised $5M (SEC Form D)", reason: "Raised $5M", detail: {}, strength: 0.95, eventAt: new Date().toISOString(), source: "sec_form_d", sourceUrl: "https://www.sec.gov/x", dedupeKey: "form_d:1" };
    const director: SignalDraft = { kind: "leadership", title: "New director appointed", reason: "New director appointed", detail: { count: 1 }, eventAt: new Date().toISOString(), source: "companies_house", dedupeKey: "ch_director:2026-11-02" };
    const detect = {
      sec: async (t: IntentTarget) => (seen.sec.push(t.name), { signals: t.name === "Funded Robotics" ? [funding] : [], state: t.name === "Funded Robotics" ? { cik: "0000000001" } : {} }),
      companies_house: async (t: IntentTarget) => (seen.companies_house.push(t.name), { signals: [director] }),
      npi: async (t: IntentTarget) => (seen.npi.push(t.name), { signals: [] }),
      news: async (t: IntentTarget) => (seen.news.push(t.name), { signals: [] }),
    };
    const task = makeIntentWatch({ db: workerDb(), detect, gaps: { sec: 0, companies_house: 0, npi: 0, news: 0 }, companiesHouseKey: async () => "k" });
    await task({}, ctx);
    // The SEC and NPI aren't asked about a UK company; Companies House only about the one with a number.
    expect(seen.sec).toContain("Funded Robotics");
    expect(seen.sec).not.toContain("British Widgets");
    expect(seen.companies_house).toEqual(["British Widgets"]);
    expect(seen.npi).toContain("Funded Robotics");
    expect(seen.news).toEqual(expect.arrayContaining(["Funded Robotics", "British Widgets"]));
    expect((await signalsOf(us)).map((s) => s.reason)).toEqual(["Raised $5M"]);
    expect((await signalsOf(uk)).map((s) => s.reason)).toEqual(["New director appointed"]);
    expect((await svc<{ state: unknown }>("select state from public.company_intent_checks where company_id = $1 and detector = 'sec'", [us]))[0]!.state).toEqual({ cik: "0000000001" });

    // Run again at once: nothing is due, nothing is asked.
    for (const k of Object.keys(seen)) seen[k] = [];
    await task({}, ctx);
    expect(Object.values(seen).flat()).toEqual([]);

    // A week later: asked again, the same event isn't recorded twice.
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days'");
    await task({}, ctx);
    expect(seen.sec).toContain("Funded Robotics");
    expect((await signalsOf(us)).map((s) => s.reason)).toEqual(["Raised $5M"]);
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [us]))[0]!.intent_score).toBe(95);
  });

  it("a source that refuses us stops that detector for the run, and failures are recorded", async () => {
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days'");
    const asked: string[] = [];
    const task = makeIntentWatch({
      db: workerDb(),
      detect: {
        sec: async (t) => {
          asked.push(t.name);
          throw new Error("SEC refused the request (check SEC_USER_AGENT).");
        },
        companies_house: async () => ({ signals: [] }),
        npi: async () => ({ signals: [] }),
        news: async () => ({ signals: [] }),
      },
      gaps: { sec: 0, companies_house: 0, npi: 0, news: 0 },
      companiesHouseKey: async () => null,
    });
    await task({}, ctx);
    expect(asked).toHaveLength(1);
    expect((await svc<{ error: string }>("select error from public.company_intent_checks where detector = 'sec' and error is not null"))[0]!.error).toMatch(/refused/);
  });
});

describe("Make it happen sees intent", () => {
  it("draft facts carry the real triggers (never our own engagement), and companies carry their intent", async () => {
    const c = await addCompany("Trigger Co", null, { city: "Austin" });
    await svc("insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key, source) values ($1, $2, 'expansion', 'New location registered in Round Rock, TX (NPI registry)', 'New location in Round Rock', 0.8, now(), 'x1', 'npi')", [ws, c]);
    await svc("insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key, source) values ($1, $2, 'engagement', 'Opened your pricing page', 'Opened your pricing page', 0.7, now(), 'x2', 'outreach')", [ws, c]);
    const services = playbookServices(
      { db: workerDb(), leads: {} as never, enrich: {} as never, drafts: {} as never, appUrl: "https://climbos.app" },
      { workspaceId: ws, userId: owner, runId: "00000000-0000-0000-0000-000000000000", requestId: null },
    );
    const [facts] = await services.outreach.companyFacts([c]);
    expect(facts!.facts).toContain("Recent: New location in Round Rock (today): New location registered in Round Rock, TX (NPI registry)");
    expect(facts!.facts.join(" ")).not.toMatch(/pricing page/);
    const [row] = await services.leads.companies([c]);
    expect(row!.intentScore).toBe(100); // 0.8 + 0.35 x 0.7, clamped
  });
});
