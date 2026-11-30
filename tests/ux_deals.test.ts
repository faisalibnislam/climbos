import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let viewer: string; // a Member (team roles: no read-only viewers any more)
let outsider: string; // not on the team
let ws: string;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0].id);
  await as(db, { role: "service_role" }, (tx) =>
    tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]),
  );
});

describe("deal close date and next step", () => {
  it("lets the team set them and keeps people off the team out", async () => {
    const id = await as(db, { userId: owner }, async (tx) =>
      (await tx.query<{ id: string }>("insert into public.deals (workspace_id, title) values ($1, 'Redesign') returning id", [ws])).rows[0].id,
    );
    await as(db, { userId: owner }, (tx) =>
      tx.query("update public.deals set expected_close_on = '2026-12-15', next_step = 'Send the quote' where id = $1", [id]),
    );
    const row = await as(db, { userId: viewer }, async (tx) =>
      (await tx.query<{ expected_close_on: string | Date; next_step: string }>("select expected_close_on, next_step from public.deals where id = $1", [id])).rows[0],
    );
    expect(row.next_step).toBe("Send the quote");
    expect(String(row.expected_close_on instanceof Date ? row.expected_close_on.toISOString() : row.expected_close_on)).toMatch(/^2026-12-1[45]/);
    // Every Member can edit deals.
    const byMember = await as(db, { userId: viewer }, async (tx) =>
      (await tx.query("update public.deals set next_step = 'Call back' where id = $1", [id])).affectedRows,
    );
    expect(byMember).toBe(1);
    const seen = await as(db, { userId: outsider }, async (tx) => (await tx.query("select 1 from public.deals where id = $1", [id])).rows);
    expect(seen).toEqual([]);
    const touched = await as(db, { userId: outsider }, async (tx) =>
      (await tx.query("update public.deals set next_step = 'nope' where id = $1", [id])).affectedRows,
    );
    expect(touched).toBe(0);
  });

  it("caps the next step at 300 characters", async () => {
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.deals (workspace_id, title, next_step) values ($1, 'Long', $2)", [ws, "x".repeat(301)])),
    ).rejects.toThrow(/check constraint/);
  });
});
