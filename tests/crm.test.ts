import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;
let outsider: string;

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await newWorkspace(owner, "acme");
  // One team: the rival is an Admin with its own workspace and "viewer" a
  // Member (no read-only role any more); the outsider isn't on the team.
  await joinTeam(db, rival, "admin");
  await joinTeam(db, viewer, "member");
  outsider = await createUser(db, "x@example.com");
  rivalWs = await newWorkspace(rival, "rival");
});

describe("CRM", () => {
  it("lets editors add companies and contacts, de-duplicated by domain and email", async () => {
    await as(db, { userId: owner }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "insert into public.companies (workspace_id, name, domain) values ($1, 'Smile Dental', 'smiledental.co.uk') returning id",
        [ws],
      );
      await tx.query("insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Ana Lee', 'ana@smiledental.co.uk')", [ws, rows[0].id]);
    });
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.companies (workspace_id, name, domain) values ($1, 'Dup', 'smiledental.co.uk')", [ws])),
    ).rejects.toThrow(/duplicate key/);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.contacts (workspace_id, email) values ($1, 'ANA@smiledental.co.uk')", [ws])),
    ).rejects.toThrow(/duplicate key/);
  });

  it("lets Members work in every workspace and keeps outsiders out", async () => {
    const memberSees = await as(db, { userId: viewer }, async (tx) => (await tx.query("select * from public.companies")).rows.length);
    expect(memberSees).toBe(1);
    await as(db, { userId: viewer }, (tx) => tx.query("insert into public.companies (workspace_id, name) values ($1, 'From a member')", [rivalWs]));
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("insert into public.companies (workspace_id, name) values ($1, 'Nope')", [ws])),
    ).rejects.toThrow(/row-level security/);
    const outsiderSees = await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.contacts")).rows.length);
    expect(outsiderSees).toBe(0);
  });

  it("refuses links to another workspace's records", async () => {
    const companyId = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select id from public.companies where workspace_id = $1 limit 1", [ws])).rows[0].id);
    await expect(
      as(db, { userId: rival }, (tx) =>
        tx.query("insert into public.deals (workspace_id, title, company_id) values ($1, 'Steal', $2)", [rivalWs, companyId]),
      ),
    ).rejects.toThrow(/another workspace/);
  });

  it("logs deal stage moves and closing dates", async () => {
    const dealId = await as(db, { userId: owner }, async (tx) =>
      (await tx.query<{ id: string }>("insert into public.deals (workspace_id, title, value_cents) values ($1, 'Whitening package', 120000) returning id", [ws])).rows[0].id,
    );
    await as(db, { userId: owner }, (tx) => tx.query("update public.deals set stage = 'won' where id = $1", [dealId]));
    const out = await as(db, { userId: viewer }, async (tx) => {
      const d = await tx.query<{ closed_at: string | null }>("select closed_at from public.deals where id = $1", [dealId]);
      const a = await tx.query<{ title: string }>("select title from public.activities where deal_id = $1", [dealId]);
      return { closed: d.rows[0].closed_at !== null, titles: a.rows.map((r) => r.title) };
    });
    expect(out).toEqual({ closed: true, titles: ["Moved to won"] });
  });

  it("checks the do-not-contact list by email and by domain", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("insert into public.suppressions (workspace_id, value) values ($1, 'blocked.example'), ($1, 'no@ok.example')", [ws]));
    const check = (address: string, who = owner) =>
      as(db, { userId: who }, async (tx) => (await tx.query<{ s: boolean }>("select public.is_suppressed($1, $2) as s", [ws, address])).rows[0].s);
    expect(await check("anyone@blocked.example")).toBe(true);
    expect(await check("NO@ok.example")).toBe(true);
    expect(await check("yes@ok.example")).toBe(false);
    expect(await check("anyone@blocked.example", outsider)).toBe(false);
  });
});
