import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalAuth } from "./local-supabase/auth";
import { openLocalPg, type LocalPg } from "./local-supabase/pg";
import { admitToTeam, IS_TEAM_ADMIN_SQL } from "./team-roles";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let auth: LocalAuth;

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  auth = await LocalAuth.open(pg, join(mkdtempSync(join(tmpdir(), "team-roles-")), "auth-key.json"), "climbos-local");
});

afterAll(async () => {
  await pg.close();
});

const isAdmin = async (sub: string) =>
  (await pg.as("authenticated", { sub }, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]!.ok;

describe("signing in on a Mac", () => {
  it("makes the first person on a new database the Owner, and later people Members", async () => {
    const first = await auth.ensureUser("first@example.com", "First Person");
    expect(await admitToTeam(pg.db, first.id)).toBe("owner");
    // Signing in again keeps the role.
    expect(await admitToTeam(pg.db, first.id)).toBe("owner");

    const second = await auth.ensureUser("second@example.com", "Second Person");
    expect(await admitToTeam(pg.db, second.id)).toBe("member");

    expect(await isAdmin(first.id)).toBe(true);
    expect(await isAdmin(second.id)).toBe(false);
  });

  it("gives someone added by email the role they were added with", async () => {
    const owner = (await pg.db.query<{ user_id: string }>("select user_id from public.team_members where role = 'owner'")).rows[0]!.user_id;
    await pg.as("authenticated", { sub: owner }, (tx) => tx.query("select public.team_add('third@example.com', 'admin')"));
    const third = await auth.ensureUser("third@example.com", "Third Person");
    expect(await admitToTeam(pg.db, third.id)).toBe("admin");
    // The devices endpoints (Admin › Devices) are for Owners and Admins.
    expect(await isAdmin(third.id)).toBe(true);
  });
});
