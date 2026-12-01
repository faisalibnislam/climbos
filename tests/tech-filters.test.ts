// Technology filters, versions and gaps in the database
// (supabase/migrations/20261208100000_tech_filters.sql): the Companies filter
// (uses any, all, none; missing categories, where unread is never missing;
// outdated versions), saved searches, the monitoring rules, the autocomplete,
// the summaries the trigger keeps, versions from companies.tech, the
// Infrastructure table's row-level security and the infra_check job kind.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { TECH_GAPS, TECH_GAP_GROUP } from "../packages/leads/src/intel/gaps";
import { MIGRATION_JOB_KINDS } from "../apps/mac/src/engine/directory/search";

let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;
const ids: Record<string, string> = {};

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const matching = async (f: Record<string, unknown>) => {
  const rows = await svc<{ id: string }>("select public.companies_matching($1, $2::jsonb) as id", [ws, JSON.stringify(f)]);
  const byId = new Map(Object.entries(ids).map(([k, v]) => [v, k]));
  return rows.map((r) => byId.get(r.id)!).sort();
};

async function company(key: string, opts: { read?: boolean; tools?: { name: string; grp: string; grps?: string[]; version?: string; status?: string; conf?: number; removed?: boolean }[] }) {
  const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website, tech_read_at, tech_pages) values ($1, $2, $3, $4, $5, $6) returning id", [
    ws,
    key,
    `${key}.test`,
    `https://${key}.test`,
    opts.read ? "2026-11-30T10:00:00Z" : null,
    opts.read ? 6 : null,
  ]))[0]!.id;
  ids[key] = id;
  for (const t of opts.tools ?? []) {
    await svc(
      `insert into public.company_tools (company_id, workspace_id, name, grp, grps, version, version_status, version_confidence, removed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, ws, t.name, t.grp, t.grps ?? null, t.version ?? null, t.status ?? null, t.conf ?? null, t.removed ? new Date().toISOString() : null],
    );
  }
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  outsider = await createUser(db, "outsider@example.com");
  await joinTeam(db, owner, "owner");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  // A: read, WordPress and Google Analytics. B: read, WordPress 6.4.2 outdated (sure), no analytics.
  // C: never read, no tools. D: read, HubSpot (marketing automation, also a CRM). E: read, PHP 7.4 end of life
  // but read with low confidence, and a removed analytics tool. F: never read, but DNS shows Google Workspace.
  await company("a", { read: true, tools: [{ name: "WordPress", grp: "cms" }, { name: "Google Analytics", grp: "analytics" }] });
  await company("b", { read: true, tools: [{ name: "WordPress", grp: "cms", version: "6.4.2", status: "outdated", conf: 0.95 }] });
  await company("c", {});
  await company("d", { read: true, tools: [{ name: "HubSpot", grp: "email", grps: ["email", "crm"] }] });
  await company("e", { read: true, tools: [{ name: "PHP", grp: "other", version: "7.4.33", status: "eol", conf: 0.4 }, { name: "Matomo", grp: "analytics", removed: true }] });
  await company("f", { tools: [{ name: "Google Workspace", grp: "other" }] });
}, 120_000);

describe("the summaries", () => {
  it("tech_groups lists the groups in use (other groups too), tech_outdated the worst sure status", async () => {
    const rows = await svc<{ name: string; tech_groups: string[]; tech_outdated: string | null }>("select name, tech_groups, tech_outdated from public.companies where workspace_id = $1 order by name", [ws]);
    expect(rows).toEqual([
      { name: "a", tech_groups: ["analytics", "cms"], tech_outdated: null },
      { name: "b", tech_groups: ["cms"], tech_outdated: "outdated" },
      { name: "c", tech_groups: [], tech_outdated: null },
      { name: "d", tech_groups: ["crm", "email"], tech_outdated: null },
      // PHP 7.4 read with confidence 0.4: not enough to call the company outdated. Matomo was removed.
      { name: "e", tech_groups: [], tech_outdated: null },
      { name: "f", tech_groups: [], tech_outdated: null },
    ]);
  });

  it("members can't write the summaries themselves", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("update public.companies set tech_groups = '{analytics}', tech_outdated = 'eol' where id = $1", [ids.c]));
    expect((await svc<{ g: string[]; o: string | null }>("select tech_groups g, tech_outdated o from public.companies where id = $1", [ids.c]))[0]).toEqual({ g: [], o: null });
  });

  it("the gap keys agree with the app", async () => {
    for (const g of TECH_GAPS) expect((await svc<{ g: string }>("select public.tech_gap_group($1) g", [g]))[0]!.g).toBe(TECH_GAP_GROUP[g]);
    expect((await svc<{ g: string | null }>("select public.tech_gap_group('nonsense') g"))[0]!.g).toBeNull();
  });
});

describe("the Companies filter", () => {
  it("uses any of, all of, and doesn't use (only read sites)", async () => {
    expect(await matching({ tech_any: "WordPress, hubspot" })).toEqual(["a", "b", "d"]);
    expect(await matching({ tech_all: "wordpress,Google Analytics" })).toEqual(["a"]);
    expect(await matching({ tech_all: "wordpress,google analytics,wordpress" })).toEqual(["a"]);
    // C and F were never read: not using WordPress is unknown for them.
    expect(await matching({ tech_none: "WordPress" })).toEqual(["d", "e"]);
    // A removed tool isn't in use.
    expect(await matching({ tech_any: "Matomo" })).toEqual([]);
  });

  it("missing categories: unread is not missing", async () => {
    expect(await matching({ tech_missing: "analytics" })).toEqual(["b", "d", "e"]);
    // HubSpot counts as a CRM (its other group).
    expect(await matching({ tech_missing: "crm" })).toEqual(["a", "b", "e"]);
    expect(await matching({ tech_missing: "analytics,crm" })).toEqual(["b", "e"]);
    // An unknown key matches nothing rather than everything.
    expect(await matching({ tech_missing: "teleportation" })).toEqual([]);
  });

  it("outdated versions, only when read with confidence", async () => {
    expect(await matching({ tech_outdated: "any" })).toEqual(["b"]);
    expect(await matching({ tech_outdated: "eol" })).toEqual([]);
    expect(await matching({ tech_outdated: "nonsense" })).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("combines with the other filters and works from a saved search", async () => {
    expect(await matching({ tech_any: "wordpress", tech_missing: "analytics" })).toEqual(["b"]);
    const list = (await svc<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind, filters) values ($1, 'No analytics', 'filter', $2) returning id", [ws, JSON.stringify({ tech_missing: "analytics", tech_any: "wordpress" })]))[0]!.id;
    expect(await matching({ saved_list: list })).toEqual(["b"]);
    const counted = await as(db, { userId: owner }, async (tx) => (await tx.query<{ list_id: string; n: number }>("select * from public.lead_list_counts($1, '{}'::jsonb)", [ws])).rows);
    expect(counted.find((r) => r.list_id === list)).toBeTruthy();
  });
});

describe("versions from companies.tech", () => {
  it("enrichment's tech list carries versions into the history and the summary", async () => {
    const id = await company("g", { read: true });
    await svc("update public.companies set tech = $2::jsonb where id = $1", [id, JSON.stringify([{ name: "Drupal", category: "CMS", version: "7", versionStatus: "eol", versionConfidence: 0.72 }, { name: "jQuery", category: "JavaScript library", version: "1.12.4" }])]);
    const tools = await svc<{ name: string; version: string | null; version_status: string | null }>("select name, version, version_status from public.company_tools where company_id = $1 order by name", [id]);
    expect(tools).toEqual([
      { name: "Drupal", version: "7", version_status: "eol" },
      { name: "jQuery", version: "1.12.4", version_status: null },
    ]);
    expect((await svc<{ o: string }>("select tech_outdated o from public.companies where id = $1", [id]))[0]!.o).toBe("eol");
    // A new version on the next enrichment replaces the old one.
    await svc("update public.companies set tech = $2::jsonb where id = $1", [id, JSON.stringify([{ name: "Drupal", category: "CMS", version: "11", versionConfidence: 0.9 }])]);
    expect((await svc<{ version: string; version_status: string | null }>("select version, version_status from public.company_tools where company_id = $1 and name = 'Drupal'", [id]))[0]).toEqual({ version: "11", version_status: null });
    expect((await svc<{ o: string | null }>("select tech_outdated o from public.companies where id = $1", [id]))[0]!.o).toBeNull();
    expect(await matching({ tech_outdated: "eol" })).toEqual([]);
  });
});

describe("the autocomplete and monitoring rules", () => {
  it("tech_names: technologies in use with company counts, members only", async () => {
    const names = await as(db, { userId: owner }, async (tx) => (await tx.query<{ name: string; companies: number }>("select * from public.tech_names($1, 50)", [ws])).rows);
    expect(names.find((n) => n.name === "WordPress")).toMatchObject({ companies: 2 });
    expect(names.map((n) => n.name)).not.toContain("Matomo");
    const theirs = await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.tech_names($1, 50)", [ws])).rows);
    expect(theirs).toEqual([]);
  });

  it("the rules take the technology filters, and the watch follows them", async () => {
    const save = (m: unknown) => as(db, { userId: owner }, (tx) => tx.query("select public.save_monitoring_rules($1, $2::jsonb, '{}')", [ws, JSON.stringify(m)]));
    await expect(save({ scope: "all", tech_missing: ["teleportation"] })).rejects.toThrow(/Unknown technology category/);
    await expect(save({ scope: "all", tech_outdated: "sometimes" })).rejects.toThrow(/any or eol/);
    await save({ scope: "all", tech_missing: ["analytics"], technologies: ["WordPress"] });
    const allowed = async () => {
      const out: string[] = [];
      for (const [k, id] of Object.entries(ids)) if ((await svc<{ ok: boolean }>("select public.monitor_allows($1, $2, false) ok", [ws, id]))[0]!.ok) out.push(k);
      return out.sort();
    };
    expect(await allowed()).toEqual(["b"]);
    await save({ scope: "all", technologies_none: ["WordPress"] });
    expect(await allowed()).toEqual(["d", "e", "g"]);
    await save({ scope: "all", technologies_all: ["WordPress", "Google Analytics"] });
    expect(await allowed()).toEqual(["a"]);
    await save({ scope: "all", tech_outdated: "any" });
    expect(await allowed()).toEqual(["b"]);
    await save({});
  });
});

describe("infrastructure and the infra_check job", () => {
  it("members read their companies' infrastructure; others don't", async () => {
    await svc("insert into public.company_infra (company_id, workspace_id, url, https, server, cdn, tls) values ($1, $2, 'https://a.test/', true, 'nginx', 'Cloudflare', '{\"issuer\":\"Let''s Encrypt\"}')", [ids.a, ws]);
    const seen = (who: string) => as(db, { userId: who }, async (tx) => (await tx.query("select cdn from public.company_infra")).rows.length);
    expect(await seen(owner)).toBe(1);
    expect(await seen(outsider)).toBe(0);
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.company_infra set cdn = 'x'"))).rejects.toThrow(/permission denied/);
  });

  it("infra_check is a job kind editors can queue, and the Mac's list knows it", async () => {
    expect(MIGRATION_JOB_KINDS).toContain("infra_check");
    const job = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'infra_check', $2::jsonb) id", [ws, JSON.stringify({ company_id: ids.a })])).rows[0]!.id);
    expect(job).toBeTruthy();
  });
});
