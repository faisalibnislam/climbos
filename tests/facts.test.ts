import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let ws: string;
let conn: string;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme','acme') as id")).rows[0].id);
  await as(db, { role: "service_role" }, (tx) => tx.query("insert into public.workspace_members values ($1, $2, 'viewer')", [ws, viewer]));
  conn = await as(db, { userId: owner }, async (tx) =>
    (await tx.query<{ id: string }>("select public.save_connection($1, 'google_search_console', 'sc-domain:acme.example', 'acme.example', array['webmasters.readonly'], 'ciphertext-abc') as id", [ws])).rows[0].id,
  );
});

describe("connections and facts", () => {
  it("never lets anyone read the encrypted secret through the table", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select secret_ciphertext from public.connections"))).rejects.toThrow(/permission denied/);
    const rows = await as(db, { userId: viewer }, async (tx) => (await tx.query("select id, provider, status from public.connections")).rows);
    expect(rows).toHaveLength(1);
  });

  it("gives the secret only to editors of the workspace", async () => {
    const secret = await as(db, { userId: owner }, async (tx) => (await tx.query<{ s: string }>("select public.connection_secret($1) as s", [conn])).rows[0].s);
    expect(secret).toBe("ciphertext-abc");
    await expect(as(db, { userId: viewer }, (tx) => tx.query("select public.connection_secret($1)", [conn]))).rejects.toThrow(/not found/);
    await expect(as(db, { userId: rival }, (tx) => tx.query("select public.connection_secret($1)", [conn]))).rejects.toThrow(/not found/);
  });

  it("upserts facts idempotently and shows them to members only", async () => {
    const facts = JSON.stringify([
      { date: "2026-11-27", metric: "sessions", value: 120 },
      { date: "2026-11-28", metric: "sessions", value: 140 },
      { date: "2026-11-28", metric: "clicks", dimension: "/pricing", value: 41 },
    ]);
    const n1 = await as(db, { userId: owner }, async (tx) => (await tx.query<{ n: number }>("select public.upsert_facts($1, $2::jsonb) as n", [conn, facts])).rows[0].n);
    const n2 = await as(db, { userId: owner }, async (tx) => (await tx.query<{ n: number }>("select public.upsert_facts($1, $2::jsonb) as n", [conn, facts])).rows[0].n);
    expect([n1, n2]).toEqual([3, 3]);
    const total = await as(db, { userId: viewer }, async (tx) =>
      Number((await tx.query<{ s: string }>("select sum(value) as s from public.daily_facts where metric = 'sessions'")).rows[0].s),
    );
    expect(total).toBe(260);
    const rivalSees = await as(db, { userId: rival }, async (tx) => (await tx.query("select * from public.daily_facts")).rows.length);
    expect(rivalSees).toBe(0);
    await expect(as(db, { userId: viewer }, (tx) => tx.query("select public.upsert_facts($1, '[]'::jsonb)", [conn]))).rejects.toThrow(/not found/);
  });
});
