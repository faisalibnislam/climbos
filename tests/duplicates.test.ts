// Finding and merging duplicates (migration 20261130120000).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const id = async (who: Who, sql: string, params: unknown[] = []) => (await q<{ id: string }>(who, sql, params))[0].id;
const company = (fields: Record<string, unknown>, workspace = ws) => {
  const cols = Object.keys(fields);
  return id(
    svc,
    `insert into public.companies (workspace_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}) returning id`,
    [workspace, ...cols.map((c) => (typeof fields[c] === "object" && fields[c] !== null ? JSON.stringify(fields[c]) : fields[c]))],
  );
};
const contact = (fields: Record<string, unknown>, workspace = ws) => {
  const cols = Object.keys(fields);
  return id(
    svc,
    `insert into public.contacts (workspace_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}) returning id`,
    [workspace, ...cols.map((c) => (typeof fields[c] === "object" && fields[c] !== null && !(fields[c] instanceof Date) ? JSON.stringify(fields[c]) : fields[c]))],
  );
};
type Group = { members: string[]; reasons: string[]; confidence: string };
const groups = (who: Who, kind: "companies" | "contacts", workspace = ws) =>
  q<Group>(who, `select * from public.duplicate_${kind}($1)`, [workspace]);
const sameSet = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
const groupWith = (gs: Group[], ids: string[]) => gs.find((g) => sameSet(g.members, ids));
const together = (gs: Group[], a: string, b: string) => gs.some((g) => g.members.includes(a) && g.members.includes(b));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  const newWorkspace = (userId: string, slug: string) =>
    as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);
  ws = await newWorkspace(owner, "acme");
  rivalWs = await newWorkspace(rival, "rival");
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

describe("domain normalising", () => {
  it("stores one spelling of each domain, whichever way it's added", async () => {
    const [{ n }] = await q<{ n: number }>({ userId: owner }, "select public.add_companies($1, $2::jsonb) as n", [
      ws,
      JSON.stringify([{ name: "Norm Co", domain: "WWW.Norm.co.uk" }]),
    ]);
    expect(n).toBe(1);
    expect((await q<{ domain: string }>(svc, "select domain from public.companies where name = 'Norm Co'"))[0].domain).toBe("norm.co.uk");

    // The same business again, spelled differently: the unique domain index catches it.
    const again = await q<{ n: number }>({ userId: owner }, "select public.add_companies($1, $2::jsonb) as n", [
      ws,
      JSON.stringify([{ name: "Norm Company", domain: "norm.co.uk" }, { name: "Norm", domain: "www.norm.co.uk" }]),
    ]);
    expect(again[0].n).toBe(0);
    await expect(
      q({ userId: owner }, "insert into public.companies (workspace_id, name, domain) values ($1, 'Norm again', 'https://www.norm.co.uk/about')", [ws]),
    ).rejects.toThrow(/duplicate key/);
  });

  it("matches imported rows against saved companies after normalising", async () => {
    const [{ r }] = await q<{ r: { added: number; skipped: { reason: string }[] } }>(
      { userId: owner },
      "select public.import_leads($1, 'companies', $2::jsonb) as r",
      [ws, JSON.stringify([{ name: "Norm Co", domain: "www.norm.co.uk" }, { name: "Fresh Ltd", domain: "www.fresh-import.com" }])],
    );
    expect(r.added).toBe(1);
    expect(r.skipped.map((s) => s.reason)).toEqual(["Norm Co: already in your leads."]);
    expect((await q<{ domain: string }>(svc, "select domain from public.companies where name = 'Fresh Ltd'"))[0].domain).toBe("fresh-import.com");
  });

  it("normalises domains and keys in SQL", async () => {
    const [r] = await q<Record<string, string | null>>(
      svc,
      `select public.normalize_domain('https://www2.Shop.Acme.com:8080/path?x=1') as a, public.normalize_domain('not a domain') as b,
        public.domain_root('uk.acme.com') as c, public.domain_root('shop.acme.co.uk') as d, public.domain_root('joe.wixsite.com') as e,
        public.company_name_key('The Acme Co. Ltd') as f, public.phone_key('+44 (0)20 7946 0000') as g, public.phone_key('020 7946 0000') as h,
        public.phone_key('12345') as i`,
    );
    expect(r).toEqual({ a: "shop.acme.com", b: null, c: "acme.com", d: "acme.co.uk", e: "joe.wixsite.com", f: "acme", g: "079460000", h: "079460000", i: null });
  });
});

describe("finding duplicate companies", () => {
  let a: string, b: string, c: string, d: string, e: string, f: string, g: string, h: string, i: string, j: string;

  beforeAll(async () => {
    a = await company({ name: "Acme Plumbing Ltd", domain: "acmeplumbing.com", city: "Leeds" });
    b = await company({ name: "Acme Plumbing (UK)", domain: "uk.acmeplumbing.com" });
    c = await company({ name: "Bright Dental", phone: "+44 113 496 0123", city: "Leeds" });
    d = await company({ name: "Riverside Clinic", phone: "0113 496 0123", city: "Leeds" });
    e = await company({ name: "Corner Cafe", postcode: "LS1 1AA" });
    f = await company({ name: "Corner Cafe", postcode: "LS2 2BB" });
    g = await company({ name: "Smith & Sons Ltd" });
    h = await company({ name: "Smith and Sons", city: "York" });
    i = await company({ name: "Joe's Barbers", domain: "joe.wixsite.com" });
    j = await company({ name: "Jane's Barbers", domain: "jane.wixsite.com" });
    await company({ name: "Acme Plumbing Ltd", domain: "acmeplumbing.com" }, rivalWs);
  });

  it("groups by website, phone and similar name in the same place, with reasons", async () => {
    const gs = await groups({ userId: owner }, "companies");
    const web = groupWith(gs, [a, b]);
    expect(web?.reasons).toContain("Same website");
    expect(Number(web?.confidence)).toBeGreaterThanOrEqual(0.9);
    expect(groupWith(gs, [c, d])?.reasons).toEqual(["Same phone number"]);
    expect(groupWith(gs, [g, h])?.reasons).toEqual(["Same name"]);
  });

  it("keeps apart branches in different postcodes and different sites on a shared host", async () => {
    const gs = await groups({ userId: owner }, "companies");
    expect(together(gs, e, f)).toBe(false);
    expect(together(gs, i, j)).toBe(false);
  });

  it("only looks inside the workspace, and only for its members", async () => {
    const gs = await groups({ userId: viewer }, "companies");
    expect(gs.flatMap((x) => x.members)).toHaveLength(new Set(gs.flatMap((x) => x.members)).size);
    expect(groupWith(gs, [a, b])).toBeTruthy();
    expect((await groups({ userId: rival }, "companies", rivalWs)).length).toBe(0);
    await expect(groups({ userId: rival }, "companies")).rejects.toThrow(/Workspace not found/);
  });

  it("remembers 'not duplicates' so the group doesn't come back", async () => {
    await expect(q({ userId: viewer }, "select public.dismiss_duplicates($1, 'companies', $2::uuid[])", [ws, [c, d]])).rejects.toThrow(/owners and editors/);
    await expect(q({ userId: owner }, "select public.dismiss_duplicates($1, 'companies', $2::uuid[])", [ws, [c, i, "00000000-0000-0000-0000-000000000000"]])).rejects.toThrow(/aren't in this workspace/);
    const [{ n }] = await q<{ n: number }>({ userId: owner }, "select public.dismiss_duplicates($1, 'companies', $2::uuid[]) as n", [ws, [d, c]]);
    expect(n).toBe(1);
    const gs = await groups({ userId: owner }, "companies");
    expect(together(gs, c, d)).toBe(false);
    expect(groupWith(gs, [a, b])).toBeTruthy();
    // Saying it twice changes nothing.
    expect((await q<{ n: number }>({ userId: owner }, "select public.dismiss_duplicates($1, 'companies', $2::uuid[]) as n", [ws, [c, d]]))[0].n).toBe(0);
  });
});

describe("finding duplicate people", () => {
  it("groups by email, LinkedIn profile, and name at the same company", async () => {
    const co = await company({ name: "People Co" });
    const other = await company({ name: "Other People Co" });
    const e1 = await contact({ full_name: "Pat One", email: "pat@people.example" });
    const e2 = await contact({ full_name: "Patricia", email: " PAT@people.example" });
    const l1 = await contact({ full_name: "Jane Doe", linkedin_url: "https://www.linkedin.com/in/jane-doe" });
    const l2 = await contact({ full_name: "J. Doe", linkedin_url: "https://www.linkedin.com/in/Jane-Doe/?trk=x" });
    const n1 = await contact({ full_name: "Sam  Lee", company_id: co });
    const n2 = await contact({ first_name: "Sam", last_name: "Lee", company_id: co });
    const n3 = await contact({ full_name: "Sam Lee", company_id: other });
    const gs = await groups({ userId: owner }, "contacts");
    expect(groupWith(gs, [e1, e2])?.reasons).toEqual(["Same email"]);
    expect(groupWith(gs, [l1, l2])?.reasons).toEqual(["Same LinkedIn profile"]);
    expect(groupWith(gs, [n1, n2])?.reasons).toEqual(["Same name at the same company"]);
    expect(gs.some((g) => g.members.includes(n3))).toBe(false);

    await q({ userId: owner }, "select public.dismiss_duplicates($1, 'people', $2::uuid[])", [ws, [n1, n2]]);
    expect(together(await groups({ userId: owner }, "contacts"), n1, n2)).toBe(false);
  });
});

describe("merging companies", () => {
  let keep: string, o1: string, o2: string, list1: string, list2: string, person: string, deal: string;

  beforeAll(async () => {
    keep = await company({ name: "Merge Me", city: "Leeds", enrichment: { name: { source: "manual" } }, notes: "Met at the fair", tech: ["wordpress"] });
    o1 = await company({ name: "Merge Me Ltd", city: "York", phone: "0113 000 1111", domain: "merge-me.com", enrichment: { phone: { source: "website" }, name: { source: "osm" } }, notes: "Call after 2pm", tech: ["wordpress", "stripe"] });
    o2 = await company({ name: "Merge Me Limited", email: "hi@merge-me.com", fit_score: 70 });
    person = await contact({ full_name: "Mo Merge", company_id: o1 });
    deal = await id(svc, "insert into public.deals (workspace_id, title, company_id) values ($1, 'Big job', $2) returning id", [ws, o2]);
    await q(svc, "insert into public.activities (workspace_id, company_id, kind, title) values ($1, $2, 'note', 'Called them')", [ws, o1]);
    list1 = await id(svc, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Both', 'static') returning id", [ws]);
    list2 = await id(svc, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Others', 'static') returning id", [ws]);
    await q(svc, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $4), ($1, $3, $4)", [list1, keep, o1, ws]);
    await q(svc, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $4), ($1, $3, $4)", [list2, o1, o2, ws]);
    await q(svc, "insert into public.enrichment_runs (workspace_id, company_id) values ($1, $2)", [ws, o2]);
  });

  it("refuses viewers, other workspaces and mixed workspaces", async () => {
    await expect(q({ userId: viewer }, "select public.merge_companies($1, $2::uuid[])", [keep, [o1]])).rejects.toThrow(/owners and editors/);
    await expect(q({ userId: rival }, "select public.merge_companies($1, $2::uuid[])", [keep, [o1]])).rejects.toThrow(/not found/);
    const theirs = await company({ name: "Merge Me" }, rivalWs);
    await expect(q({ userId: owner }, "select public.merge_companies($1, $2::uuid[])", [keep, [o1, theirs]])).rejects.toThrow(/aren't all in this workspace/);
    await expect(q({ userId: rival }, "select public.merge_companies($1, $2::uuid[])", [theirs, [o1]])).rejects.toThrow(/aren't all in this workspace/);
    expect((await q(svc, "select 1 from public.companies where id = any ($1::uuid[])", [[keep, o1, o2]])).length).toBe(3);
  });

  it("moves everything to the keeper, fills its gaps and deletes the others", async () => {
    const [{ n }] = await q<{ n: number }>({ userId: owner }, "select public.merge_companies($1, $2::uuid[]) as n", [keep, [o1, o2, keep]]);
    expect(n).toBe(2);
    expect((await q(svc, "select 1 from public.companies where id = any ($1::uuid[])", [[o1, o2]])).length).toBe(0);

    const [k] = await q<Record<string, unknown>>(svc, "select * from public.companies where id = $1", [keep]);
    expect(k).toMatchObject({ name: "Merge Me", city: "Leeds", phone: "0113 000 1111", domain: "merge-me.com", email: "hi@merge-me.com", fit_score: 70 });
    expect(k.enrichment).toEqual({ name: { source: "manual" }, phone: { source: "website" } });
    expect(k.tech).toEqual(["wordpress", "stripe"]);
    expect(k.notes).toBe("Met at the fair\n\nCall after 2pm");
    // merge_companies lists the merged rows oldest first, ties broken by id; o1 and o2 are
    // created together, so their order is the random ids' order. Compare as a set.
    expect((k.source as { merged: { id: string }[] }).merged.map((m) => m.id).sort()).toEqual([o1, o2].sort());

    expect((await q<{ company_id: string }>(svc, "select company_id from public.contacts where id = $1", [person]))[0].company_id).toBe(keep);
    expect((await q<{ company_id: string }>(svc, "select company_id from public.deals where id = $1", [deal]))[0].company_id).toBe(keep);
    expect((await q(svc, "select 1 from public.enrichment_runs where company_id = $1", [keep])).length).toBe(1);
    const acts = await q<{ kind: string; title: string }>(svc, "select kind, title from public.activities where company_id = $1 order by id", [keep]);
    expect(acts).toEqual([{ kind: "note", title: "Called them" }, { kind: "merged", title: "Merged 2 duplicates into this company" }]);
    const members = await q<{ list_id: string; company_id: string }>(svc, "select list_id, company_id from public.lead_list_members where list_id = any ($1::uuid[]) order by list_id = $2 desc", [[list1, list2], list1]);
    expect(members).toEqual([{ list_id: list1, company_id: keep }, { list_id: list2, company_id: keep }]);
    const audit = await q<{ actor_id: string }>(svc, "select actor_id from public.audit_log where action = 'company.merged' and target_id = $1", [keep]);
    expect(audit).toEqual([{ actor_id: owner }]);
  });

  it("is safe to retry", async () => {
    const [{ n }] = await q<{ n: number }>({ userId: owner }, "select public.merge_companies($1, $2::uuid[]) as n", [keep, [o1, o2]]);
    expect(n).toBe(0);
    expect((await q(svc, "select 1 from public.activities where company_id = $1 and kind = 'merged'", [keep])).length).toBe(1);
  });
});

describe("merging people", () => {
  it("moves references, fills gaps, keeps the most conclusive email check and never raises consent", async () => {
    const co = await company({ name: "Consent Co" });
    const keep = await contact({ full_name: "Kim Keep", email: "kim@consent.example", email_status: "unverified", company_id: co });
    const o1 = await contact({
      full_name: "Kim K",
      email: "kim@consent.example ",
      email_status: "valid",
      email_checked_at: "2026-11-01T00:00:00Z",
      phone: "07700 900000",
      role: "Owner",
      linkedin_url: "https://www.linkedin.com/in/kim",
      consent: "legitimate_interest",
      consent_source: "Their website",
      enrichment: { phone: { source: "website" } },
    });
    const o2 = await contact({ full_name: "Kimberly", unsubscribed_at: "2026-10-01T00:00:00Z" });
    const deal = await id(svc, "insert into public.deals (workspace_id, title, contact_id) values ($1, 'Kim deal', $2) returning id", [ws, o2]);
    await q(svc, "insert into public.activities (workspace_id, contact_id, kind, title) values ($1, $2, 'note', 'Emailed Kim')", [ws, o1]);
    const journey = await id(svc, "insert into public.journeys (workspace_id, name) values ($1, 'Welcome') returning id", [ws]);
    await q(svc, "insert into public.journey_enrollments (workspace_id, journey_id, contact_id) values ($1, $2, $3), ($1, $2, $4)", [ws, journey, keep, o1]);
    const evidenceBefore = (await q(svc, "select 1 from public.contact_consents where contact_id = $1", [o1])).length;
    expect(evidenceBefore).toBe(1);

    await expect(q({ userId: viewer }, "select public.merge_contacts($1, $2::uuid[])", [keep, [o1]])).rejects.toThrow(/owners and editors/);
    await expect(q({ userId: rival }, "select public.merge_contacts($1, $2::uuid[])", [keep, [o1]])).rejects.toThrow(/not found/);

    const [{ n }] = await q<{ n: number }>({ userId: owner }, "select public.merge_contacts($1, $2::uuid[]) as n", [keep, [o1, o2]]);
    expect(n).toBe(2);
    expect((await q(svc, "select 1 from public.contacts where id = any ($1::uuid[])", [[o1, o2]])).length).toBe(0);

    const [k] = await q<Record<string, unknown>>(svc, "select * from public.contacts where id = $1", [keep]);
    expect(k).toMatchObject({
      full_name: "Kim Keep",
      email: "kim@consent.example",
      email_status: "valid",
      phone: "07700 900000",
      role: "Owner",
      linkedin_url: "https://www.linkedin.com/in/kim",
      consent: "none",
      company_id: co,
    });
    expect(k.unsubscribed_at).not.toBeNull();
    expect(k.enrichment).toEqual({ phone: { source: "website" } });
    // The evidence moved with the person, but didn't change what the keeper may be sent.
    expect((await q(svc, "select 1 from public.contact_consents where contact_id = $1", [keep])).length).toBe(evidenceBefore);
    expect((await q<{ ok: boolean }>(svc, "select public.contact_marketing_ok($1, 'email') as ok", [keep]))[0].ok).toBe(false);
    expect((await q<{ contact_id: string }>(svc, "select contact_id from public.deals where id = $1", [deal]))[0].contact_id).toBe(keep);
    // One enrollment per journey survives, and it stops because someone unsubscribed.
    expect(await q(svc, "select state from public.journey_enrollments where journey_id = $1", [journey])).toEqual([{ state: "unsubscribed" }]);
    const acts = await q<{ kind: string }>(svc, "select kind from public.activities where contact_id = $1 order by id", [keep]);
    expect(acts.map((x) => x.kind)).toEqual(["note", "merged"]);
    expect((await q(svc, "select 1 from public.audit_log where action = 'contact.merged' and target_id = $1", [keep])).length).toBe(1);

    expect((await q<{ n: number }>({ userId: owner }, "select public.merge_contacts($1, $2::uuid[]) as n", [keep, [o1, o2]]))[0].n).toBe(0);
  });

  it("fills an empty email from the other person and keeps the keeper's consent", async () => {
    const keep = await contact({ full_name: "Lee Keep", consent: "customer", consent_source: "Paid invoice" });
    const other = await contact({ full_name: "Lee", email: "lee@fill.example", email_status: "risky" });
    await q({ userId: owner }, "select public.merge_contacts($1, $2::uuid[])", [keep, [other]]);
    const [k] = await q<Record<string, unknown>>(svc, "select email, email_status, consent from public.contacts where id = $1", [keep]);
    expect(k).toEqual({ email: "lee@fill.example", email_status: "risky", consent: "customer" });
  });
});
