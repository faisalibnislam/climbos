import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;
let partner: string;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme','acme') as id")).rows[0].id);
  // The owner's first workspace made them the team's Owner; the rival is an Admin on the same team, the outsider on none.
  await joinTeam(db, rival, "admin");
  rivalWs = await as(db, { userId: rival }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Rival','rival') as id")).rows[0].id);
  partner = await as(db, { userId: owner }, async (tx) =>
    (await tx.query<{ id: string }>("insert into public.partners (workspace_id, name, kind) values ($1, 'Jo Creates', 'creator') returning id", [ws])).rows[0].id,
  );
});

describe("partners", () => {
  it("tracks link clicks for anyone following the link, without storing IP addresses", async () => {
    await as(db, { userId: owner }, (tx) =>
      tx.query("insert into public.tracked_links (workspace_id, code, destination, partner_id) values ($1, 'jo-spring', 'https://acme.example/spring', $2)", [ws, partner]),
    );
    const dest = await as(db, { role: "anon" }, async (tx) => (await tx.query<{ d: string }>("select public.follow_link('jo-spring', 'GB', 'instagram.com') as d")).rows[0].d);
    expect(dest).toBe("https://acme.example/spring");
    const missing = await as(db, { role: "anon" }, async (tx) => (await tx.query<{ d: string | null }>("select public.follow_link('nope') as d")).rows[0].d);
    expect(missing).toBeNull();
    const clicks = await as(db, { userId: owner }, async (tx) => (await tx.query<{ clicks: number }>("select clicks from public.tracked_links where code = 'jo-spring'")).rows[0].clicks);
    expect(clicks).toBe(1);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.link_clicks"))).rejects.toThrow(/permission denied/);
  });

  it("keeps a commission balance and refuses double-counted references", async () => {
    await as(db, { userId: owner }, (tx) =>
      tx.query("insert into public.commissions (workspace_id, partner_id, amount_cents, kind, reference) values ($1,$2,5000,'sale','order-1'), ($1,$2,-3000,'payout','pay-1')", [ws, partner]),
    );
    const bal = await as(db, { userId: owner }, async (tx) => Number((await tx.query<{ b: string }>("select public.partner_balance($1) as b", [partner])).rows[0].b));
    expect(bal).toBe(2000);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.commissions (workspace_id, partner_id, amount_cents, kind, reference) values ($1,$2,5000,'sale','order-1')", [ws, partner])),
    ).rejects.toThrow(/duplicate key/);
    const forRival = await as(db, { userId: outsider }, async (tx) => (await tx.query<{ b: string | null }>("select public.partner_balance($1) as b", [partner])).rows[0].b);
    expect(forRival).toBeNull();
  });

  it("won't publish a deliverable until disclosure is confirmed, and blocks cross-workspace links", async () => {
    const campaign = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("insert into public.campaigns (workspace_id, name) values ($1, 'Spring') returning id", [ws])).rows[0].id);
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.deliverables (workspace_id, campaign_id, partner_id, title, status) values ($1,$2,$3,'Reel','published')", [ws, campaign, partner]),
      ),
    ).rejects.toThrow(/check constraint/);
    await expect(
      as(db, { userId: rival }, (tx) => tx.query("insert into public.tracked_links (workspace_id, code, destination, partner_id) values ($1, 'steal123', 'https://x.example', $2)", [rivalWs, partner])),
    ).rejects.toThrow(/another workspace/);
  });
});
