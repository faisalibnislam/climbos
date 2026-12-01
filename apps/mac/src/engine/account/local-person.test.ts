import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalAuth, type LocalUser } from "../local-supabase/auth";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { admitToTeam } from "../team-roles";
import { AuthService } from "./convex";
import { startFakeConvex, type FakeConvex } from "./fake-convex";
import type { Identity } from "./identity";
import { linkLocalPerson } from "./local-person";
import { teamApi, type TeamApiDeps } from "./team-api";

// The signed-in Google person as this computer's local person, and Settings ›
// Team's local API, on a real local database (all migrations).

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const OWNER = "faisalibnislam@gmail.com";

let pg: LocalPg;
let auth: LocalAuth;
let testOwner: LocalUser;

const roleOf = async (email: string) =>
  (await pg.db.query<{ role: string }>("select t.role from public.team_members t join auth.users u on u.id = t.user_id where lower(u.email) = $1", [email])).rows[0]?.role ?? null;
const owners = async () => (await pg.db.query<{ n: number }>("select count(*)::int as n from public.team_members where role = 'owner'")).rows[0]!.n;

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec("create table if not exists climbos_local.settings (key text primary key, value text not null)");
  auth = await LocalAuth.open(pg, join(mkdtempSync(join(tmpdir(), "local-person-")), "auth-key.json"), "climbos-local");
  // The Owner's Mac as it is today: a local Owner typed in before Google sign-in, with a workspace.
  testOwner = await auth.ensureUser("test.owner@example.com", "Test Owner");
  await admitToTeam(pg.db, testOwner.id);
  await pg.db.query("insert into public.workspaces (name, slug, created_by) values ('Acme', 'acme', $1)", [testOwner.id]);
});

afterAll(async () => {
  await pg.close();
});

describe("linking the Google person to the local person", () => {
  it("turns the existing local Owner into the Owner's Google account, keeping the same row", async () => {
    const u = await linkLocalPerson(pg.db, auth, testOwner, { email: OWNER, name: "Faisal Islam", role: "owner" });
    expect(u).toEqual({ id: testOwner.id, email: OWNER, name: "Faisal Islam" });
    const row = (await pg.db.query<{ email: string; full_name: string }>("select u.email, p.full_name from auth.users u join public.profiles p using (id) where u.id = $1", [testOwner.id])).rows[0];
    expect(row).toEqual({ email: OWNER, full_name: "Faisal Islam" });
    expect(await roleOf(OWNER)).toBe("owner");
    expect(await owners()).toBe(1);
    expect((await pg.db.query("select 1 from auth.users")).rows).toHaveLength(1);
    // Their workspace is still theirs.
    expect((await pg.db.query("select 1 from public.workspace_members where user_id = $1", [testOwner.id])).rows).toHaveLength(1);
    // Signing in again changes nothing.
    expect(await linkLocalPerson(pg.db, auth, u, { email: OWNER, name: "Faisal Islam", role: "owner" })).toEqual(u);
    expect((await pg.db.query("select 1 from auth.users")).rows).toHaveLength(1);
  });

  it("gives someone else signing in on the same computer their own row and Convex's role", async () => {
    const owner = { id: testOwner.id, email: OWNER, name: "Faisal Islam" };
    const sam = await linkLocalPerson(pg.db, auth, owner, { email: "sam@example.com", name: "Sam", role: "admin" });
    expect(sam.id).not.toBe(testOwner.id);
    expect(await roleOf("sam@example.com")).toBe("admin");
    expect(await roleOf(OWNER)).toBe("owner");
    // Convex says Member now.
    await linkLocalPerson(pg.db, auth, sam, { email: "sam@example.com", name: "Sam", role: "member" });
    expect(await roleOf("sam@example.com")).toBe("member");
  });
});

describe("Settings › Team through the engine", () => {
  let fake: FakeConvex;
  let identity: Identity;
  let deps: TeamApiDeps;
  let signedOut = 0;

  beforeAll(async () => {
    fake = await startFakeConvex(OWNER);
    fake.people.set(OWNER, { email: OWNER, role: "owner", status: "active", name: "Faisal Islam" });
    fake.people.set("sam@example.com", { email: "sam@example.com", role: "admin", status: "active", name: "Sam" });
    fake.sessions.set("tok-owner", OWNER);
    identity = { email: OWNER, name: "Faisal Islam", role: "owner", session: "tok-owner", signedInAt: "2026-12-01T00:00:00Z" };
    deps = { service: new AuthService(fake.url), identity: () => identity, db: pg.db, onSignedOut: () => signedOut++, onOwnRole: () => {} };
  });

  afterAll(async () => {
    await fake.close();
  });

  it("lists the team from the service with roles and status, and lines up local roles", async () => {
    const r = await teamApi("GET", "/__climbos/team", undefined, deps);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      me: { email: OWNER, role: "owner" },
      canManage: true,
      people: [
        { email: OWNER, role: "owner", status: "active" },
        { email: "sam@example.com", role: "admin", status: "active" },
      ],
    });
    // Sam was a Member locally; the service says Admin.
    expect(await roleOf("sam@example.com")).toBe("admin");
  });

  it("invites, changes roles and removes through the service, with its own error messages", async () => {
    expect((await teamApi("POST", "/__climbos/team/invite", { email: "New@Example.com", role: "member" }, deps)).status).toBe(200);
    expect(fake.people.get("new@example.com")).toMatchObject({ role: "member", status: "invited" });
    const again = await teamApi("POST", "/__climbos/team/invite", { email: "new@example.com", role: "member" }, deps);
    expect(again).toEqual({ status: 400, body: { message: "new@example.com is already on the team." } });

    expect((await teamApi("POST", "/__climbos/team/role", { email: "sam@example.com", role: "member" }, deps)).status).toBe(200);
    expect(fake.people.get("sam@example.com")?.role).toBe("member");
    expect(await roleOf("sam@example.com")).toBe("member");

    expect(await teamApi("POST", "/__climbos/team/role", { email: OWNER, role: "admin" }, deps)).toEqual({ status: 400, body: { message: "The Owner's role can't be changed here." } });
    expect(await teamApi("POST", "/__climbos/team/role", { email: "sam@example.com", role: "owner" }, deps)).toMatchObject({ status: 400 });

    expect((await teamApi("POST", "/__climbos/team/remove", { email: "sam@example.com" }, deps)).status).toBe(200);
    expect(fake.people.get("sam@example.com")?.status).toBe("removed");
    expect(await roleOf("sam@example.com")).toBeNull();
    expect(await roleOf(OWNER)).toBe("owner");
  });

  it("hides the controls from Members (the service refuses them too)", async () => {
    fake.people.set("mo@example.com", { email: "mo@example.com", role: "member", status: "active", name: null });
    fake.sessions.set("tok-mo", "mo@example.com");
    const asMember = { ...deps, identity: () => ({ ...identity, email: "mo@example.com", role: "member" as const, session: "tok-mo" }) };
    expect((await teamApi("GET", "/__climbos/team", undefined, asMember)).body).toMatchObject({ canManage: false, me: { role: "member" } });
    expect(await teamApi("POST", "/__climbos/team/invite", { email: "x@example.com", role: "admin" }, asMember)).toEqual({
      status: 400,
      body: { message: "Only an Owner or Admin can invite people." },
    });
  });

  it("signs out on 401 and says when it's offline", async () => {
    const gone = { ...deps, identity: () => ({ ...identity, session: "revoked" }) };
    expect(await teamApi("GET", "/__climbos/team", undefined, gone)).toMatchObject({ status: 401 });
    expect(signedOut).toBe(1);
    const offline = { ...deps, service: new AuthService("http://127.0.0.1:9") };
    expect(await teamApi("GET", "/__climbos/team", undefined, offline)).toMatchObject({ status: 503 });
    expect(await teamApi("GET", "/__climbos/team", undefined, { ...deps, identity: () => null })).toMatchObject({ status: 401 });
  });
});
