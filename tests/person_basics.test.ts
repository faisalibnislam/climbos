// People basics (migration 20261226200000_person_basics): editing a person by hand, notes, Never contact and the
// duplicate check behind Add person.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let outsider: string;
let ws: string;
let company: string;
let otherCompany: string;
let ana: string;
let ben: string;

type Row = Record<string, unknown>;
const one = async (who: string, sql: string, params: unknown[] = []) =>
  as(db, { userId: who }, async (tx) => (await tx.query<Row>(sql, params)).rows[0]!);
const edit = (who: string, id: string, patch: Row) => one(who, "select public.update_person($1, $2::jsonb) as r", [id, JSON.stringify(patch)]).then((r) => r.r as { changed: string[] });
const person = (id: string) => one(owner, "select * from public.contacts where id = $1", [id]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  member = await createUser(db, "m@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  company = (await one(owner, "insert into public.companies (workspace_id, name, domain) values ($1, 'Smile Dental', 'smiledental.co.uk') returning id", [ws])).id as string;
  otherCompany = (await one(owner, "insert into public.companies (workspace_id, name) values ($1, 'Bright Smiles') returning id", [ws])).id as string;
  ana = (await one(
    owner,
    `insert into public.contacts (workspace_id, company_id, full_name, email, email_status, phone, role, enrichment)
     values ($1, $2, 'Ana Lee', 'ana@smiledental.co.uk', 'valid', '+441234', 'Manager',
       '{"email": {"source": "website", "url": "https://smiledental.co.uk/team"}, "phone": {"display": "01234", "valid": true}, "role": {"source": "directory"}}')
     returning id`,
    [ws, company],
  )).id as string;
  ben = (await one(owner, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Ben Ode', 'ben@bright.example') returning id", [ws])).id as string;
});

describe("update_person", () => {
  it("saves a hand edit, marks it manual and replaces the enrichment source", async () => {
    const r = await edit(member, ana, { role: "Practice owner", location: "Leeds" });
    expect(r.changed.sort()).toEqual(["location", "role"]);
    const p = await person(ana);
    expect(p.role).toBe("Practice owner");
    expect(p.location).toBe("Leeds");
    const enr = p.enrichment as Record<string, Record<string, unknown>>;
    expect(enr.role).toMatchObject({ source: "workspace", manual: true, by: member });
    // Untouched fields keep where they came from.
    expect(enr.email).toEqual({ source: "website", url: "https://smiledental.co.uk/team" });
  });

  it("starts a new email unverified and drops the old check", async () => {
    await edit(owner, ana, { email: " Ana.Lee@SmileDental.co.uk " });
    const p = await person(ana);
    expect(p.email).toBe("ana.lee@smiledental.co.uk");
    expect(p.email_status).toBe("unverified");
    expect((p.enrichment as Row).email).toMatchObject({ source: "workspace", manual: true });
  });

  it("keeps other emails and phones apart from the main ones, without repeats", async () => {
    await edit(owner, ana, { other_emails: ["ana@gmail.com", "ANA@gmail.com", "ana.lee@smiledental.co.uk", ""], phone: "+447700900123", other_phones: ["+441234", "+447700900123"] });
    const p = await person(ana);
    expect(p.other_emails).toEqual(["ana@gmail.com"]);
    expect(p.other_phones).toEqual(["+441234"]);
    expect((p.enrichment as Row).phone).toMatchObject({ source: "workspace", manual: true });
    expect(((p.enrichment as Row).phone as Row).display).toBeUndefined();
  });

  it("refuses bad values and another person's email, naming them", async () => {
    await expect(edit(owner, ana, { email: "not-an-email" })).rejects.toThrow(/doesn't look right/);
    await expect(edit(owner, ana, { other_emails: ["nope"] })).rejects.toThrow(/doesn't look like an email/);
    await expect(edit(owner, ana, { email: "ben@bright.example" })).rejects.toThrow(/Ben Ode already has that email/);
    await expect(edit(owner, ana, { kind: "consumer" })).rejects.toThrow(/can't be changed here/);
    await expect(edit(owner, ana, { linkedin_url: "https://example.com/ana" })).rejects.toThrow(/linkedin/);
  });

  it("moves a person to another company or to none", async () => {
    await edit(owner, ana, { company_id: otherCompany });
    expect((await person(ana)).company_id).toBe(otherCompany);
    await edit(owner, ana, { company_id: null });
    expect((await person(ana)).company_id).toBeNull();
    await edit(owner, ana, { company_id: company });
  });

  it("keeps outsiders out", async () => {
    await expect(edit(outsider, ana, { role: "Hacked" })).rejects.toThrow(/not found/);
  });

  it("logs one edited line per field while someone keeps typing", async () => {
    await edit(member, ben, { full_name: "Ben O", first_name: "Ben", last_name: "O" });
    await edit(member, ben, { full_name: "Ben Od", last_name: "Od" });
    await edit(member, ben, { full_name: "Ben Odell", last_name: "Odell" });
    const rows = await as(db, { userId: owner }, async (tx) => (await tx.query<Row>("select details from public.activities where contact_id = $1 and kind = 'person.edited'", [ben])).rows);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details).toEqual({ fields: ["full_name"] });
    // Nothing changed: nothing logged.
    expect((await edit(member, ben, { full_name: "Ben Odell" })).changed).toEqual([]);
  });
});

describe("notes", () => {
  it("lets the author or an Owner change or delete a note, and nobody else", async () => {
    const note = (await one(member, "insert into public.activities (workspace_id, contact_id, kind, title, actor_id) values ($1, $2, 'note', 'Call back Monday', $3) returning id", [ws, ana, member])).id;
    await as(db, { userId: member }, (tx) => tx.query("update public.activities set title = 'Call back Tuesday', edited_at = now() where id = $1", [note]));
    expect((await one(owner, "select title, edited_at from public.activities where id = $1", [note])).title).toBe("Call back Tuesday");
    // Another Member can't touch it; the Owner can.
    const other = await createUser(db, "m2@example.com");
    await joinTeam(db, other, "member");
    const changed = await as(db, { userId: other }, async (tx) => (await tx.query("update public.activities set title = 'x' where id = $1", [note])).affectedRows);
    expect(changed).toBe(0);
    // Only notes, and only their text.
    const sent = (await one(owner, "insert into public.activities (workspace_id, contact_id, kind, title, actor_id) values ($1, $2, 'outreach.emailed', 'Sent', $3) returning id", [ws, ana, owner])).id;
    expect(await as(db, { userId: owner }, async (tx) => (await tx.query("delete from public.activities where id = $1", [sent])).affectedRows)).toBe(0);
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.activities set contact_id = null where id = $1", [note]))).rejects.toThrow(/permission denied/);
    expect(await as(db, { userId: owner }, async (tx) => (await tx.query("delete from public.activities where id = $1", [note])).affectedRows)).toBe(1);
  });
});

describe("Never contact", () => {
  it("suppresses every address without erasing, and turns off only its own entries", async () => {
    const on = (await one(member, "select public.set_person_never_contact($1, true) as s", [ana])).s as Row;
    expect(on.never_contact).toBe(true);
    const sup = await as(db, { userId: owner }, async (tx) => (await tx.query<Row>("select value, reason from public.suppressions where workspace_id = $1 order by value", [ws])).rows);
    expect(sup).toEqual([
      { value: "ana.lee@smiledental.co.uk", reason: "manual" },
      { value: "ana@gmail.com", reason: "manual" },
    ]);
    expect((await person(ana)).full_name).toBe("Ana Lee");
    const blocked = (await one(owner, "select public.is_suppressed($1, 'ana@gmail.com') as s", [ws])).s;
    expect(blocked).toBe(true);
    // An unsubscribe on one address stays when the switch goes off.
    await as(db, { userId: owner }, (tx) => tx.query("update public.suppressions set reason = 'unsubscribed' where workspace_id = $1 and value = 'ana@gmail.com'", [ws]));
    const off = (await one(member, "select public.set_person_never_contact($1, false) as s", [ana])).s as { never_contact: boolean; blocks: Row[] };
    expect(off.never_contact).toBe(false);
    expect(off.blocks).toEqual([expect.objectContaining({ value: "ana@gmail.com", reason: "unsubscribed", kind: "address", manual: false })]);
    const log = await as(db, { userId: owner }, async (tx) => (await tx.query<Row>("select title from public.activities where contact_id = $1 and kind = 'person.never_contact' order by id", [ana])).rows);
    expect(log.map((r) => r.title)).toEqual(["Marked never contact", "Never contact turned off"]);
  });

  it("shows a blocked domain and refuses a person with no email", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("insert into public.suppressions (workspace_id, value) values ($1, 'bright.example')", [ws]));
    const s = (await one(member, "select public.person_contact_state($1) as s", [ben])).s as { blocks: Row[] };
    expect(s.blocks).toEqual([expect.objectContaining({ value: "bright.example", kind: "domain" })]);
    const nobody = (await one(owner, "insert into public.contacts (workspace_id, full_name) values ($1, 'No Email') returning id", [ws])).id;
    await expect(one(owner, "select public.set_person_never_contact($1, true)", [nobody])).rejects.toThrow(/Add an email first/);
    await expect(one(outsider, "select public.person_contact_state($1)", [ana])).rejects.toThrow(/not found/);
  });
});

describe("find_people", () => {
  it("finds people by any of their emails or their LinkedIn profile", async () => {
    await edit(owner, ben, { linkedin_url: "https://www.linkedin.com/in/benodell" });
    const find = (emails: string[], linkedin: string | null = null) =>
      as(db, { userId: member }, async (tx) => (await tx.query<Row>("select id, matched_on from public.find_people($1, $2, $3)", [ws, emails, linkedin])).rows);
    expect(await find(["ANA@gmail.com"])).toEqual([{ id: ana, matched_on: "email" }]);
    expect(await find(["ana.lee@smiledental.co.uk"])).toEqual([{ id: ana, matched_on: "email" }]);
    expect(await find([], "https://www.linkedin.com/in/benodell")).toEqual([{ id: ben, matched_on: "linkedin" }]);
    expect(await find(["new@person.example"])).toEqual([]);
    expect(await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.find_people($1, $2, null)", [ws, ["ana@gmail.com"]])).rows)).toEqual([]);
  });
});

describe("erase_contact", () => {
  it("leaves no other email in plain text, keeping Never contact as a hash", async () => {
    const eve = (await one(owner, "insert into public.contacts (workspace_id, full_name, email, other_emails) values ($1, 'Eve Ray', 'eve@ray.example', '{eve.ray@gmail.com}') returning id", [ws])).id as string;
    await one(member, "select public.set_person_never_contact($1, true)", [eve]);
    await one(owner, "select public.erase_contact($1, false)", [eve]);
    const values = await as(db, { userId: owner }, async (tx) => (await tx.query<Row>("select value from public.suppressions where workspace_id = $1", [ws])).rows.map((r) => r.value as string));
    expect(values.some((v) => v.includes("eve"))).toBe(false);
    // (As the database owner: outreach checks this, signed-in people can't call it.)
    const held = async (a: string) => (await db.query<Row>("select public.address_suppressed($1, $2) as s", [ws, a])).rows[0]!.s;
    expect(await held("eve.ray@gmail.com")).toBe(true);
    expect(await held("eve@ray.example")).toBe(true);
  });
});
