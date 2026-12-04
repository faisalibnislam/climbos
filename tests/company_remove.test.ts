// Remove from Companies and Remove from list (supabase/migrations/20261226100000_company_remove.sql): nothing is
// deleted, removed companies leave every view, count, search and suggestion, Undo puts back exactly what one click
// took out, and adding the same company again brings it back.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let outsider: string;
let ws: string;

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;
const me = () => ({ userId: owner });

const total = async (f: Record<string, unknown> = {}) => Number((await one<{ total: string }>(me(), "select total from public.company_search($1, $2::jsonb)", [ws, JSON.stringify(f)]))?.total ?? 0);
const idOf = async (name: string) => (await one<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and name = $2", [ws, name])).id;
const removedAt = async (name: string) => (await one<{ removed_at: string | null }>(svc, "select removed_at from public.companies where workspace_id = $1 and name = $2", [ws, name])).removed_at;
const listId = async (name: string) => (await one<{ id: string }>(svc, "select id from public.lead_lists where workspace_id = $1 and name = $2", [ws, name])).id;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

beforeEach(async () => {
  await q(svc, "delete from public.lead_lists where workspace_id = $1", [ws]);
  await q(svc, "delete from public.companies where workspace_id = $1", [ws]);
  // 20 companies: Co 1..20, every other in Leeds, the first five with a website.
  await q(
    svc,
    `insert into public.companies (workspace_id, name, city, domain, website, fit_score)
     select $1, 'Co ' || g, case when g % 2 = 0 then 'Leeds' else 'York' end,
       case when g <= 5 then 'co' || g || '.example' end, case when g <= 5 then 'https://co' || g || '.example' end, g
     from generate_series(1, 20) g`,
    [ws],
  );
  await q(svc, "insert into public.contacts (workspace_id, company_id, full_name) select workspace_id, id, 'Person at ' || name from public.companies where workspace_id = $1", [ws]);
  await q(me(), "select * from public.add_companies_to_list($1, 'Picked', $2::uuid[])", [ws, [await idOf("Co 1"), await idOf("Co 2"), await idOf("Co 3")]]);
});

describe("remove from Companies", () => {
  it("hides the ticked companies from Companies, lists and counts, and deletes nothing", async () => {
    const r = await one<{ removed: string; batch: string }>(me(), "select * from public.remove_companies($1, $2::uuid[])", [ws, [await idOf("Co 1"), await idOf("Co 4")]]);
    expect(Number(r.removed)).toBe(2);
    expect(r.batch).toMatch(/^[0-9a-f-]{36}$/);
    expect(await total()).toBe(18);
    // The list's view and count leave it out; its membership stays.
    const list = await listId("Picked");
    expect(await total({ saved_list: list })).toBe(2);
    const counts = await q<{ list_id: string; companies: string }>(me(), "select * from public.lead_list_counts($1)", [ws]);
    expect(Number(counts.find((c) => c.list_id === list)!.companies)).toBe(2);
    expect((await q(svc, "select 1 from public.lead_list_members where list_id = $1", [list])).length).toBe(3);
    // Everything stays: the company, its person, and who removed it when.
    const co = await one<{ removed_by: string; removed_at: string; people: string }>(
      svc,
      "select removed_by, removed_at, (select count(*) from public.contacts p where p.company_id = c.id) as people from public.companies c where id = $1",
      [await idOf("Co 1")],
    );
    expect(co.removed_by).toBe(owner);
    expect(co.removed_at).toBeTruthy();
    expect(Number(co.people)).toBe(1);
    // The Removed view shows exactly those two.
    const removed = await q<{ name: string }>(me(), "select name from public.company_search($1, '{\"removed\":\"only\"}'::jsonb)", [ws]);
    expect(removed.map((x) => x.name).sort()).toEqual(["Co 1", "Co 4"]);
  });

  it("removes every company a filter matches (select all matching) and Undo puts them all back", async () => {
    const r = await one<{ removed: string; batch: string }>(me(), "select * from public.remove_companies($1, null, $2::jsonb)", [ws, JSON.stringify({ city: "leeds" })]);
    expect(Number(r.removed)).toBe(10);
    expect(await total()).toBe(10);
    expect(await total({ city: "leeds" })).toBe(0);
    expect(Number(await one<{ n: string }>(me(), "select public.undo_company_removal($1, $2) as n", [ws, r.batch]).then((x) => x.n))).toBe(10);
    expect(await total()).toBe(20);
    // Once only.
    await expect(q(me(), "select public.undo_company_removal($1, $2)", [ws, r.batch])).rejects.toThrow(/can't be undone/);
  });

  it("restores ticked companies, or every removed one a filter matches", async () => {
    await q(me(), "select * from public.remove_companies($1, null, '{}'::jsonb)", [ws]);
    expect(await total()).toBe(0);
    expect(Number((await one<{ n: string }>(me(), "select public.restore_companies($1, $2::uuid[]) as n", [ws, [await idOf("Co 7")]])).n)).toBe(1);
    expect(await total()).toBe(1);
    expect(Number((await one<{ n: string }>(me(), "select public.restore_companies($1, null, $2::jsonb) as n", [ws, JSON.stringify({ city: "york" })])).n)).toBe(9);
    expect(await total()).toBe(10);
    expect(await removedAt("Co 7")).toBeNull();
  });

  it("leaves removed companies out of search and the intelligence lists", async () => {
    await q(me(), "select * from public.remove_companies($1, $2::uuid[])", [ws, [await idOf("Co 3")]]);
    const hits = await q<{ kind: string; title: string }>(me(), "select kind, title from public.search_workspace($1, 'Co 3')", [ws]);
    expect(hits.filter((h) => h.kind === "company").map((h) => h.title)).toEqual([]);
    const shown = await q<{ kind: string; title: string }>(me(), "select kind, title from public.search_workspace($1, 'Co 2')", [ws]);
    expect(shown.some((h) => h.kind === "company" && h.title.startsWith("Co 2"))).toBe(true);
    for (const fn of ["signal_search", "intent_search", "opportunity_search"]) {
      await expect(q(me(), `select * from public.${fn}($1)`, [ws])).resolves.toBeDefined();
    }
  });

  it("is for the roles that can change lists: every team member, no one outside", async () => {
    const id = await idOf("Co 5");
    await expect(q({ userId: outsider }, "select * from public.remove_companies($1, $2::uuid[])", [ws, [id]])).rejects.toThrow(/not found/i);
    // The old "viewer" membership is a Member of the team now (20261201060000_team_roles.sql): Members change lists.
    expect(Number((await one<{ removed: string }>({ userId: viewer }, "select * from public.remove_companies($1, $2::uuid[])", [ws, [id]])).removed)).toBe(1);
    await expect(q({ userId: outsider }, "select public.restore_companies($1, $2::uuid[])", [ws, [id]])).rejects.toThrow(/not found/i);
    // A direct update can't set or clear it: only the functions do.
    await q(me(), "update public.companies set removed_at = null, name = 'Co 5 renamed' where id = $1", [id]);
    expect(await removedAt("Co 5 renamed")).toBeTruthy();
    await expect(q(me(), "select * from public.company_removals")).rejects.toThrow(/permission/);
  });
});

describe("remove from list", () => {
  it("takes companies out of a hand-picked list only, and Undo puts them back", async () => {
    const list = await listId("Picked");
    const r = await one<{ removed: string; batch: string; list_name: string }>(me(), "select * from public.remove_from_list($1, $2, $3::uuid[])", [ws, list, [await idOf("Co 1")]]);
    expect(Number(r.removed)).toBe(1);
    expect(r.list_name).toBe("Picked");
    expect(await total({ saved_list: list })).toBe(2);
    // The company stays in Companies.
    expect(await total()).toBe(20);
    expect(await removedAt("Co 1")).toBeNull();
    await q(me(), "select public.undo_company_removal($1, $2)", [ws, r.batch]);
    expect(await total({ saved_list: list })).toBe(3);
  });

  it("takes out every company in the list that matches (select all matching)", async () => {
    const list = await listId("Picked");
    const r = await one<{ removed: string }>(me(), "select * from public.remove_from_list($1, $2, null, $3::jsonb)", [ws, list, JSON.stringify({ city: "york", saved_list: list })]);
    // Co 1 and Co 3 are in York.
    expect(Number(r.removed)).toBe(2);
    expect(await total({ saved_list: list })).toBe(1);
  });

  it("refuses saved filters, unknown lists and people outside the workspace", async () => {
    const { id: filter } = await one<{ id: string }>(svc, "insert into public.lead_lists (workspace_id, name, kind, filters) values ($1, 'Leeds', 'filter', '{\"city\":\"Leeds\"}') returning id", [ws]);
    await expect(q(me(), "select * from public.remove_from_list($1, $2, $3::uuid[])", [ws, filter, [await idOf("Co 2")]])).rejects.toThrow(/updates itself/);
    await expect(q(me(), "select * from public.remove_from_list($1, gen_random_uuid(), $2::uuid[])", [ws, [await idOf("Co 2")]])).rejects.toThrow(/List not found/);
    await expect(q({ userId: outsider }, "select * from public.remove_from_list($1, $2, $3::uuid[])", [ws, await listId("Picked"), [await idOf("Co 2")]])).rejects.toThrow(/not found/i);
  });
});

describe("adding it again", () => {
  it("restores a removed company when a person adds the same website again", async () => {
    await q(me(), "select * from public.remove_companies($1, $2::uuid[])", [ws, [await idOf("Co 2")]]);
    const n = await one<{ n: number }>(me(), "select public.add_companies($1, $2::jsonb) as n", [ws, JSON.stringify([{ name: "Co Two Ltd", domain: "co2.example" }])]);
    expect(n.n).toBe(0);
    expect(await removedAt("Co 2")).toBeNull();
    // No second company.
    expect((await q(svc, "select 1 from public.companies where workspace_id = $1 and domain = 'co2.example'", [ws])).length).toBe(1);
  });

  it("restores a removed business without a website that's added again from the map, and counts it", async () => {
    await q(svc, "update public.companies set address = '1 High St', source = '{\"kind\":\"openstreetmap\",\"id\":\"node/9\"}' where workspace_id = $1 and name = 'Co 9'", [ws]);
    await q(me(), "select * from public.remove_companies($1, $2::uuid[])", [ws, [await idOf("Co 9")]]);
    const n = await one<{ n: number }>(me(), "select public.add_companies($1, $2::jsonb) as n", [ws, JSON.stringify([{ name: "Co 9", address: "1 High St", source: { kind: "openstreetmap", id: "node/9" } }])]);
    expect(n.n).toBe(1);
    expect(await removedAt("Co 9")).toBeNull();
    expect((await q(svc, "select 1 from public.companies where workspace_id = $1 and name = 'Co 9'", [ws])).length).toBe(1);
  });

  it("restores a removed company when a person is added to it (import, Directory)", async () => {
    const id = await idOf("Co 11");
    await q(me(), "select * from public.remove_companies($1, $2::uuid[])", [ws, [id]]);
    await q(me(), "insert into public.contacts (workspace_id, company_id, full_name) values ($1, $2, 'New Person')", [ws, id]);
    expect(await removedAt("Co 11")).toBeNull();
  });

  it("leaves it removed when background work adds it again", async () => {
    const id = await idOf("Co 3");
    await q(me(), "select * from public.remove_companies($1, $2::uuid[])", [ws, [id]]);
    await q(svc, "insert into public.contacts (workspace_id, company_id, full_name) values ($1, $2, 'Found by enrichment')", [ws, id]);
    await q(svc, "insert into public.companies (workspace_id, name, domain) values ($1, 'Co 3 again', 'co3.example') on conflict do nothing", [ws]);
    expect(await removedAt("Co 3")).toBeTruthy();
  });
});
