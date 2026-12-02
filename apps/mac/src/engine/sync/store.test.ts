import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { applyChanges, changesSince, installSync, myVector, pendingCount } from "./store";
import { emptyDatabase, TEST_PG } from "../../../../../tests/db";

async function mac(device: string, seed = true): Promise<PGlite> {
  const db = await emptyDatabase();
  await db.exec(`
    create table public.notes (id int primary key, body text not null, size int generated always as (length(body)) stored);
    create table public.tags (note_id int references public.notes (id), tag text, primary key (note_id, tag));
    create table public.settings (key text primary key, value jsonb not null);
  `);
  if (seed) await db.exec("insert into public.notes (id, body) values (1, 'from before sync')");
  await installSync(db, device);
  return db;
}

/** One pull: `to` asks `from` for everything it hasn't seen. */
async function pull(from: PGlite, to: PGlite): Promise<number> {
  let n = 0;
  for (;;) {
    const { changes, more } = await changesSince(from, await myVector(to), 2);
    n += await applyChanges(to, changes);
    if (!more) return n;
  }
}

const rows = async (db: PGlite) => (await db.query<{ id: number; body: string; size: number }>("select id, body, size from public.notes order by id")).rows;

describe("team sync store", () => {
  it("sends existing rows and new changes to a Mac that has none of them", async () => {
    const a = await mac("mac-a");
    const b = await mac("mac-b", false);
    await a.exec("insert into public.notes (id, body) values (2, 'hello'); insert into public.tags values (2, 'x')");
    await pull(a, b);
    expect(await rows(b)).toEqual([
      { id: 1, body: "from before sync", size: 16 },
      { id: 2, body: "hello", size: 5 },
    ]);
    expect((await b.query("select * from public.tags")).rows).toEqual([{ note_id: 2, tag: "x" }]);
  });

  it("settles concurrent edits the same way on both Macs (newest wins) and passes deletes on", async () => {
    const a = await mac("mac-a");
    const b = await mac("mac-b", false);
    await pull(a, b);
    await a.exec("update public.notes set body = 'edited on A' where id = 1");
    await new Promise((r) => setTimeout(r, 5));
    await b.exec("update public.notes set body = 'edited on B, later' where id = 1");
    await pull(a, b);
    await pull(b, a);
    expect(await rows(a)).toEqual(await rows(b));
    expect((await rows(a))[0]!.body).toBe("edited on B, later");

    await a.exec("delete from public.notes where id = 1");
    await pull(a, b);
    expect(await rows(b)).toEqual([]);
  });

  it("relays changes through a Mac in the middle and doesn't re-apply what it already has", async () => {
    const a = await mac("mac-a");
    const b = await mac("mac-b", false);
    const c = await mac("mac-c", false);
    await a.exec("insert into public.notes (id, body) values (5, 'via B')");
    await pull(a, b);
    await pull(b, c);
    expect((await rows(c)).map((r) => r.body)).toContain("via B");
    expect(await pull(b, c)).toBe(0);
  });

  it("keeps a JSON null inside a jsonb column (not an SQL NULL)", async () => {
    const a = await mac("mac-a", false);
    const b = await mac("mac-b", false);
    await a.exec("insert into public.settings values ('flag', 'null'::jsonb), ('list', '[1,2]')");
    await pull(a, b);
    expect((await b.query("select key, value from public.settings order by key")).rows).toEqual([
      { key: "flag", value: null },
      { key: "list", value: [1, 2] },
    ]);
    expect((await b.query<{ n: number }>("select count(*)::int as n from public.settings where value is not null")).rows[0]!.n).toBe(2);
  });

  it("records a row that can't be applied and carries on with the rest", async () => {
    const a = await mac("mac-a", false);
    const b = await mac("mac-b", false);
    await b.exec("alter table public.notes add constraint short check (length(body) < 10)");
    await a.exec("insert into public.notes (id, body) values (1, 'far too long for B'), (2, 'fits')");
    await pull(a, b);
    expect((await rows(b)).map((r) => r.body)).toEqual(["fits"]);
    expect((await b.query<{ error: string }>("select error from climbos_sync.failed")).rows[0]!.error).toMatch(/short/);
  });

  it("counts this Mac's own changes until a peer confirms them", async () => {
    const a = await mac("mac-a", false);
    await a.exec("insert into public.notes (id, body) values (7, 'unsent')");
    expect(await pendingCount(a)).toBe(1);
    const latest = (await a.query<{ hlc: string }>("select max(hlc) as hlc from climbos_sync.changes")).rows[0]!.hlc;
    await a.query("insert into climbos_sync.acks (peer, hlc) values ('mac-b', $1)", [latest]);
    expect(await pendingCount(a)).toBe(0);
  });

  it("copies an SQL NULL in a JSON column as NULL, so 'null or an object' checks hold on the other Mac", async () => {
    const make = async (device: string) => {
      const db = await emptyDatabase();
      await db.exec(`create table public.facts (id int primary key, hiring jsonb check (hiring is null or jsonb_typeof(hiring) = 'object'), tags jsonb not null default 'null'::jsonb, label jsonb)`);
      await installSync(db, device);
      return db;
    };
    const a = await make("mac-a");
    const b = await make("mac-b");
    await a.exec(`insert into public.facts (id, hiring, label) values (1, null, '"x"'), (2, '{"roles": 3}', null)`);
    await pull(a, b);
    expect((await b.query("select id, hiring, tags, label from public.facts order by id")).rows).toEqual([
      { id: 1, hiring: null, tags: null, label: "x" },
      { id: 2, hiring: { roles: 3 }, tags: null, label: null },
    ]);
    expect((await b.query("select hiring is null as n, jsonb_typeof(tags) as t from public.facts where id = 1")).rows).toEqual([{ n: true, t: "null" }]);
    expect((await b.query("select 1 from climbos_sync.failed")).rows).toEqual([]);
  });

  it.skipIf(TEST_PG !== "native")("stamps changes from transactions running side by side without one waiting for the other", async () => {
    const db = await emptyDatabase({ mode: "pool" });
    await db.exec("create table public.notes (id int primary key, body text not null)");
    await installSync(db, "mac-a");
    // A long transaction (a job) has written a synced row and stays open; a page's write must not wait for it.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const job = db.transaction(async (tx) => {
      await tx.query("insert into public.notes (id, body) values (1, 'job')");
      await held;
    });
    await new Promise((r) => setTimeout(r, 50));
    const t0 = Date.now();
    await db.query("insert into public.notes (id, body) values (2, 'page')");
    const waited = Date.now() - t0;
    release();
    await job;
    expect(waited).toBeLessThan(1000);
    const hlcs = (await db.query<{ hlc: string }>("select hlc from climbos_sync.changes order by hlc")).rows.map((r) => r.hlc);
    expect(new Set(hlcs).size).toBe(hlcs.length);
    expect(hlcs.length).toBeGreaterThanOrEqual(2);
    await db.close();
  });
});
