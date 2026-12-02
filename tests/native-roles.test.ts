// The native PostgreSQL role model (docs/native-rust-plan.md section 2): climbOS logs in as climbos_app, which isn't a
// superuser and can't bypass row-level security, can act as anon, authenticated or service_role for a request, reaches
// the owner's tables for its own work, and can't become the owner or use superuser powers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, joinTeam, nativeDatabase, TEST_PG } from "./db";
import { APP_ROLE } from "./pg-cluster";

const native = TEST_PG === "native";

describe.skipIf(!native)("native roles", () => {
  let owner: PGlite;
  let app: PGlite;
  let ann: string;
  let bob: string;
  let ws: string;

  beforeAll(async () => {
    owner = await nativeDatabase();
    ann = await createUser(owner, "ann@example.com");
    bob = await createUser(owner, "bob@example.com");
    await joinTeam(owner, ann, "owner");
    await joinTeam(owner, bob, "admin");
    ws = (await as(owner, { userId: ann }, (tx) => tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id"))).rows[0]!.id;
    // The same database, seen by the app's login role.
    const name = (await owner.query<{ d: string }>("select current_database() as d")).rows[0]!.d;
    const { connectNative } = await import("../apps/mac/src/engine/local-supabase/pg-native");
    app = await connectNative({ socketDir: process.env.CLIMBOS_TEST_PG_SOCKET!, port: Number(process.env.CLIMBOS_TEST_PG_PORT ?? 5432), database: name, user: APP_ROLE });
  });

  afterAll(async () => {
    await app?.close();
    await owner?.close();
  });

  it("isn't a superuser and has no bypassrls", async () => {
    const r = (await app.query<{ s: boolean; b: boolean; u: string }>("select rolsuper as s, rolbypassrls as b, current_user as u from pg_roles where rolname = current_user")).rows[0]!;
    expect(r).toEqual({ s: false, b: false, u: APP_ROLE });
  });

  it("reaches the owner's tables for the engine's own work, row-level security included", async () => {
    const n = (await app.query<{ n: number }>("select count(*)::int as n from public.workspaces")).rows[0]!.n;
    expect(n).toBe(1);
    await app.query("update public.workspaces set name = 'Acme Inc' where id = $1", [ws]);
    expect((await owner.query<{ name: string }>("select name from public.workspaces where id = $1", [ws])).rows[0]!.name).toBe("Acme Inc");
  });

  it("acts for a request with row-level security applied", async () => {
    const mine = await as(app, { userId: ann }, (tx) => tx.query<{ id: string }>("select id from public.workspaces"));
    expect(mine.rows.map((r) => r.id)).toEqual([ws]);
    const stranger = await createUser(owner, "cat@example.com");
    const theirs = await as(app, { userId: stranger }, (tx) => tx.query<{ id: string }>("select id from public.workspaces"));
    expect(theirs.rows).toEqual([]);
    await expect(as(app, { role: "anon" }, (tx) => tx.query("select id from public.workspaces"))).rejects.toThrow(/permission denied/);
    const svc = await as(app, { role: "service_role" }, (tx) => tx.query<{ id: string }>("select id from public.workspaces"));
    expect(svc.rows.length).toBe(1);
  });

  it("runs security definer functions as the owner, as on PGlite", async () => {
    const r = await as(app, { userId: bob }, (tx) => tx.query<{ id: string }>("select public.create_workspace('Bob Co', 'bob-co') as id"));
    expect(r.rows[0]!.id).toBeTruthy();
    const owner_ = (await owner.query<{ o: string }>("select pg_get_userbyid(proowner) as o from pg_proc where proname = 'create_workspace' limit 1")).rows[0]!.o;
    expect(owner_).toBe("climbos_owner");
  });

  it("can't become the owner or use superuser powers", async () => {
    await expect(app.exec("set role climbos_owner")).rejects.toThrow(/permission denied/);
    // It holds the owner's rights on the owner's objects (built-in functions included), so pg_read_file runs, but
    // only for files inside the data folder, which this Mac's user owns anyway; nothing outside it.
    await expect(app.query("select pg_read_file('/etc/hosts')")).rejects.toThrow(/absolute path not allowed|permission denied/);
    await expect(app.exec("alter system set work_mem = '1GB'")).rejects.toThrow(/permission denied|must be superuser/);
    await expect(app.exec("copy (select 1) to program 'true'")).rejects.toThrow(/permission denied|must be superuser/);
    await expect(app.exec("create role sneaky superuser")).rejects.toThrow(/permission denied|must be superuser/);
  });
});
