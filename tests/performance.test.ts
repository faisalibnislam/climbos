// Set-based imports, score writes, the sidebar call, grouped counts, the
// facts window and the new job kinds (supabase/migrations/20261129330000_performance.sql).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string; // A Member now (viewers became Members, 20261201060000).
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const one = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0]!);
const all = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const svc = (sql: string, args: unknown[] = []) => all({ role: "service_role" }, sql, args);

const newWorkspace = (userId: string, slug: string) =>
  one<{ id: string }>({ userId }, "select public.create_workspace($1, $1) as id", [slug]).then((r) => r.id);

type ImportResult = {
  added: number;
  with_consent: number;
  consent_dropped: number;
  free_mail_consumers: number;
  skipped: { line: number; reason: string }[];
};
const ATTESTATION = "I have permission to contact everyone in this file.";
type ImportExtra = { contactKind?: string; attested?: boolean; attestationText?: string | null; preSkipped?: unknown[]; workspace?: string };
const importLeads = (userId: string, kind: string, rows: unknown[], extra: ImportExtra = {}) =>
  one<{ r: ImportResult }>(
    { userId },
    "select public.import_leads($1, $2, $3::jsonb, $4, $5, 'leads.csv', '{\"0\":\"name\"}'::jsonb, null, $6::jsonb, $7) as r",
    [
      extra.workspace ?? ws, kind, JSON.stringify(rows), extra.contactKind ?? "business", extra.attested ?? false,
      JSON.stringify(extra.preSkipped ?? []),
      extra.attestationText !== undefined ? extra.attestationText : extra.attested ? ATTESTATION : null,
    ],
  ).then((x) => x.r);
/** The lead_imports row a contact came from. */
const importOf = (email: string) =>
  one<{ id: string; attested: boolean; attested_by: string | null; attested_at: string | null; attestation_text: string | null; rows_with_consent: number; rows_consent_dropped: number; rows_free_mail: number }>(
    { userId: owner },
    `select i.id, i.attested, i.attested_by, i.attested_at, i.attestation_text, i.rows_with_consent, i.rows_consent_dropped, i.rows_free_mail
     from public.lead_imports i join public.contacts c on (c.source ->> 'import_id')::uuid = i.id where c.email = $1`,
    [email],
  );

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  // Not on the team: sees and changes nothing.
  outsider = await createUser(db, "x@example.com");
  ws = await newWorkspace(owner, "acme");
  await joinTeam(db, rival, "admin");
  rivalWs = await newWorkspace(rival, "rival");
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
});

describe("import_leads", () => {
  it("imports companies in one call, skipping ones already saved and repeats in the file", async () => {
    await svc("insert into public.companies (workspace_id, name, domain) values ($1, 'Old Smile', 'smile.co.uk')", [ws]);
    const r = await importLeads(editor, "companies", [
      { name: "Smile Dental", domain: "smile.co.uk", website: "https://smile.co.uk" },
      { name: "Bright", domain: "bright.com", email: "HI@Bright.com", city: "Leeds" },
      { name: "Bright again", domain: "bright.com" },
      { name: "No domain café" },
      { name: "  " },
    ], { preSkipped: [{ line: 7, reason: "No company name or website." }] });
    expect(r.added).toBe(2);
    expect(r.skipped.map((s) => s.reason)).toEqual([
      "Smile Dental: already in your leads.",
      "Bright again: listed twice in this file.",
      "A row has no company name.",
    ]);
    const bright = await one<{ email: string; city: string; source: { kind: string; filename: string }; created_by: string }>(
      { userId: viewer },
      "select email, city, source, created_by from public.companies where workspace_id = $1 and domain = 'bright.com'",
      [ws],
    );
    expect(bright).toMatchObject({ email: "hi@bright.com", city: "Leeds", source: { kind: "csv", filename: "leads.csv" }, created_by: editor });
    const record = await one<{ rows_total: number; rows_added: number; rows_skipped: number; skipped: unknown[]; created_by: string }>(
      { userId: owner },
      "select rows_total, rows_added, rows_skipped, skipped, created_by from public.lead_imports where workspace_id = $1 and kind = 'companies'",
      [ws],
    );
    expect(record).toMatchObject({ rows_total: 6, rows_added: 2, rows_skipped: 4, created_by: editor });
    expect(record.skipped[0]).toEqual({ line: 7, reason: "No company name or website." });
  });

  it("imports people, finds or creates each company once, and keeps consent to what the file states", async () => {
    const before = Number((await one<{ n: number }>({ role: "service_role" }, "select count(*)::int as n from public.companies where workspace_id = $1", [ws])).n);
    await svc("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Known', 'Known@Example.com')", [ws]);
    const r = await importLeads(editor, "people", [
      { full_name: "Ann", email: "ann@smile.co.uk", company: "Smile", company_domain: "smile.co.uk", consent: "opted_in", consent_source: "Signup form" },
      { full_name: "Bob", email: "bob@newco.io", company: "NewCo", company_domain: "newco.io", consent: "none" },
      { full_name: "Cat", email: "cat@newco.io", company: "NewCo", company_domain: "newco.io", consent: "customer" },
      { full_name: "Dan", email: null, company: "Corner Shop", company_domain: null, consent: "made-up" },
      { full_name: "Eve", email: "eve@shop.com", company: "corner shop", company_domain: null, linkedin_url: "https://evil.example/in/x" },
      { full_name: "Known again", email: "known@example.com" },
      { full_name: "Ann twice", email: "ANN@smile.co.uk" },
    ], { attested: true });
    expect(r.added).toBe(5);
    expect(r.with_consent).toBe(2);
    expect(r.consent_dropped).toBe(0);
    expect(r.skipped.map((s) => s.reason)).toEqual(["known@example.com: already in your leads.", "ann@smile.co.uk: listed twice in this file."]);

    // NewCo and Corner Shop are new (once each); Smile already existed.
    const after = Number((await one<{ n: number }>({ role: "service_role" }, "select count(*)::int as n from public.companies where workspace_id = $1", [ws])).n);
    expect(after - before).toBe(2);
    const people = await all<{ full_name: string; company: string | null; consent: string; consent_source: string | null; has_consent_at: boolean; kind: string; linkedin_url: string | null }>(
      { userId: viewer },
      `select p.full_name, c.name as company, p.consent, p.consent_source, p.consent_at is not null as has_consent_at, p.kind, p.linkedin_url
       from public.contacts p left join public.companies c on c.id = p.company_id
       where p.workspace_id = $1 and p.source ->> 'kind' = 'csv' order by p.full_name`,
      [ws],
    );
    expect(people).toEqual([
      { full_name: "Ann", company: "Old Smile", consent: "opted_in", consent_source: "Signup form", has_consent_at: true, kind: "business", linkedin_url: null },
      { full_name: "Bob", company: "NewCo", consent: "none", consent_source: null, has_consent_at: false, kind: "business", linkedin_url: null },
      { full_name: "Cat", company: "NewCo", consent: "customer", consent_source: "CSV import: leads.csv", has_consent_at: true, kind: "business", linkedin_url: null },
      { full_name: "Dan", company: "Corner Shop", consent: "none", consent_source: null, has_consent_at: false, kind: "business", linkedin_url: null },
      { full_name: "Eve", company: "Corner Shop", consent: "none", consent_source: null, has_consent_at: false, kind: "business", linkedin_url: null },
    ]);
  });

  it("needs the attestation for consumers and an editor's role, and stays in the caller's workspace", async () => {
    await expect(importLeads(editor, "people", [{ full_name: "Zed", email: "zed@home.net", consent: "opted_in" }], { contactKind: "consumer" })).rejects.toThrow(/agreed to hear from you/);
    const ok = await importLeads(editor, "people", [{ full_name: "Zed", email: "zed@home.net", consent: "opted_in" }], { contactKind: "consumer", attested: true });
    expect(ok.added).toBe(1);
    expect((await one<{ kind: string }>({ userId: owner }, "select kind from public.contacts where email = 'zed@home.net'")).kind).toBe("consumer");
    await expect(importLeads(outsider, "companies", [{ name: "Nope" }])).rejects.toThrow(/Only people on the team can change leads/);
    await expect(importLeads(outsider, "companies", [{ name: "Theirs" }], { workspace: rivalWs })).rejects.toThrow(/Only people on the team can change leads/);
    await expect(importLeads(owner, "companies", Array.from({ length: 5001 }, (_, i) => ({ name: `C${i}` })))).rejects.toThrow(/at most 5,000/);
    // Ticked without the wording doesn't count.
    await expect(
      importLeads(editor, "people", [{ full_name: "Yan", email: "yan@home.net" }], { contactKind: "consumer", attested: true, attestationText: "  " }),
    ).rejects.toThrow(/agreed to hear from you/);
  });

  it("stores the attestation with the import and names the import in the consent evidence", async () => {
    const r = await importLeads(editor, "people", [
      { full_name: "Gail", email: "gail@attest.example", company: "Attest", company_domain: "attest.example", consent: "opted_in", consent_source: "Webinar sign-up" },
      { full_name: "Hal", email: "hal@attest.example", company: "Attest", company_domain: "attest.example" },
    ], { attested: true, attestationText: `  ${ATTESTATION}  ` });
    expect(r).toMatchObject({ added: 2, with_consent: 1, consent_dropped: 0 });
    const rec = await importOf("gail@attest.example");
    expect(rec).toMatchObject({ attested: true, attested_by: editor, attestation_text: ATTESTATION, rows_with_consent: 1, rows_consent_dropped: 0 });
    expect(rec.attested_at).not.toBeNull();
    const evidence = await all<{ source: string; basis: string; evidence: { import_id: string; stated_source: string; source: string } }>(
      { userId: viewer },
      "select k.source, k.basis, k.evidence from public.contact_consents k join public.contacts c on c.id = k.contact_id where c.email in ('gail@attest.example', 'hal@attest.example')",
    );
    expect(evidence).toEqual([
      { source: `csv_import:${rec.id}`, basis: "opted_in", evidence: expect.objectContaining({ import_id: rec.id, stated_source: "Webinar sign-up", source: "csv" }) },
    ]);
    expect((await one<{ consent_source: string }>({ userId: viewer }, "select consent_source from public.contacts where email = 'gail@attest.example'")).consent_source).toBe("Webinar sign-up");

    // Without the attestation the record says so, and a direct insert can't attest for someone else.
    await importLeads(editor, "people", [{ full_name: "Ivy", email: "ivy@attest.example" }]);
    expect(await importOf("ivy@attest.example")).toMatchObject({ attested: false, attested_by: null, attested_at: null, attestation_text: null });
    const forged = await one<{ attested_by: string; fresh: boolean }>(
      { userId: editor },
      "insert into public.lead_imports (workspace_id, kind, attested, attested_by, attested_at, attestation_text) values ($1, 'people', true, $2, '2020-01-01', $3) returning attested_by, attested_at > now() - interval '1 minute' as fresh",
      [ws, owner, ATTESTATION],
    );
    expect(forged).toEqual({ attested_by: editor, fresh: true });
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("insert into public.lead_imports (workspace_id, kind, attested) values ($1, 'people', true)", [ws])),
    ).rejects.toThrow(/lead_imports_attestation_check/);
  });

  it("keeps no consent a file states without the attestation, for business contacts too, and counts them", async () => {
    const r = await importLeads(editor, "people", [
      { full_name: "Jo", email: "jo@noattest.example", company: "NoAttest", company_domain: "noattest.example", consent: "opted_in", consent_source: "Trade show" },
      { full_name: "Kim", email: null, company: "NoAttest", company_domain: "noattest.example", consent: "customer" },
      { full_name: "Lee", email: "lee@noattest.example", company: "NoAttest", company_domain: "noattest.example", consent: "none" },
      { full_name: "Jo again", email: "jo@noattest.example", consent: "opted_in" },
    ]);
    expect(r).toMatchObject({ added: 3, with_consent: 0, consent_dropped: 2 });
    const people = await all<{ full_name: string; consent: string; consent_source: string | null; consent_at: string | null; marketing_channels: string[] | null }>(
      { userId: viewer },
      "select full_name, consent, consent_source, consent_at, marketing_channels from public.contacts where full_name in ('Jo', 'Kim', 'Lee') order by full_name",
    );
    expect(people).toEqual([
      { full_name: "Jo", consent: "none", consent_source: null, consent_at: null, marketing_channels: null },
      { full_name: "Kim", consent: "none", consent_source: null, consent_at: null, marketing_channels: null },
      { full_name: "Lee", consent: "none", consent_source: null, consent_at: null, marketing_channels: null },
    ]);
    expect(
      await all({ userId: viewer }, "select k.id from public.contact_consents k join public.contacts c on c.id = k.contact_id where c.full_name in ('Jo', 'Kim', 'Lee')"),
    ).toEqual([]);
    expect(await importOf("jo@noattest.example")).toMatchObject({ attested: false, rows_with_consent: 0, rows_consent_dropped: 2 });
  });

  it("imports people with a free-mail address as consumers, and counts them", async () => {
    const r = await importLeads(editor, "people", [
      { full_name: "Mo", email: "mo.free@gmail.com", consent: "opted_in" },
      { full_name: "Nia", email: "Nia.Free@Outlook.com" },
      { full_name: "Oz", email: "oz@freework.example", company: "FreeWork", company_domain: "freework.example" },
    ], { attested: true });
    expect(r).toMatchObject({ added: 3, with_consent: 1, free_mail_consumers: 2 });
    const kinds = await all<{ email: string; kind: string; consent: string }>(
      { userId: viewer },
      "select email, kind, consent from public.contacts where email in ('mo.free@gmail.com', 'nia.free@outlook.com', 'oz@freework.example') order by email",
    );
    expect(kinds).toEqual([
      { email: "mo.free@gmail.com", kind: "consumer", consent: "opted_in" },
      { email: "nia.free@outlook.com", kind: "consumer", consent: "none" },
      { email: "oz@freework.example", kind: "business", consent: "none" },
    ]);
    expect(await importOf("oz@freework.example")).toMatchObject({ rows_free_mail: 2 });
    // A consumer import changes nothing to count.
    const consumers = await importLeads(editor, "people", [{ full_name: "Pip", email: "pip.free@yahoo.com" }], { contactKind: "consumer", attested: true });
    expect(consumers).toMatchObject({ added: 1, free_mail_consumers: 0 });
  });

  it("keeps the stored skip list inside the column limit", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ name: `Dup ${"x".repeat(150)} ${i}`, domain: "dup.example.com" }));
    const r = await importLeads(owner, "companies", rows);
    expect(r.added).toBe(1);
    expect(r.skipped).toHaveLength(299);
    const rec = await one<{ n: number; bytes: number; skipped_total: number }>(
      { userId: owner },
      "select jsonb_array_length(skipped) as n, octet_length(skipped::text) as bytes, rows_skipped as skipped_total from public.lead_imports where rows_added = 1 and rows_total = 300",
    );
    expect(rec.bytes).toBeLessThanOrEqual(20000);
    expect(rec.n).toBeGreaterThan(50);
    expect(rec.skipped_total).toBe(299);
  });

  it("runs a waiting batch once, as its uploader only", async () => {
    const batch = (
      await one<{ id: string }>(
        { userId: editor },
        "insert into public.lead_import_batches (workspace_id, kind, data, rows_total) values ($1, 'companies', $2::jsonb, 1) returning id",
        [ws, JSON.stringify([{ name: "Batched", domain: "batched.example" }])],
      )
    ).id;
    expect(await all({ userId: owner }, "select id from public.lead_import_batches")).toHaveLength(0);
    await expect(one({ userId: owner }, "select public.import_lead_batch($1, $2)", [ws, batch])).rejects.toThrow(/already run/);
    await expect(one({ userId: rival }, "select public.import_lead_batch($1, $2)", [rivalWs, batch])).rejects.toThrow(/already run/);
    const r = await one<{ r: ImportResult }>({ userId: editor }, "select public.import_lead_batch($1, $2) as r", [ws, batch]);
    expect(r.r.added).toBe(1);
    await expect(one({ userId: editor }, "select public.import_lead_batch($1, $2)", [ws, batch])).rejects.toThrow(/already run/);
    await expect(
      one({ userId: outsider }, "insert into public.lead_import_batches (workspace_id, kind, data) values ($1, 'companies', '[]') returning id", [ws]),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("apply_fit_scores", () => {
  it("writes many scores in one statement, only in the caller's workspace", async () => {
    const [a, b] = await svc("insert into public.companies (workspace_id, name) values ($1, 'A'), ($1, 'B') returning id", [ws]) as { id: string }[];
    const [theirs] = await svc("insert into public.companies (workspace_id, name) values ($1, 'T') returning id", [rivalWs]) as { id: string }[];
    const n = await one<{ n: number }>({ userId: editor }, "select public.apply_fit_scores($1, $2::jsonb) as n", [
      ws,
      JSON.stringify([{ id: a!.id, score: 80, reasons: ["Website"] }, { id: b!.id, score: 140, reasons: null }, { id: theirs!.id, score: 5, reasons: [] }]),
    ]);
    expect(n.n).toBe(2);
    const rows = await svc("select name, fit_score, score_reasons, scored_at is not null as scored from public.companies where id = any($1::uuid[]) order by name", [[a!.id, b!.id, theirs!.id]]);
    expect(rows).toEqual([
      { name: "A", fit_score: 80, score_reasons: ["Website"], scored: true },
      { name: "B", fit_score: 100, score_reasons: [], scored: true },
      { name: "T", fit_score: null, score_reasons: [], scored: false },
    ]);
    expect((await one<{ n: number }>({ userId: outsider }, "select public.apply_fit_scores($1, $2::jsonb) as n", [ws, JSON.stringify([{ id: a!.id, score: 1 }])])).n).toBe(0);
  });
});

describe("shell_context", () => {
  it("returns the caller's notifications and unread count in the workspace, plus admin flags", async () => {
    await svc(
      `insert into public.notifications (workspace_id, user_id, kind, title, read_at, created_at) values
       ($1, $2, 'test', 'Old read', now(), now() - interval '2 days'),
       ($1, $2, 'test', 'New', null, now()),
       ($1, $3, 'test', 'For someone else', null, now()),
       ($4, $5, 'test', 'Other workspace', null, now())`,
      [ws, editor, owner, rivalWs, rival],
    );
    const ctx = (await one<{ c: { admin_role: string | null; can_claim_admin: boolean; notifications: { title: string }[]; unread: number } }>(
      { userId: editor },
      "select public.shell_context('acme') as c",
    )).c;
    expect(ctx.admin_role).toBeNull();
    expect(ctx.can_claim_admin).toBe(false);
    expect(ctx.notifications.map((n) => n.title)).toEqual(["New", "Old read"]);
    expect(ctx.unread).toBe(1);
    const theirs = (await one<{ c: { notifications: unknown[]; unread: number } }>({ userId: outsider }, "select public.shell_context('acme') as c")).c;
    expect(theirs).toMatchObject({ notifications: [], unread: 0 });
  });
});

describe("grouped counts", () => {
  it("counts journey enrollments per journey", async () => {
    const [j] = await svc("insert into public.journeys (workspace_id, name, kind, postal_address, created_by) values ($1, 'Welcome', 'welcome', '1 High St', $2) returning id", [ws, owner]) as { id: string }[];
    const contacts = await svc("insert into public.contacts (workspace_id, full_name) select $1, 'P' || g from generate_series(1, 3) g returning id", [ws]) as { id: string }[];
    await svc(
      "insert into public.journey_enrollments (workspace_id, journey_id, contact_id, state) select $1, $2, c, s from unnest($3::uuid[], $4::text[]) as t(c, s)",
      [ws, j!.id, contacts.map((c) => c.id), ["active", "active", "completed"]],
    );
    expect(await all({ userId: viewer }, "select * from public.journey_enrollment_counts($1)", [ws])).toEqual([{ journey_id: j!.id, active: 2, total: 3 }]);
    expect(await all({ userId: outsider }, "select * from public.journey_enrollment_counts($1)", [ws])).toEqual([]);
  });

  it("counts people, emailed and replied for the newest outreach batches", async () => {
    const [old, recent] = await svc(
      "insert into public.outreach_batches (workspace_id, name, created_at) values ($1, 'Old', now() - interval '2 days'), ($1, 'Recent', now()) returning id",
      [ws],
    ) as { id: string }[];
    const people = await svc("insert into public.contacts (workspace_id, full_name, email) select $1, 'O' || g, 'o' || g || '@out.example' from generate_series(1, 4) g returning id, email", [ws]) as { id: string; email: string }[];
    const statuses = ["queued", "emailed", "replied", "skipped"];
    for (const [i, p] of people.entries()) {
      await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, status) values ($1, $2, $3, $4, $5)", [ws, recent!.id, p.id, p.email, statuses[i]]);
    }
    await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, status) values ($1, $2, $3, $4, 'emailed')", [ws, old!.id, people[0]!.id, people[0]!.email]);
    const counts = await all<{ batch_id: string; people: number; emailed: number; replied: number }>({ userId: viewer }, "select * from public.outreach_batch_counts($1) order by people", [ws]);
    expect(counts).toEqual([
      { batch_id: old!.id, people: 1, emailed: 1, replied: 0 },
      { batch_id: recent!.id, people: 4, emailed: 2, replied: 1 },
    ]);
    expect(await all({ userId: viewer }, "select * from public.outreach_batch_counts($1, 1)", [ws])).toHaveLength(1);
    expect(await all({ userId: outsider }, "select * from public.outreach_batch_counts($1)", [ws])).toEqual([]);
  });

  it("lists landing pages with has_changes, views and responses without the documents", async () => {
    const [live, changed] = await svc(
      "insert into public.landing_pages (workspace_id, slug, title, data) values ($1, 'live', 'Live', $2), ($1, 'changed', 'Changed', $2), ($1, 'draft', 'Draft', $2) returning id",
      [ws, JSON.stringify({ root: { props: { title: "Offer" } }, content: [{ type: "Hero", props: { id: "Hero-1", headline: "Hi" } }] })],
    ) as { id: string }[];
    for (const id of [live!.id, changed!.id]) {
      const appr = await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [id]);
      await one({ userId: owner }, "select public.decide_approval($1, true)", [appr.id]);
    }
    await svc("update public.landing_pages set title = 'Changed again' where id = $1", [changed!.id]);
    await svc("insert into public.page_views (page_id, workspace_id, day, views) values ($1, $2, current_date, 5), ($1, $2, current_date - 1, 2), ($1, $2, current_date - 60, 100)", [live!.id, ws]);
    const rows = await all<{ slug: string; status: string; has_changes: boolean; views: number; responses: number }>(
      { userId: viewer },
      "select slug, status, has_changes, views, responses from public.landing_pages_overview($1, current_date - 30) order by slug",
      [ws],
    );
    expect(rows).toEqual([
      { slug: "changed", status: "published", has_changes: true, views: 0, responses: 0 },
      { slug: "draft", status: "draft", has_changes: false, views: 0, responses: 0 },
      { slug: "live", status: "published", has_changes: false, views: 7, responses: 0 },
    ]);
    await svc("update public.landing_pages set data = jsonb_set(data, '{root,props}', '{\"title\":\"New\"}') where id = $1", [live!.id]);
    expect((await one<{ has_changes: boolean }>({ userId: viewer }, "select has_changes from public.landing_pages_overview($1, current_date) where id = $2", [ws, live!.id])).has_changes).toBe(true);
    expect(await all({ userId: outsider }, "select * from public.landing_pages_overview($1, current_date)", [ws])).toEqual([]);
  });
});

describe("fact_totals", () => {
  it("returns the window's totals, plus longer history for the metrics asked for", async () => {
    await svc(
      `insert into public.daily_facts (workspace_id, date, metric, dimension, value, source) values
       ($1, '2026-11-01', 'revenue', '', 100, 'shopify'),
       ($1, '2026-11-01', 'revenue', 'web', 60, 'shopify'),
       ($1, '2026-11-02', 'sessions', '', 40, 'google'),
       ($1, '2026-06-01', 'revenue', '', 10, 'shopify'),
       ($1, '2026-06-01', 'sessions', '', 999, 'google'),
       ($1, '2026-12-01', 'revenue', '', 5, 'shopify'),
       ($2, '2026-11-01', 'revenue', '', 7, 'stripe')`,
      [ws, rivalWs],
    );
    const short = (await one<{ f: unknown[] }>({ userId: viewer }, "select public.fact_totals($1, '2026-10-01', '2026-11-30') as f", [ws])).f;
    expect(short).toEqual([
      ["2026-11-01", "revenue", "", "shopify", 100],
      ["2026-11-02", "sessions", "", "google", 40],
    ]);
    const long = (await one<{ f: unknown[] }>(
      { userId: viewer },
      "select public.fact_totals($1, '2026-10-01', '2026-11-30', '2026-01-01', array['revenue']) as f",
      [ws],
    )).f;
    expect(long).toEqual([
      ["2026-06-01", "revenue", "", "shopify", 10],
      ["2026-11-01", "revenue", "", "shopify", 100],
      ["2026-11-02", "sessions", "", "google", 40],
    ]);
    const dims = (await one<{ f: unknown[] }>({ userId: viewer }, "select public.fact_totals($1, '2026-11-01', '2026-11-01', null, null, true) as f", [ws])).f;
    expect(dims).toHaveLength(2);
    expect((await one<{ f: unknown[] }>({ userId: outsider }, "select public.fact_totals($1, '2026-01-01') as f", [ws])).f).toEqual([]);
  });
});

describe("helpers", () => {
  it("finds contacts by email whatever the case", async () => {
    const m = (await one<{ m: Record<string, string> }>({ userId: viewer }, "select public.contacts_by_email($1, array['KNOWN@example.com', 'nobody@x.com']) as m", [ws])).m;
    expect(Object.keys(m)).toEqual(["known@example.com"]);
    expect((await one<{ m: Record<string, string> }>({ userId: outsider }, "select public.contacts_by_email($1, array['known@example.com']) as m", [ws])).m).toEqual({});
  });

  it("adds picked companies in one statement, skipping saved domains and bad values", async () => {
    const n = await one<{ n: number }>({ userId: editor }, "select public.add_companies($1, $2::jsonb) as n", [
      ws,
      JSON.stringify([
        { name: "Bright again", domain: "bright.com" },
        { name: "Map shop", domain: "mapshop.example", lat: 53.8, lon: -1.5, source: { kind: "osm", id: "n1" } },
        { name: "Map shop twice", domain: "mapshop.example" },
        { name: "Bad domain", domain: "not a domain", lat: "north" },
        { name: "" },
      ]),
    ]);
    expect(n.n).toBe(2);
    const row = await one<{ lat: number; source: { kind: string } }>({ userId: viewer }, "select lat, source from public.companies where domain = 'mapshop.example'");
    expect(row).toEqual({ lat: 53.8, source: { kind: "osm", id: "n1" } });
    await expect(one({ userId: outsider }, "select public.add_companies($1, '[{\"name\":\"x\"}]'::jsonb)", [ws])).rejects.toThrow(/row-level security/);
  });

  it("lists the team (everyone works in every workspace) with their profiles", async () => {
    const people = await all<{ email: string }>({ userId: viewer }, "select email from public.workspace_member_profiles($1)", [ws]);
    expect(people.map((p) => p.email)).toEqual(["e@example.com", "o@example.com", "r@example.com", "v@example.com"]);
    expect(await all({ userId: outsider }, "select * from public.workspace_member_profiles($1)", [ws])).toEqual([]);
  });
});

describe("job kinds", () => {
  it("accepts the new kinds and keeps the old ones", async () => {
    for (const kind of ["leads_import", "rescore_companies", "commerce_sync", "livoform_import", "lead_search", "bulk_enrich"]) {
      const id = await one<{ id: string }>({ userId: editor }, "select public.enqueue_job($1, $2, '{}') as id", [ws, kind]);
      expect(id.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    await expect(one({ userId: editor }, "select public.enqueue_job($1, 'mine_bitcoin', '{}')", [ws])).rejects.toThrow(/Unknown kind/);
    await expect(svc("insert into public.job_requests (workspace_id, kind, requested_by) values ($1, 'mine_bitcoin', $2)", [ws, editor])).rejects.toThrow(/job_requests_kind_check/);
  });
});
