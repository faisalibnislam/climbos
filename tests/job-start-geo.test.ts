// Job start date and geo location in the database (migration 20261221100000_job_start_geo.sql):
// Leads › People's Time in role and distance filters with their counts, the
// "New in role" signal, and its place in the scores and "why suggested".

import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { DEFAULT_STRENGTH, KIND_LABEL } from "../packages/leads/src/intent";
import { categoryOf, DEFAULT_SETTINGS, scoreCompany, signalFreshness, profileFor, type Evidence } from "../packages/leads/src/intel";
import { signalRelevance, type ProfileTargets } from "../packages/leads/src/business-profile";

let db: PGlite;
let owner: string;
let ws: string;
let co: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const q = async <T>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = <T>(sql: string, params: unknown[] = []) => q<T>({ role: "service_role" }, sql, params);
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const month = (n: number) => day(n).slice(0, 7);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = (await q<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  co = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain) values ($1, 'Northwind', 'northwind.test') returning id", [ws]))[0]!.id;
  const people: [string, string, string | null, number | null, number | null][] = [
    ["Ada New", "CTO", day(20), 30.27, -97.74],
    ["Ben Half", "VP Sales", month(150), 30.5, -97.9],
    ["Cat Year", "Engineer", day(500), 41.88, -87.63],
    ["Dan Old", "Director", "2015", null, null],
    ["Eve None", "Analyst", null, 30.27, -97.74],
  ];
  for (const [name, role, start, lat, lng] of people)
    await svc("insert into public.contacts (workspace_id, company_id, full_name, role, job_start_date, geo_lat, geo_lng) values ($1, $2, $3, $4, $5, $6, $7)", [ws, co, name, role, start, lat, lng]);
});

const names = async (f: unknown) =>
  (await q<{ full_name: string }>({ userId: owner }, "select full_name from public.contact_search($1, null, 'new', null, 100, $2::jsonb) order by full_name", [ws, JSON.stringify(f)])).map((r) => r.full_name);

describe("People: Time in role and distance", () => {
  it("filters by preset and range, a year as 1 January", async () => {
    expect(await names({ time_in_role: { preset: "3m" } })).toEqual(["Ada New"]);
    expect(await names({ time_in_role: { preset: "6m" } })).toEqual(["Ada New", "Ben Half"]);
    expect(await names({ time_in_role: { preset: "1-3y" } })).toEqual(["Cat Year"]);
    expect(await names({ time_in_role: { preset: "3y+" } })).toEqual(["Dan Old"]);
    expect(await names({ time_in_role: { from: "2015-01-01", to: "2015-01-01" } })).toEqual(["Dan Old"]);
    expect(await names({ time_in_role: { preset: "nonsense" } })).toEqual([]);
    expect(await names({})).toHaveLength(5);
  });
  it("filters by distance, with the box and the exact distance", async () => {
    expect(await names({ near: { lat: 30.27, lng: -97.74, km: 20 } })).toEqual(["Ada New", "Eve None"]);
    expect(await names({ near: { lat: 30.27, lng: -97.74, km: 40 } })).toEqual(["Ada New", "Ben Half", "Eve None"]);
    expect(await names({ near: { lat: 41.88, lng: -87.63, km: 5 }, time_in_role: { preset: "1-3y" } })).toEqual(["Cat Year"]);
    const [r] = await q<{ a: boolean; b: boolean; c: boolean }>({ role: "service_role" },
      "select public.geo_within(-18.14, 179.95, '{\"lat\": -18.14, \"lng\": -179.95, \"km\": 20}') as a, public.geo_within(-18.14, 178.44, '{\"lat\": -18.14, \"lng\": -179.95, \"km\": 20}') as b, public.geo_within(null, null, '{\"lat\": 0, \"lng\": 0, \"km\": 20}') as c");
    // Across the antimeridian: 10 km apart either side of 180°.
    expect(r).toEqual({ a: true, b: false, c: false });
  });
  it("counts each Time in role choice with the other filters", async () => {
    const [{ v }] = (await q<{ v: { time_in_role: Record<string, number> } }>({ userId: owner }, "select public.contact_filter_counts($1, null, '{}'::jsonb) as v", [ws])) as [{ v: { time_in_role: Record<string, number> } }];
    expect(v.time_in_role).toEqual({ "3m": 1, "6m": 2, "12m": 2, "1-3y": 1, "3y+": 1 });
    const [{ v: near }] = (await q<{ v: { time_in_role: Record<string, number> } }>({ userId: owner }, "select public.contact_filter_counts($1, null, $2::jsonb) as v", [ws, JSON.stringify({ near: { lat: 30.27, lng: -97.74, km: 20 }, time_in_role: { preset: "3y+" } })])) as [{ v: { time_in_role: Record<string, number> } }];
    expect(near.time_in_role).toEqual({ "3m": 1, "6m": 1, "12m": 1 });
  });
});

describe("New in role", () => {
  it("is a signal kind in step with the database, dated from the start", async () => {
    expect(KIND_LABEL.new_in_role).toBe("New in role");
    expect(categoryOf("new_in_role")).toBe("leadership");
    const [s] = await svc<{ s: number; c: string }>("select public.intent_default_strength('new_in_role') as s, public.signal_category('new_in_role') as c");
    expect(s).toEqual({ s: DEFAULT_STRENGTH.new_in_role, c: "leadership" });
    const sig = await svc<{ kind: string; title: string; event_at: string; contact_id: string }>("select kind, title, event_at, contact_id from public.company_signals where workspace_id = $1 order by title", [ws]);
    // Only Ada started within 90 days (Ben's month start is 150 days back; a year alone never counts).
    expect(sig.map((x) => x.title)).toEqual([expect.stringMatching(/^Started as CTO in [A-Z][a-z]{2} \d{4}$/)]);
    expect(sig[0]!.kind).toBe("new_in_role");
    expect(new Date(sig[0]!.event_at).toISOString().slice(0, 10)).toBe(day(20));
  });
  it("adds no second signal for the same start, and one for a new start", async () => {
    const [ada] = await svc<{ id: string }>("select id from public.contacts where full_name = 'Ada New'");
    await svc("update public.contacts set role = 'Chief Technology Officer' where id = $1", [ada!.id]);
    expect((await svc("select 1 from public.company_signals where workspace_id = $1", [ws])).length).toBe(1);
    await svc("update public.contacts set job_start_date = $2 where id = $1", [ada!.id, day(5)]);
    expect((await svc("select 1 from public.company_signals where workspace_id = $1", [ws])).length).toBe(2);
  });
  it("decays over about three months and counts in the scores", () => {
    const now = new Date();
    const at = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
    const p = profileFor("new_in_role", null);
    expect(signalFreshness(at(3), now, p)).toBe(1);
    expect(signalFreshness(at(75), now, p)).toBeCloseTo(0.6, 1);
    expect(signalFreshness(at(200), now, p)).toBe(0);
    const ev = (d: number): Evidence => ({ id: `e${d}`, kind: "new_in_role", title: "Started as CTO in Oct 2026", reason: null, strength: 0.75, confidence: 0.9, relevance: 1, verification: "reported", status: "active", eventAt: at(d), detectedAt: at(d), sourceUrl: null, topicId: null });
    const fresh = scoreCompany({ fit: null, evidence: [ev(10)], history: [], hasOffers: true }, DEFAULT_SETTINGS, now);
    const stale = scoreCompany({ fit: null, evidence: [ev(170)], history: [], hasOffers: true }, DEFAULT_SETTINGS, now);
    expect(fresh.signal!).toBeGreaterThan(stale.signal ?? 0);
    expect(fresh.timing ?? 0).toBeGreaterThan(stale.timing ?? 0);
  });
  it("ranks higher when the person is who buys, and says so", () => {
    const t = { ownOffers: [], pains: [], keywords: [], competitors: [], triggers: [], roles: [{ title: "CTO", seniority: "c_suite", department: "engineering" }], buyerTitles: ["CTO"] } as unknown as ProfileTargets;
    const buyer = signalRelevance(t, { id: "a", kind: "new_in_role", text: "Started as CTO in Oct 2026", topicId: null }, new Map());
    const other = signalRelevance(t, { id: "b", kind: "new_in_role", text: "Started as Office Assistant in Oct 2026", topicId: null }, new Map());
    expect(buyer.value).toBeGreaterThan(other.value);
    expect(buyer.matched.buyer).toBe("CTO");
    expect(buyer.why).toContain("a buyer you target (CTO)");
  });
});
