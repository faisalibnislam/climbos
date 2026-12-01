// Business profile v2 (supabase/migrations/20261218100000_business_profile_v2.sql):
// the first profile and lead targets copied in without loss (and the same as
// packages/leads/src/business-profile/types.ts legacyToV2), autosave with edit
// tracking, decisions on suggestions, the debounced re-rank request, roles,
// and apply_fit_scores' exclusion column. Fixtures are named as fixtures.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { applyMigrations, as, createUser, freshDatabase } from "./db";
import { legacyToV2, cleanProfile } from "../packages/leads/src/business-profile/types";

const MIGRATION = "20261218100000_business_profile_v2.sql";
let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;
let blank: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);

const LEGACY = {
  customers: "Fixture logistics firms, warehouses and freight forwarders; dental clinics or vets",
  locations: ["Leeds", "UK-wide", "Canada"],
};
const LEAD = { target_categories: ["Logistics", "fixture haulage"], target_locations: ["Toronto", "leeds"], target_tech: ["Shopify", "Excel"], min_people: 40, max_people: 300 };
const KEYWORDS = ["route planning", "fixture spreadsheets"];

beforeAll(async () => {
  db = await freshDatabase({ before: MIGRATION });
  owner = await createUser(db, "fixture-profile-owner@example.test");
  outsider = await createUser(db, "fixture-profile-outsider@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Profile', 'fixture-profile') as id")).rows[0]!.id);
  blank = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Blank', 'fixture-blank') as id")).rows[0]!.id);
  await svc("update public.business_profiles set customers = $2, locations = $3, offerings = 'Fixture route planning software' where workspace_id = $1", [ws, LEGACY.customers, LEGACY.locations]);
  await svc(
    `insert into public.lead_settings (workspace_id, target_categories, target_locations, target_tech, min_people, max_people) values ($1, $2, $3, $4, $5, $6)
     on conflict (workspace_id) do update set target_categories = excluded.target_categories, target_locations = excluded.target_locations, target_tech = excluded.target_tech, min_people = excluded.min_people, max_people = excluded.max_people`,
    [ws, LEAD.target_categories, LEAD.target_locations, LEAD.target_tech, LEAD.min_people, LEAD.max_people],
  );
  await svc("insert into public.intent_settings (workspace_id, keywords) values ($1, $2) on conflict (workspace_id) do update set keywords = excluded.keywords", [ws, KEYWORDS]);
  await applyMigrations(db, MIGRATION);
}, 180_000);

describe("migration from the first profile", () => {
  it("copies customers, locations, lead targets and keywords into v2, exactly as legacyToV2 does", async () => {
    const row = (await svc<{ profile: unknown; offerings: string; customers: string; locations: string[] }>("select profile, offerings, customers, locations from public.business_profiles where workspace_id = $1", [ws]))[0]!;
    const expected = legacyToV2(LEGACY, LEAD, KEYWORDS);
    expect(cleanProfile(row.profile)).toEqual(expected);
    expect(expected.icp.industries).toEqual(["Fixture logistics firms", "warehouses", "freight forwarders", "dental clinics", "vets", "Logistics", "fixture haulage"]);
    expect(expected.icp.countries).toEqual(["UK", "Canada"]);
    expect(expected.icp.regions).toEqual(["Leeds", "Toronto"]);
    expect(expected.icp.sizes).toEqual(["11-50", "51-200", "201-500"]);
    expect(expected.icp.techUses).toEqual(["Shopify", "Excel"]);
    expect(expected.keywords).toEqual(KEYWORDS);
    // Nothing lost: the old columns are untouched.
    expect(row.customers).toBe(LEGACY.customers);
    expect(row.locations).toEqual(LEGACY.locations);
    expect(row.offerings).toBe("Fixture route planning software");
  });

  it("gives a workspace with nothing typed an empty v2 profile", async () => {
    const row = (await svc<{ profile: unknown }>("select profile from public.business_profiles where workspace_id = $1", [blank]))[0]!;
    expect(cleanProfile(row.profile)).toEqual(legacyToV2(null, null, null));
  });
});

describe("saving", () => {
  it("saves fields, remembers which the person edited and asks for one re-rank", async () => {
    const before = await svc<{ n: number }>("select count(*)::int as n from public.job_requests where workspace_id = $1 and kind = 'profile_rerank'", [ws]);
    await asUser(owner, "select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify({ "icp.industries": ["Fixture logistics"], pains: ["Fixture spreadsheets for routes"] })]);
    await asUser(owner, "select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify({ oneLiner: "Fixture route planning for fleets" })]);
    const row = (await svc<{ profile: { icp: { industries: string[] }; pains: string[]; oneLiner: string }; profile_edited: string[]; profile_changed_at: string | null }>("select profile, profile_edited, profile_changed_at from public.business_profiles where workspace_id = $1", [ws]))[0]!;
    expect(row.profile.icp.industries).toEqual(["Fixture logistics"]);
    expect(row.profile.pains).toEqual(["Fixture spreadsheets for routes"]);
    expect(row.profile.oneLiner).toBe("Fixture route planning for fleets");
    expect(row.profile_edited).toEqual(["icp.industries", "oneLiner", "pains"]);
    expect(row.profile_changed_at).not.toBeNull();
    const after = await svc<{ n: number }>("select count(*)::int as n from public.job_requests where workspace_id = $1 and kind = 'profile_rerank' and status = 'queued'", [ws]);
    // Debounced: two saves, one queued re-rank.
    expect(after[0]!.n - before[0]!.n).toBe(1);
  });

  it("refuses bad fields, outsiders and unknown paths", async () => {
    await expect(asUser(owner, "select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify({ "icp.industries": "not a list" })])).rejects.toThrow(/not valid/);
    await expect(asUser(owner, "select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify({ "workspace_id": "x" })])).rejects.toThrow(/not valid/);
    await expect(asUser(owner, "select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify({ pains: Array.from({ length: 41 }, (_, i) => `p${i}`) })])).rejects.toThrow(/not valid/);
    await expect(asUser(outsider, "select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify({ pains: ["x"] })])).rejects.toThrow(/edit/);
    expect(await asUser(outsider, "select id from public.business_profile_suggestions where workspace_id = $1", [ws])).toEqual([]);
  });

  it("records decisions on suggestions in the same save, only for pending ones of this workspace", async () => {
    const [a, b] = await svc<{ id: string }>(
      `insert into public.business_profile_suggestions (workspace_id, field, value, source_url, source_snippet, method)
       values ($1, 'icp.industries', '["Fixture warehousing"]', 'https://fixture.example/about', 'We work with fixture warehousing teams', 'rules'),
              ($1, 'pains', '["Fixture missed deliveries"]', 'pasted', 'Fixture missed deliveries cost money', 'qwen') returning id`,
      [ws],
    );
    await asUser(owner, "select public.save_business_profile($1, $2::jsonb, true, $3::jsonb)", [
      ws,
      JSON.stringify({ "icp.industries": ["Fixture logistics", "Fixture warehousing"] }),
      JSON.stringify([{ id: a!.id, status: "accepted", final_value: ["Fixture warehousing"] }, { id: b!.id, status: "dismissed" }]),
    ]);
    const rows = await asUser<{ id: string; status: string; decided_by: string }>(owner, "select id, status, decided_by from public.business_profile_suggestions where workspace_id = $1 order by status", [ws]);
    expect(rows.map((r) => r.status)).toEqual(["accepted", "dismissed"]);
    expect(rows.every((r) => r.decided_by === owner)).toBe(true);
    // A second decision on the same suggestion changes nothing.
    await asUser(owner, "select public.save_business_profile($1, '{}'::jsonb, true, $2::jsonb)", [ws, JSON.stringify([{ id: a!.id, status: "dismissed" }])]);
    expect((await svc<{ status: string }>("select status from public.business_profile_suggestions where id = $1", [a!.id]))[0]!.status).toBe("accepted");
  });

  it("queues profile_suggest through enqueue_job, and both kinds are allowed", async () => {
    const id = await asUser<{ id: string }>(owner, "select public.enqueue_job($1, 'profile_suggest', '{\"pasted\": \"Fixture text\"}') as id", [ws]);
    expect(id[0]!.id).toBeTruthy();
    const def = (await svc<{ def: string }>("select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'job_requests_kind_check'"))[0]!.def;
    expect(def).toMatch(/profile_rerank/);
    expect(def).toMatch(/profile_suggest/);
    expect(def).toMatch(/topic_rebuild/);
  });
});

describe("fit scores record the exclusion", () => {
  it("apply_fit_scores writes companies.profile_excluded", async () => {
    const c = (await svc<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Fixture Excluded Co') returning id", [ws]))[0]!.id;
    await asUser(owner, "select public.apply_fit_scores($1, $2::jsonb)", [ws, JSON.stringify([{ id: c, score: 0, reasons: [], excluded: "Excluded industry: fixture casinos" }])]);
    expect((await svc<{ fit_score: number; profile_excluded: string }>("select fit_score, profile_excluded from public.companies where id = $1", [c]))[0]).toEqual({ fit_score: 0, profile_excluded: "Excluded industry: fixture casinos" });
    await asUser(owner, "select public.apply_fit_scores($1, $2::jsonb)", [ws, JSON.stringify([{ id: c, score: 40, reasons: [] }])]);
    expect((await svc<{ profile_excluded: string | null }>("select profile_excluded from public.companies where id = $1", [c]))[0]!.profile_excluded).toBeNull();
  });
});
