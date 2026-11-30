// remember_workspace: /app reopens the workspace a person used last.

import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let alice: string;
let bob: string;
let outsider: string;
let acme: string;
let beta: string;
let bobs: string;

const q = async <T>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);
const last = async (user: string) =>
  (await q<{ last_workspace_id: string | null }>(user, "select last_workspace_id from public.profiles where id = $1", [user]))[0]!.last_workspace_id;

beforeAll(async () => {
  db = await freshDatabase();
  alice = await createUser(db, "alice@example.com");
  bob = await createUser(db, "bob@example.com");
  outsider = await createUser(db, "outsider@example.com");
  acme = (await q<{ id: string }>(alice, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  beta = (await q<{ id: string }>(alice, "select public.create_workspace('Beta','beta') as id"))[0]!.id;
  // Alice is the team's Owner; Bob an Admin on the same team; the outsider on none.
  await joinTeam(db, bob, "admin");
  bobs = (await q<{ id: string }>(bob, "select public.create_workspace('Bobs','bobs') as id"))[0]!.id;
});

describe("remember_workspace", () => {
  it("remembers the last workspace a member opened", async () => {
    expect(await last(alice)).toBeNull();
    await q(alice, "select public.remember_workspace('beta')");
    expect(await last(alice)).toBe(beta);
    await q(alice, "select public.remember_workspace('acme')");
    expect(await last(alice)).toBe(acme);
  });

  it("ignores unknown slugs, and people who aren't on the team", async () => {
    await q(alice, "select public.remember_workspace('nope')");
    expect(await last(alice)).toBe(acme);
    await q(outsider, "select public.remember_workspace('bobs')");
    expect(await last(outsider)).toBeNull();
  });

  it("only changes the caller's own profile", async () => {
    await q(bob, "select public.remember_workspace('bobs')");
    expect(await last(bob)).toBe(bobs);
    expect(await last(alice)).toBe(acme);
  });

  it("forgets a workspace that is deleted", async () => {
    await as(db, { role: "service_role" }, (tx) => tx.query("delete from public.workspaces where id = $1", [acme]));
    expect(await last(alice)).toBeNull();
  });

  it("isn't callable by visitors", async () => {
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.remember_workspace('beta')"))).rejects.toThrow(/permission denied/);
  });
});
