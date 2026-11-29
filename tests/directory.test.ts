// supabase/migrations/20261130140000_directory.sql: the climbOS Directory.
// Rows go straight into directory_import_rows() (as the worker does), then
// customers search and add people through the SECURITY DEFINER functions.
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { BLOCKED_COUNTRIES, BLOCKED_DIAL_CODES, BLOCKED_TLDS, normaliseDirectoryRow, type DirectoryRow } from "../packages/leads/src/directory";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let staff: string; // platform owner
let support: string; // platform support
let owner: string;
let editor: string;
let viewer: string;
let outsider: string;
let ws: string;
let other: string; // another workspace

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const svc: Who = { role: "service_role" };
const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;

type Chunk = { inserted: number; merged: number; blocked: number; invalid: number; suppressed: number };
const importRows = (dataset: string, rows: Partial<DirectoryRow>[], keep = true) =>
  one<{ r: Chunk }>(svc, "select public.directory_import_rows($1, $2::jsonb, $3) as r", [dataset, JSON.stringify(rows), keep]).then((x) => x.r);

const dataset = async (name: string) =>
  (await one<{ d: { id: string; path: string } }>({ userId: staff }, "select public.admin_directory_create_dataset($1, 'Public web pages', 'CC BY 4.0', 'people.csv', 1000) as d", [name])).d;

type Hit = { person_id: string; full_name: string | null; job_title: string | null; company_name: string | null; email_masked: string | null; has_phone: boolean; contact_id: string | null; country: string | null };
const search = (who: string, args: Record<string, unknown> = {}, space = ws) =>
  q<Hit>(
    { userId: who },
    "select * from public.directory_search($1, q => $2, company_q => $3, title_q => $4, city_q => $5, state_q => $6, country_q => $7, domain_q => $8, after_id => $9, lim => $10)",
    [space, args.q ?? null, args.company ?? null, args.title ?? null, args.city ?? null, args.state ?? null, args.country ?? null, args.domain ?? null, args.after ?? null, args.lim ?? 25],
  );
const personId = async (email: string) => (await one<{ id: string }>(svc, "select id from public.directory_people where email = $1", [email]))?.id;

let dsA: string;
let dsB: string;

beforeAll(async () => {
  db = await freshDatabase();
  staff = await createUser(db, "faisalibnislam@gmail.com", "Faisal");
  support = await createUser(db, "support@example.com");
  owner = await createUser(db, "owner@shop.example");
  editor = await createUser(db, "editor@shop.example");
  viewer = await createUser(db, "viewer@shop.example");
  outsider = await createUser(db, "outsider@else.example");
  await q({ userId: staff }, "select public.claim_first_admin()");
  await q({ userId: staff }, "select public.admin_add_admin('support@example.com', 'support')");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Shop', 'shop') as id")).id;
  other = (await one<{ id: string }>({ userId: outsider }, "select public.create_workspace('Else', 'else') as id")).id;
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);

  dsA = (await dataset("Dataset A")).id;
  dsB = (await dataset("Dataset B")).id;
  await importRows(dsA, [
    { email: "ann@acme.com", full_name: "Ann Archer", first_name: "Ann", last_name: "Archer", title: "Head of Sales", company_name: "Acme Corp", company_domain: "acme.com", city: "Austin", state: "TX", country: "US" },
    { email: "bob@acme.com", full_name: "Bob Baker", title: "CTO", company_name: "Acme Corp", company_domain: "acme.com", phone: "+14155550100", country: "US" },
    { email: "cat@acme.com", full_name: "Cat Cole", title: "Engineer", company_name: "Acme Corp", country: "US" },
    { email: "dan@bolt.io", full_name: "Dan Diaz", title: "Founder", company_name: "Bolt Labs", country: "CA", city: "Toronto" },
    { email: "eve@firma.de", full_name: "Eve Engel", title: "CEO", company_name: "Firma GmbH" },
    { email: "fay@acme.com", full_name: "Fay Ford", title: "Sales Manager", company_name: "Acme Corp", phone: "+442079460000" },
    { email: "gus@gmail.com", full_name: "Gus Gray", title: "Consultant", country: "US" },
    { linkedin_url: "https://www.linkedin.com/in/hal-hill", full_name: "Hal Hill", title: "Designer", company_name: "Hill Studio", country: "US" },
  ]);
});

describe("region rules", () => {
  it("are the same lists in SQL as in the importer", async () => {
    for (const c of BLOCKED_COUNTRIES) expect((await one<{ b: boolean }>(svc, "select public.directory_region_blocked($1, null, null, null) as b", [c])).b, c).toBe(true);
    for (const t of BLOCKED_TLDS) expect((await one<{ b: boolean }>(svc, "select public.directory_region_blocked(null, null, $1, null) as b", [`acme.${t}`])).b, t).toBe(true);
    for (const d of BLOCKED_DIAL_CODES) expect((await one<{ b: boolean }>(svc, "select public.directory_region_blocked(null, $1, null, null) as b", [`+${d}123456789`])).b, d).toBe(true);
    for (const [country, phone, domain] of [["US", "+14155550100", "acme.com"], ["AU", "+61299999999", "acme.com.au"], ["AL", "+35512345678", "acme.al"], ["IN", "+911234567890", "acme.in"]]) {
      expect((await one<{ b: boolean }>(svc, "select public.directory_region_blocked($1, $2, $3, $3) as b", [country, phone, domain])).b).toBe(false);
    }
  });

  it("can't store a person whose own fields say blocked without the flag", async () => {
    await expect(
      q(svc, "insert into public.directory_people (email, email_domain, country, dataset_ids) values ('x@y.com', 'y.com', 'FR', array[$1::uuid])", [dsA]),
    ).rejects.toThrow(/directory_people_blocked_check/);
  });
});

describe("import", () => {
  it("normalises, counts and blocks", async () => {
    const people = await q<{ email: string | null; company_domain: string | null; region_blocked: boolean; dataset_ids: string[] }>(
      svc,
      "select email, company_domain, region_blocked, dataset_ids from public.directory_people order by id",
    );
    expect(people.map((p) => [p.email, p.company_domain, p.region_blocked])).toEqual([
      ["ann@acme.com", "acme.com", false],
      ["bob@acme.com", "acme.com", false],
      // The company domain comes from a business email when the file has none.
      ["cat@acme.com", "acme.com", false],
      ["dan@bolt.io", "bolt.io", false],
      ["eve@firma.de", "firma.de", true],
      ["fay@acme.com", "acme.com", true],
      // Free mail is never a company domain.
      ["gus@gmail.com", null, false],
      [null, null, false],
    ]);
    expect(people.every((p) => p.dataset_ids.length === 1 && p.dataset_ids[0] === dsA)).toBe(true);
  });

  it("checks rows again: bad values are dropped, rows with no key are invalid, suppressed addresses are skipped", async () => {
    await q({ userId: staff }, "select public.admin_add_platform_suppression('blocked.example')");
    const r = await importRows(dsA, [
      { email: "NOT AN EMAIL", full_name: "Nobody" },
      { email: "ivy@blocked.example", full_name: "Ivy" },
      { email: "Jo@Jolt.com", full_name: "Jo", phone: "12-34", country: "usa", linkedin_url: "https://evil.example/in/jo" },
    ]);
    expect(r).toEqual({ inserted: 1, merged: 0, blocked: 0, invalid: 1, suppressed: 1 });
    expect(await one(svc, "select email, phone, country, linkedin_url from public.directory_people where email = 'jo@jolt.com'")).toEqual({
      email: "jo@jolt.com", phone: null, country: null, linkedin_url: null,
    });
    expect(await personId("ivy@blocked.example")).toBeUndefined();
  });

  it("merges a person found again: stored values win, gaps are filled, every dataset is kept, blocked stays blocked", async () => {
    const r = await importRows(dsB, [
      { email: "ann@acme.com", full_name: "Annie A", title: "VP", phone: "+14155550199", extra: { seniority: "VP" } },
      { email: "ann@acme.com", full_name: "Ann twice in one chunk" },
      { email: "dan@bolt.io", full_name: "Dan", phone: "+33123456789" },
      { linkedin_url: "https://www.linkedin.com/in/hal-hill", full_name: "Hal", city: "Denver" },
      { email: "kim@kite.com", full_name: "Kim Kerr", title: "COO", company_name: "Kite", country: "US" },
    ]);
    expect(r).toEqual({ inserted: 1, merged: 4, blocked: 1, invalid: 0, suppressed: 0 });
    const ann = await one<Record<string, unknown>>(svc, "select full_name, title, phone, extra, dataset_ids from public.directory_people where email = 'ann@acme.com'");
    expect(ann).toEqual({ full_name: "Ann Archer", title: "Head of Sales", phone: "+14155550199", extra: { seniority: "VP" }, dataset_ids: [dsA, dsB] });
    // A French phone from another dataset blocks Dan, though his first dataset said Canada.
    expect(await one(svc, "select region_blocked, country from public.directory_people where email = 'dan@bolt.io'")).toEqual({ region_blocked: true, country: "CA" });
    expect(await one(svc, "select city, dataset_ids from public.directory_people where linkedin_url = 'https://www.linkedin.com/in/hal-hill'")).toEqual({ city: "Denver", dataset_ids: [dsA, dsB] });
    // Restore Dan for the search tests below (as if the French record were wrong).
    await q(svc, "update public.directory_people set phone = null, region_blocked = false where email = 'dan@bolt.io'");
  });

  it("can count blocked people without storing them, and still blocks people already stored", async () => {
    await importRows(dsA, [{ email: "lou@loop.com", full_name: "Lou", country: "US" }]);
    const r = await importRows(dsB, [
      { email: "max@motte.fr", full_name: "Max" },
      { email: "lou@loop.com", full_name: "Lou", country: "IE" },
    ], false);
    expect(r).toEqual({ inserted: 0, merged: 0, blocked: 2, invalid: 0, suppressed: 0 });
    expect(await personId("max@motte.fr")).toBeUndefined();
    expect(await one(svc, "select region_blocked from public.directory_people where email = 'lou@loop.com'")).toEqual({ region_blocked: true });
  });

  it("is for the worker only", async () => {
    await expect(q({ userId: staff }, "select public.directory_import_rows($1, '[]')", [dsA])).rejects.toThrow(/permission denied/);
    await expect(importRows("00000000-0000-0000-0000-000000000000", [])).rejects.toThrow(/deleted/);
  });

  it("matches what the importer hands it", async () => {
    const n = normaliseDirectoryRow(["Mo Mills", "MO@Mills.co", "https://mills.co"], { 0: "full_name", 1: "email", 2: "website" }, ["Name", "Email", "Web"]);
    expect(n.ok).toBe(true);
    if (n.ok) await importRows(dsA, [n.row]);
    expect(await one(svc, "select email, first_name, last_name, website, company_domain, region_blocked from public.directory_people where email = 'mo@mills.co'")).toEqual({
      email: "mo@mills.co", first_name: "Mo", last_name: "Mills", website: "https://mills.co", company_domain: "mills.co", region_blocked: false,
    });
  });
});

describe("search", () => {
  it("lets members (viewers too) search, never shows blocked or invalid people, and masks emails", async () => {
    const hits = await search(viewer, { company: "acme" });
    expect(hits.map((h) => h.full_name)).toEqual(["Ann Archer", "Bob Baker", "Cat Cole"]);
    expect(hits[0]!.email_masked).toBe("a•••@acme.com");
    expect(hits[1]!.has_phone).toBe(true);
    expect(JSON.stringify(hits)).not.toMatch(/ann@acme\.com/);
    expect((await search(viewer, {})).map((h) => h.full_name)).not.toContain("Eve Engel");
    await q(svc, "update public.directory_people set email_status = 'invalid' where email = 'cat@acme.com'");
    expect((await search(viewer, { company: "acme" })).map((h) => h.full_name)).toEqual(["Ann Archer", "Bob Baker"]);
    await q(svc, "update public.directory_people set email_status = 'unverified' where email = 'cat@acme.com'");
  });

  it("finds by words, title, place, country and domain", async () => {
    expect((await search(owner, { q: "sal" })).map((h) => h.full_name)).toEqual(["Ann Archer"]);
    expect((await search(owner, { q: "acme head" })).map((h) => h.full_name)).toEqual(["Ann Archer"]);
    expect((await search(owner, { title: "cto" })).map((h) => h.full_name)).toEqual(["Bob Baker"]);
    expect((await search(owner, { city: "toron" })).map((h) => h.full_name)).toEqual(["Dan Diaz"]);
    expect((await search(owner, { state: "tx" })).map((h) => h.full_name)).toEqual(["Ann Archer"]);
    expect((await search(owner, { country: "ca" })).map((h) => h.full_name)).toEqual(["Dan Diaz"]);
    expect((await search(owner, { domain: "https://www.bolt.io" })).map((h) => h.full_name)).toEqual(["Dan Diaz"]);
    expect(await search(owner, { company: "100%" })).toEqual([]);
  });

  it("pages by id", async () => {
    const first = await search(owner, { lim: 2 });
    const next = await search(owner, { lim: 2, after: first[1]!.person_id });
    expect(first).toHaveLength(2);
    expect(next).toHaveLength(2);
    expect(Number(next[0]!.person_id)).toBeGreaterThan(Number(first[1]!.person_id));
    const all = await search(owner, { lim: 100 });
    expect(new Set(all.map((h) => h.person_id)).size).toBe(all.length);
  });

  it("leaves out the workspace's own suppressions, erased people kept as a hash and the platform list", async () => {
    await q({ userId: owner }, "insert into public.suppressions (workspace_id, value) values ($1, 'bob@acme.com')", [ws]);
    const hash = `sha256:${createHash("sha256").update("ann@acme.com").digest("hex")}`;
    await q(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'erased')", [ws, hash]);
    expect((await search(owner, { company: "acme" })).map((h) => h.full_name)).toEqual(["Cat Cole"]);
    // Only in this workspace.
    expect((await search(outsider, { company: "acme" }, other)).map((h) => h.full_name)).toEqual(["Ann Archer", "Bob Baker", "Cat Cole"]);
    await q({ userId: staff }, "select public.admin_add_platform_suppression('bolt.io')");
    expect((await search(outsider, { q: "dan" }, other))).toEqual([]);
    await q({ userId: staff }, "select public.admin_remove_platform_suppression('bolt.io')");
    await q(svc, "delete from public.suppressions where workspace_id = $1", [ws]);
  });

  it("is for members only, and stops when the directory is turned off", async () => {
    await expect(search(outsider)).rejects.toThrow(/Workspace not found/);
    await expect(q({ role: "anon" }, "select * from public.directory_search($1)", [ws])).rejects.toThrow(/permission denied/);
    await q({ userId: staff }, "select public.admin_set_setting('directory_enabled', 'false'::jsonb)");
    expect((await one<{ e: boolean }>({ userId: owner }, "select public.directory_enabled() as e")).e).toBe(false);
    await expect(search(owner)).rejects.toThrow(/turned off/);
    await q({ userId: staff }, "select public.admin_set_setting('directory_enabled', 'true'::jsonb)");
  });

  it("never lets customers read the tables", async () => {
    for (const t of ["directory_people", "directory_datasets", "directory_reveals", "directory_jobs"]) {
      await expect(q({ userId: owner }, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
      await expect(q({ userId: staff }, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});

describe("adding to leads", () => {
  it("copies people into companies and contacts with no consent, records the reveal and the audit", async () => {
    const ids = [await personId("ann@acme.com"), await personId("bob@acme.com"), await personId("eve@firma.de"), await personId("gus@gmail.com")];
    const r = await one<{ r: { added: number; already: number; skipped: number; limited: number; people: { person_id: number; contact_id: string; added: boolean }[] } }>(
      { userId: editor },
      "select public.directory_add_to_leads($1, $2::bigint[]) as r",
      [ws, ids],
    );
    expect(r.r).toMatchObject({ added: 3, already: 0, skipped: 1, limited: 0 });
    const contacts = await q<Record<string, unknown>>(
      svc,
      `select c.full_name, c.email, c.role, c.phone, c.kind, c.consent, c.source ->> 'kind' as kind_of, c.source ->> 'dataset' as ds, c.created_by, co.name as company, co.domain
       from public.contacts c left join public.companies co on co.id = c.company_id where c.workspace_id = $1 order by c.email`,
      [ws],
    );
    expect(contacts).toEqual([
      { full_name: "Ann Archer", email: "ann@acme.com", role: "Head of Sales", phone: "+14155550199", kind: "business", consent: "none", kind_of: "directory", ds: dsA, created_by: editor, company: "Acme Corp", domain: "acme.com" },
      { full_name: "Bob Baker", email: "bob@acme.com", role: "CTO", phone: "+14155550100", kind: "business", consent: "none", kind_of: "directory", ds: dsA, created_by: editor, company: "Acme Corp", domain: "acme.com" },
      // Free mail: a consumer, and no company.
      { full_name: "Gus Gray", email: "gus@gmail.com", role: "Consultant", phone: null, kind: "consumer", consent: "none", kind_of: "directory", ds: dsA, created_by: editor, company: null, domain: null },
    ]);
    // One company for both Acme people.
    expect(await q(svc, "select name from public.companies where workspace_id = $1", [ws])).toEqual([{ name: "Acme Corp" }]);
    const reveals = await q<{ person_id: string; user_id: string; contact_id: string }>(svc, "select person_id, user_id, contact_id from public.directory_reveals where workspace_id = $1 order by person_id", [ws]);
    expect(reveals).toHaveLength(3);
    expect(reveals.every((x) => x.user_id === editor && x.contact_id)).toBe(true);
    expect(await q(svc, "select details from public.audit_log where workspace_id = $1 and action = 'directory.leads_added'", [ws])).toEqual([
      { details: { added: 3, already: 0, skipped: 1, limited: 0 } },
    ]);
    // Search shows who is in the leads already.
    const hits = await search(owner, { company: "acme" });
    expect(hits.find((h) => h.full_name === "Ann Archer")?.contact_id).toBe(r.r.people.find((p) => String(p.person_id) === String(ids[0]))?.contact_id);
  });

  it("doesn't copy someone already in the leads again", async () => {
    await q({ userId: owner }, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Cat (mine)', 'CAT@acme.com')", [ws]);
    const r = await one<{ r: { added: number; already: number } }>({ userId: owner }, "select public.directory_add_to_leads($1, array[$2, $3]::bigint[]) as r", [
      ws, await personId("cat@acme.com"), await personId("ann@acme.com"),
    ]);
    expect(r.r).toMatchObject({ added: 0, already: 2 });
    expect((await q(svc, "select 1 from public.contacts where workspace_id = $1 and lower(email) = 'cat@acme.com'", [ws])).length).toBe(1);
  });

  it("adds people with only a LinkedIn profile once", async () => {
    const hal = (await one<{ id: string }>(svc, "select id from public.directory_people where linkedin_url = 'https://www.linkedin.com/in/hal-hill'")).id;
    const a = await one<{ r: { added: number } }>({ userId: owner }, "select public.directory_add_to_leads($1, array[$2]::bigint[]) as r", [ws, hal]);
    const b = await one<{ r: { already: number } }>({ userId: owner }, "select public.directory_add_to_leads($1, array[$2]::bigint[]) as r", [ws, hal]);
    expect([a.r.added, b.r.already]).toEqual([1, 1]);
    expect(await one(svc, "select c.email, c.linkedin_url, co.name from public.contacts c join public.companies co on co.id = c.company_id where c.linkedin_url = 'https://www.linkedin.com/in/hal-hill'")).toEqual({
      email: null, linkedin_url: "https://www.linkedin.com/in/hal-hill", name: "Hill Studio",
    });
  });

  it("is refused for viewers and outsiders, and for more than 100 people", async () => {
    const id = await personId("kim@kite.com");
    await expect(q({ userId: viewer }, "select public.directory_add_to_leads($1, array[$2]::bigint[])", [ws, id])).rejects.toThrow(/Viewers can't add/);
    await expect(q({ userId: outsider }, "select public.directory_add_to_leads($1, array[$2]::bigint[])", [ws, id])).rejects.toThrow(/Viewers can't add/);
    await expect(q({ userId: owner }, "select public.directory_add_to_leads($1, (select array_agg(g)::bigint[] from generate_series(1, 101) g))", [ws])).rejects.toThrow(/at most 100/);
    expect(await q(svc, "select 1 from public.contacts where email = 'kim@kite.com'")).toEqual([]);
  });

  it("stops at the monthly cap when one is set", async () => {
    const used = Number((await one<{ s: { used_this_month: number } }>({ userId: owner }, "select public.directory_status($1) as s", [ws])).s.used_this_month);
    await q({ userId: staff }, "select public.admin_set_setting('directory_monthly_reveal_cap', $1::jsonb)", [String(used + 1)]);
    const r = await one<{ r: { added: number; limited: number } }>({ userId: owner }, "select public.directory_add_to_leads($1, array[$2, $3]::bigint[]) as r", [
      ws, await personId("kim@kite.com"), await personId("jo@jolt.com"),
    ]);
    expect(r.r).toMatchObject({ added: 1, limited: 1 });
    expect((await one<{ s: Record<string, unknown> }>({ userId: viewer }, "select public.directory_status($1) as s", [ws])).s).toEqual({
      enabled: true, monthly_cap: used + 1, used_this_month: used + 1,
    });
    await expect(q({ userId: support }, "select public.admin_directory_save_settings(true, null)")).rejects.toThrow(/Only platform owners/);
    await q({ userId: staff }, "select public.admin_directory_save_settings(true, null)");
    expect(await one(svc, "select value from public.platform_settings where key = 'directory_monthly_reveal_cap'")).toEqual({ value: null });
    expect((await one<{ s: { monthly_cap: number | null } }>({ userId: owner }, "select public.directory_status($1) as s", [ws])).s.monthly_cap).toBeNull();
  });

  it("shows a company's people from the directory on its page", async () => {
    const company = (await one<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and domain = 'acme.com'", [ws])).id;
    const m = await one<{ m: { domain: string; total: number; people: { full_name: string; email_masked: string }[] } }>(
      { userId: viewer },
      "select public.directory_company_matches($1, $2) as m",
      [ws, company],
    );
    // Ann, Bob and Cat may be seen (Fay is blocked); Ann, Bob and Cat are all in the leads already.
    expect(m.m).toEqual({ domain: "acme.com", total: 3, people: [] });
    await expect(q({ userId: outsider }, "select public.directory_company_matches($1, $2)", [ws, company])).rejects.toThrow(/Workspace not found/);
  });
});

describe("staff", () => {
  it("only staff manage datasets", async () => {
    for (const sql of [
      "select public.admin_directory_overview()",
      "select public.admin_directory_create_dataset('x', null, null, 'x.csv', 10)",
      `select public.admin_directory_start_import('${dsA}', '{"0":"email"}')`,
      `select public.admin_directory_start_enrich('${dsA}')`,
      "select public.admin_directory_stop_job(gen_random_uuid())",
      `select public.admin_directory_delete_dataset('${dsA}')`,
      "select public.admin_directory_erase('ann@acme.com')",
    ]) {
      await expect(q({ userId: owner }, sql), sql).rejects.toThrow(/Only Climbos staff|Only platform owners/);
    }
    await expect(q({ userId: support }, `select public.admin_directory_delete_dataset('${dsA}')`)).rejects.toThrow(/Only platform owners/);
  });

  it("checks uploads: CSV only, at most 250 MB, and the import waits for the file", async () => {
    await expect(q({ userId: staff }, "select public.admin_directory_create_dataset('x', null, null, 'x.xlsx', 10)")).rejects.toThrow(/CSV/);
    await expect(q({ userId: staff }, "select public.admin_directory_create_dataset('x', null, null, 'x.csv', 262144001)")).rejects.toThrow(/250 MB/);
    const d = await dataset("Waiting");
    expect(d.path).toBe(`datasets/${d.id}/people.csv`);
    await expect(q({ userId: support }, "select public.admin_directory_start_import($1, '{\"0\":\"email\"}')", [d.id])).rejects.toThrow(/finished uploading/);
  });

  it("lets staff upload only to a waiting dataset's own path", async () => {
    const d = await dataset("Upload");
    const put = (who: string, name: string) => q({ userId: who }, "insert into storage.objects (bucket_id, name) values ('directory-imports', $1)", [name]);
    await expect(put(owner, d.path)).rejects.toThrow(/row-level security/);
    await expect(put(staff, `datasets/${d.id}/other.csv`)).rejects.toThrow(/row-level security/);
    await put(support, d.path);
    expect(await q({ userId: owner }, "select name from storage.objects where bucket_id = 'directory-imports'")).toEqual([]);
    expect((await q({ userId: staff }, "select name from storage.objects where bucket_id = 'directory-imports'")).length).toBe(1);

    await expect(q({ userId: staff }, "select public.admin_directory_start_import($1, '{\"0\":\"full_name\"}')", [d.id])).rejects.toThrow(/Email or LinkedIn/);
    await expect(q({ userId: staff }, "select public.admin_directory_start_import($1, '{\"0\":\"email\", \"1\":\"email\"}')", [d.id])).rejects.toThrow(/one column only/);
    await expect(q({ userId: staff }, "select public.admin_directory_start_import($1, '{\"0\":\"password\"}')", [d.id])).rejects.toThrow(/not valid/);
    const job = (await one<{ j: string }>({ userId: staff }, "select public.admin_directory_start_import($1, '{\"0\":\"email\",\"1\":\"full_name\"}', '[\"Email\",\"Name\"]', false) as j", [d.id])).j;
    expect(await one(svc, "select kind, status, dataset_id from public.directory_jobs where id = $1", [job])).toEqual({ kind: "directory_import", status: "queued", dataset_id: d.id });
    expect(await one(svc, "select status, keep_blocked, headers from public.directory_datasets where id = $1", [d.id])).toEqual({ status: "importing", keep_blocked: false, headers: ["Email", "Name"] });
    // The dataset's upload is closed now.
    await expect(put(staff, d.path)).rejects.toThrow(/duplicate key|row-level security/);
    await expect(q({ userId: staff }, "select public.admin_directory_start_import($1, '{\"0\":\"email\"}')", [d.id])).rejects.toThrow(/already imported or importing/);
    await q({ userId: staff }, "select public.admin_directory_stop_job($1)", [job]);
    expect(await one(svc, "select d.status, j.status as job, j.error from public.directory_datasets d join public.directory_jobs j on j.dataset_id = d.id where d.id = $1", [d.id])).toEqual({
      status: "failed", job: "failed", error: "Stopped by staff.",
    });
  });

  it("shows datasets, totals and sizes", async () => {
    const o = (await one<{ o: Record<string, any> }>({ userId: support }, "select public.admin_directory_overview() as o")).o;
    expect(o.datasets.map((d: { name: string }) => d.name)).toContain("Dataset A");
    expect(o.totals.people).toBeGreaterThan(5);
    expect(o.totals.blocked).toBeGreaterThan(0);
    expect(o.reveals.all_time).toBeGreaterThan(0);
    expect(o.settings).toEqual({ enabled: true, monthly_cap: null });
    expect(o.size_bytes.total).toBeGreaterThan(0);
  });

  it("erases a person everywhere and keeps them out of later imports", async () => {
    // Jo was added to the shop's leads under the monthly cap above.
    const r = await one<{ r: { removed: number } }>({ userId: support }, "select public.admin_directory_erase(' Jo@Jolt.com ') as r");
    expect(r.r.removed).toBe(1);
    expect(await personId("jo@jolt.com")).toBeUndefined();
    expect(await q(svc, "select value from public.outreach_platform_suppressions where value = 'jo@jolt.com'")).toEqual([{ value: "jo@jolt.com" }]);
    expect(await importRows(dsB, [{ email: "jo@jolt.com", full_name: "Jo again" }])).toMatchObject({ inserted: 0, suppressed: 1 });
    const audit = await q<{ target_id: string }>(svc, "select target_id from public.audit_log where action = 'admin.directory_person_erased'");
    expect(audit).toEqual([{ target_id: `sha256:${createHash("sha256").update("jo@jolt.com").digest("hex")}` }]);
    // The reveal record stays, without the person; the customer's own contact stays theirs.
    expect((await q(svc, "select 1 from public.directory_reveals where person_id is null")).length).toBe(1);
    expect((await q(svc, "select 1 from public.contacts where email = 'jo@jolt.com'")).length).toBe(1);
  });

  it("deletes a dataset: people only in it go, people also in others stay", async () => {
    const r = await one<{ r: { people_removed: number; people_kept: number } }>({ userId: staff }, "select public.admin_directory_delete_dataset($1) as r", [dsB]);
    // Kim was only in B; Ann, Dan and Hal were in A too.
    expect(r.r).toEqual({ file_path: expect.stringMatching(/^datasets\//), people_removed: 1, people_kept: 3 });
    expect(await personId("kim@kite.com")).toBeUndefined();
    expect(await one(svc, "select dataset_ids from public.directory_people where email = 'ann@acme.com'")).toEqual({ dataset_ids: [dsA] });
    expect(await q(svc, "select 1 from public.directory_datasets where id = $1", [dsB])).toEqual([]);
    expect(await q(svc, "select 1 from public.audit_log where action = 'admin.directory_dataset_deleted'")).toHaveLength(1);
  });

  it("queues one enrichment at a time", async () => {
    const job = (await one<{ j: string }>({ userId: staff }, "select public.admin_directory_start_enrich(null, 50, 5) as j")).j;
    expect(await one(svc, "select kind, payload from public.directory_jobs where id = $1", [job])).toEqual({
      kind: "directory_enrich", payload: { max_people: 50, linkedin_budget: 5, recheck: false },
    });
    await expect(q({ userId: staff }, "select public.admin_directory_start_enrich()")).rejects.toThrow(/already running/);
    await expect(q({ userId: staff }, "select public.admin_directory_start_enrich(null, 0)")).rejects.toThrow(/between 1 and/);
    await q({ userId: staff }, "select public.admin_directory_stop_job($1)", [job]);
  });
});
