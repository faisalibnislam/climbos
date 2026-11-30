import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;
let contact: string;
let rivalContact: string;
let conn: string;
let rivalConn: string;

const q = async <T>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = (await q<{ id: string }>(owner, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  // The owner's first workspace made them the team's Owner; the rival is an Admin on the same team, the viewer a Member, the outsider on no team.
  await joinTeam(db, rival, "admin");
  rivalWs = (await q<{ id: string }>(rival, "select public.create_workspace('Rival','rival') as id"))[0]!.id;
  await as(db, { role: "service_role" }, (tx) => tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]));
  contact = (await q<{ id: string }>(owner, "insert into public.contacts (workspace_id, email, kind) values ($1, 'ana@example.com', 'consumer') returning id", [ws]))[0]!.id;
  rivalContact = (await q<{ id: string }>(rival, "insert into public.contacts (workspace_id, email) values ($1, 'bo@example.com') returning id", [rivalWs]))[0]!.id;
  conn = (await q<{ id: string }>(owner, "select public.save_connection($1, 'shopify', 'acme.myshopify.com', 'acme.myshopify.com', array['read'], 'sealed') as id", [ws]))[0]!.id;
  rivalConn = (await q<{ id: string }>(rival, "select public.save_connection($1, 'stripe', 'live', 'Stripe', array['read'], 'sealed') as id", [rivalWs]))[0]!.id;
});

describe("feedback", () => {
  it("lets everyone on the team read and write, and nobody else", async () => {
    const [row] = await q<{ id: string; added_by: string; language: string; themes: string[] }>(
      owner,
      "insert into public.feedback (workspace_id, source, text, rating, sentiment, themes, contact_id) values ($1, 'review', 'Slow delivery', 2, -0.4588, array['delivery'], $2) returning id, added_by, language, themes",
      [ws, contact],
    );
    expect(row).toMatchObject({ added_by: owner, language: "en", themes: ["delivery"] });
    expect(await q(viewer, "select id from public.feedback where id = $1", [row!.id])).toHaveLength(1);
    expect(await q(rival, "select id from public.feedback where id = $1", [row!.id])).toHaveLength(1);
    expect(await q(outsider, "select id from public.feedback where id = $1", [row!.id])).toHaveLength(0);
    // Members (once viewers) write too.
    const [mine] = await q<{ id: string }>(viewer, "insert into public.feedback (workspace_id, text) values ($1, 'Hi') returning id", [ws]);
    expect(await q(viewer, "delete from public.feedback where id = $1 returning id", [mine!.id])).toHaveLength(1);
    await expect(q(outsider, "insert into public.feedback (workspace_id, text) values ($1, 'Hi')", [ws])).rejects.toThrow(/row-level security/);
    expect(await q(outsider, "update public.feedback set text = 'x' where id = $1 returning id", [row!.id])).toHaveLength(0);
    expect(await q(outsider, "delete from public.feedback where id = $1 returning id", [row!.id])).toHaveLength(0);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.feedback"))).rejects.toThrow(/permission denied/);
  });

  it("checks sources, ratings, sentiment, contacts and dates", async () => {
    const bad = (cols: string, vals: string, params: unknown[] = []) => q(owner, `insert into public.feedback (workspace_id, text, ${cols}) values ($1, 'Fine', ${vals})`, [ws, ...params]);
    await expect(bad("source", "'email'")).rejects.toThrow(/check constraint/);
    await expect(bad("rating", "6")).rejects.toThrow(/check constraint/);
    await expect(bad("sentiment", "1.5")).rejects.toThrow(/check constraint/);
    await expect(bad("language", "'English'")).rejects.toThrow(/check constraint/);
    await expect(bad("contact_id", "$2", [rivalContact])).rejects.toThrow(/another workspace/);
    await expect(bad("created_at", "now() + interval '3 days'")).rejects.toThrow(/between 2000 and today/);
    await expect(q(owner, "insert into public.feedback (workspace_id, text) values ($1, '   ')", [ws])).rejects.toThrow(/check constraint/);
    for (const s of ["review", "survey", "support", "social", "manual", "livoform"]) await bad("source", `'${s}'`);
  });

  it("can't be moved to another workspace or have its author rewritten", async () => {
    const [row] = await q<{ id: string }>(owner, "insert into public.feedback (workspace_id, text) values ($1, 'Lovely') returning id", [ws]);
    await expect(q(owner, "update public.feedback set workspace_id = $2 where id = $1", [row!.id, rivalWs])).rejects.toThrow(/permission denied/);
    await expect(q(owner, "update public.feedback set added_by = $2 where id = $1", [row!.id, viewer])).rejects.toThrow(/permission denied/);
    const [after] = await q<{ text: string; added_by: string }>(owner, "update public.feedback set text = 'Lovely staff' where id = $1 returning text, added_by", [row!.id]);
    expect(after).toEqual({ text: "Lovely staff", added_by: owner });
  });

  it("imports in bulk, skips repeats and audits it", async () => {
    const rows = JSON.stringify([
      { source: "review", text: "Great coffee", rating: 5, external_id: "g-1", created_at: "2026-11-01T10:00:00Z", sentiment: 0.6124, themes: ["coffee"] },
      { source: "review", text: "Cold food", rating: 2, external_id: "g-2" },
      { source: "review", text: "Cold food again", external_id: "g-2" },
      { text: "Phone call: wants a loyalty card" },
    ]);
    expect((await q<{ n: number }>(owner, "select public.import_feedback($1, $2) as n", [ws, rows]))[0]!.n).toBe(3);
    expect((await q<{ n: number }>(owner, "select public.import_feedback($1, $2) as n", [ws, rows]))[0]!.n).toBe(1);
    const got = await q<{ source: string; external_id: string | null; added_by: string; created_at: Date }>(
      viewer,
      "select source, external_id, added_by, created_at from public.feedback where external_id = 'g-1' or text like 'Phone call%' order by text",
      [],
    );
    expect(got.map((r) => [r.source, r.external_id, r.added_by])).toEqual([["review", "g-1", owner], ["manual", null, owner], ["manual", null, owner]]);
    expect(new Date(got[0]!.created_at).toISOString()).toBe("2026-11-01T10:00:00.000Z");
    const audit = await q<{ details: { rows: number } }>(owner, "select details from public.audit_log where workspace_id = $1 and action = 'feedback.imported' order by created_at", [ws]);
    expect(audit.map((a) => a.details.rows)).toEqual([3, 1]);

    await expect(q(outsider, "select public.import_feedback($1, $2)", [ws, rows])).rejects.toThrow(/Only owners and editors/);
    await expect(q(owner, "select public.import_feedback($1, $2)", [ws, JSON.stringify([{ text: "x", contact_id: rivalContact }])])).rejects.toThrow(/another workspace/);
    await expect(q(owner, "select public.import_feedback($1, $2)", [ws, JSON.stringify(Array.from({ length: 2001 }, () => ({ text: "x" })))])).rejects.toThrow(/2,000/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.import_feedback($1, $2)", [ws, rows]))).rejects.toThrow(/permission denied/);
  });

  it("writes recomputed analysis back to changed rows only", async () => {
    const [a] = await q<{ id: string }>(owner, "insert into public.feedback (workspace_id, text, sentiment, themes) values ($1, 'Delivery late', -0.4588, array['delivery']) returning id", [ws]);
    const [r] = await q<{ id: string }>(rival, "insert into public.feedback (workspace_id, text) values ($1, 'Mine') returning id", [rivalWs]);
    const rows = JSON.stringify([
      { id: a!.id, sentiment: -0.4588, themes: ["delivery", "late delivery"] },
      { id: r!.id, sentiment: 1, themes: ["hacked"] },
    ]);
    expect((await q<{ n: number }>(owner, "select public.set_feedback_analysis($1, $2) as n", [ws, rows]))[0]!.n).toBe(1);
    expect((await q<{ n: number }>(owner, "select public.set_feedback_analysis($1, $2) as n", [ws, rows]))[0]!.n).toBe(0);
    expect((await q<{ themes: string[] }>(rival, "select themes from public.feedback where id = $1", [r!.id]))[0]!.themes).toEqual([]);
    await expect(q(outsider, "select public.set_feedback_analysis($1, $2)", [ws, rows])).rejects.toThrow(/Only owners and editors/);
  });

  it("audits deletes", async () => {
    const [row] = await q<{ id: string }>(owner, "insert into public.feedback (workspace_id, source, text) values ($1, 'support', 'Refund please') returning id", [ws]);
    expect(await q(owner, "delete from public.feedback where id = $1 returning id", [row!.id])).toHaveLength(1);
    const audit = await q<{ target_id: string; details: { source: string }; actor_id: string }>(owner, "select target_id, details, actor_id from public.audit_log where action = 'feedback.deleted' and target_id = $1", [row!.id]);
    expect(audit).toEqual([{ target_id: row!.id, details: { source: "support" }, actor_id: owner }]);
  });

  it("drops the contact link when the contact is deleted", async () => {
    const [c] = await q<{ id: string }>(owner, "insert into public.contacts (workspace_id, email, kind) values ($1, 'cy@example.com', 'consumer') returning id", [ws]);
    const [f] = await q<{ id: string }>(owner, "insert into public.feedback (workspace_id, text, contact_id) values ($1, 'Nice', $2) returning id", [ws, c!.id]);
    await q(owner, "delete from public.contacts where id = $1", [c!.id]);
    expect((await q<{ contact_id: string | null }>(owner, "select contact_id from public.feedback where id = $1", [f!.id]))[0]!.contact_id).toBeNull();
  });
});

describe("customer snapshots", () => {
  const data = JSON.stringify({ segments: [], cohorts: { rows: [] } });

  it("lets the team save one per connection and read it, and nobody else", async () => {
    await q(owner, "insert into public.customer_snapshots (connection_id, workspace_id, orders, customers, currency, data) values ($1, $2, 10, 4, 'GBP', $3)", [conn, ws, data]);
    await q(
      owner,
      "insert into public.customer_snapshots (connection_id, workspace_id, orders, customers, currency, data) values ($1, $2, 12, 5, 'GBP', $3) on conflict (connection_id) do update set orders = excluded.orders, customers = excluded.customers, data = excluded.data, computed_at = now()",
      [conn, ws, data],
    );
    const rows = await q<{ orders: number; computed_by: string }>(viewer, "select orders, computed_by from public.customer_snapshots", []);
    expect(rows).toEqual([{ orders: 12, computed_by: owner }]);
    expect(await q(outsider, "select * from public.customer_snapshots where workspace_id = $1", [ws])).toHaveLength(0);
    await expect(q(outsider, "insert into public.customer_snapshots (connection_id, workspace_id, orders, customers, data) values ($1, $2, 1, 1, '{}')", [conn, ws])).rejects.toThrow(/row-level security/);
    expect(await q(outsider, "delete from public.customer_snapshots where connection_id = $1 returning connection_id", [conn])).toHaveLength(0);
  });

  it("rejects another workspace's connection and bad data", async () => {
    await expect(q(owner, "insert into public.customer_snapshots (connection_id, workspace_id, orders, customers, data) values ($1, $2, 1, 1, '{}')", [rivalConn, ws])).rejects.toThrow(/another workspace/);
    await expect(q(owner, "update public.customer_snapshots set currency = 'gbp' where connection_id = $1", [conn])).rejects.toThrow(/check constraint/);
    await expect(q(owner, "update public.customer_snapshots set data = '[]' where connection_id = $1", [conn])).rejects.toThrow(/check constraint/);
  });

  it("goes when the connection goes", async () => {
    await q(owner, "delete from public.connections where id = $1", [conn]);
    expect(await q(owner, "select * from public.customer_snapshots where connection_id = $1", [conn])).toHaveLength(0);
  });
});
