// supabase/migrations/20261129325000_web_security.sql: per-workspace rate
// limits and webhook delivery receipts, against in-memory Postgres.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let outsider: string;
let ws: string;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows[0].id);
  await as(db, { role: "service_role" }, (tx) =>
    tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]),
  );
});

const hit = (userId: string, max: number, bucket = "lead_search") =>
  as(db, { userId }, async (tx) => (await tx.query<{ ok: boolean }>("select public.workspace_rate_hit($1, $2, $3) as ok", [ws, bucket, max])).rows[0].ok);

describe("workspace_rate_hit", () => {
  it("counts hits per workspace and bucket and refuses past the limit", async () => {
    expect(await hit(owner, 2)).toBe(true);
    expect(await hit(owner, 2)).toBe(true);
    expect(await hit(owner, 2)).toBe(false);
    expect(await hit(owner, 2, "other")).toBe(true);
  });

  it("is for people on the team only", async () => {
    // Team roles: the old viewer is a Member, who may; someone off the team may not.
    expect(await hit(viewer, 5)).toBe(true);
    await expect(hit(outsider, 5)).rejects.toThrow(/owners and editors/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.workspace_rate_hit($1, 'x', 5)", [ws]))).rejects.toThrow();
  });

  it("keeps its counters out of reach", async () => {
    // No grant (an error) or row-level security with no policies (no rows): either way, nothing is visible.
    const rows = await as(db, { userId: owner }, (tx) => tx.query("select * from public.workspace_rate_counters"))
      .then((r) => r.rows)
      .catch(() => []);
    expect(rows).toEqual([]);
  });
});

describe("webhook_receipts", () => {
  it("is service role only and keeps one row per delivery", async () => {
    await as(db, { role: "service_role" }, (tx) => tx.query("insert into public.webhook_receipts (provider, id) values ('shopify', 'abc')"));
    await expect(
      as(db, { role: "service_role" }, (tx) => tx.query("insert into public.webhook_receipts (provider, id) values ('shopify', 'abc')")),
    ).rejects.toThrow();
    const rows = await as(db, { userId: owner }, (tx) => tx.query("select * from public.webhook_receipts"))
      .then((r) => r.rows)
      .catch(() => []);
    expect(rows).toEqual([]);
  });
});
