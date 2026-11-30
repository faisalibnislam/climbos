// One team, three roles (20261201060000_team_roles): Owner, Admin, Member.
// Everyone on the team sees every workspace; Members prepare and ask, Owners
// and Admins approve and manage; only the Owner hands over ownership.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { applyMigrations, as, createUser, freshDatabase, joinTeam } from "./db";

const TEAM_MIGRATION = "20261201060000_team_roles.sql";

const one = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];
const teamOf = async (db: PGlite) =>
  Object.fromEntries((await db.query<{ email: string; role: string }>(
    "select u.email, t.role from public.team_members t join auth.users u on u.id = t.user_id order by u.email",
  )).rows.map((r) => [r.email, r.role]));

describe("moving the old roles to the team", () => {
  it("maps platform and workspace roles, highest role winning", async () => {
    const db = await freshDatabase({ before: TEAM_MIGRATION });
    const u = async (email: string) => createUser(db, email);
    const first = await u("first-owner@example.com");
    const second = await u("second-owner@example.com");
    const support = await u("support@example.com");
    const wsOwner = await u("ws-owner@example.com");
    const editor = await u("editor@example.com");
    const viewer = await u("viewer@example.com");
    const mixed = await u("mixed@example.com"); // a viewer in one workspace, the owner of another
    await u("nobody@example.com"); // signed up, no role anywhere
    await db.query(
      `insert into public.platform_admins (user_id, role, created_at) values
         ($1, 'owner', now() - interval '3 days'), ($2, 'owner', now() - interval '2 days'), ($3, 'support', now() - interval '1 day')`,
      [first, second, support],
    );
    const mk = async (owner: string, slug: string) =>
      as(db, { userId: owner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace($1, $1) as id", [slug])).id);
    const a = await mk(wsOwner, "alpha");
    const b = await mk(mixed, "beta");
    await db.query(
      "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer'), ($1, $4, 'viewer'), ($5, $6, 'editor')",
      [a, editor, viewer, mixed, b, support],
    );

    await applyMigrations(db, TEAM_MIGRATION);

    expect(await teamOf(db)).toEqual({
      "first-owner@example.com": "owner",
      "second-owner@example.com": "admin",
      "support@example.com": "admin",
      "ws-owner@example.com": "admin",
      "editor@example.com": "member",
      "viewer@example.com": "member",
      "mixed@example.com": "admin",
    });
    // Everyone on the team is now in both workspaces, with the derived role.
    const rows = await db.query<{ n: number }>("select count(*)::int as n from public.workspace_members");
    expect(rows.rows[0].n).toBe(14);
    const viewerSees = await as(db, { userId: viewer }, async (tx) => (await tx.query("select id from public.workspaces")).rows.length);
    expect(viewerSees).toBe(2);
    const viewerEdits = await as(db, { userId: viewer }, async (tx) => (await one<{ e: boolean }>(tx, "select public.can_edit_workspace($1) as e", [b])).e);
    expect(viewerEdits).toBe(true);
  });

  it("makes the earliest Admin the Owner when there was no platform owner", async () => {
    const db = await freshDatabase({ before: TEAM_MIGRATION });
    const early = await createUser(db, "early@example.com");
    const late = await createUser(db, "late@example.com");
    const ed = await createUser(db, "ed@example.com");
    await as(db, { userId: early }, (tx) => tx.query("select public.create_workspace('Early', 'early')"));
    const ws = await as(db, { userId: late }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Late', 'late') as id")).id);
    await db.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, ed]);
    await applyMigrations(db, TEAM_MIGRATION);
    expect(await teamOf(db)).toEqual({ "early@example.com": "owner", "late@example.com": "admin", "ed@example.com": "member" });
  });

  it("leaves an empty database with an empty team", async () => {
    const db = await freshDatabase();
    expect((await db.query("select 1 from public.team_members")).rows).toHaveLength(0);
  });
});

describe("the team", () => {
  let db: PGlite;
  let owner: string;
  let admin: string;
  let member: string;
  let outsider: string;
  let ws: string;

  beforeAll(async () => {
    db = await freshDatabase();
    owner = await createUser(db, "owner@example.com", "Olive Owner");
    admin = await createUser(db, "admin@example.com", "Ada Admin");
    member = await createUser(db, "member@example.com", "Max Member");
    outsider = await createUser(db, "outsider@example.com");
    // The first person to create a workspace on an empty team becomes Owner.
    ws = await as(db, { userId: owner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Acme', 'acme') as id")).id);
    await joinTeam(db, admin, "admin");
    await joinTeam(db, member, "member");
  });

  const role = (userId: string) => as(db, { userId }, async (tx) => (await one<{ r: string | null }>(tx, "select public.team_role() as r")).r);

  it("knows each person's role and what it allows", async () => {
    expect(await role(owner)).toBe("owner");
    expect(await role(admin)).toBe("admin");
    expect(await role(member)).toBe("member");
    expect(await role(outsider)).toBeNull();
    const flags = async (userId: string) =>
      as(db, { userId }, (tx) => one<{ a: boolean; o: boolean; p: boolean }>(tx, "select public.is_team_admin() as a, public.is_team_owner() as o, public.is_platform_admin() as p"));
    expect(await flags(owner)).toEqual({ a: true, o: true, p: true });
    expect(await flags(admin)).toEqual({ a: true, o: false, p: true });
    expect(await flags(member)).toEqual({ a: false, o: false, p: false });
    expect(await flags(outsider)).toEqual({ a: false, o: false, p: false });
  });

  describe("workspaces", () => {
    it("lets everyone on the team see and work in every workspace, and nobody else", async () => {
      const later = await as(db, { userId: admin }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Beta', 'beta') as id")).id);
      for (const who of [owner, admin, member]) {
        const seen = await as(db, { userId: who }, async (tx) => (await tx.query<{ id: string }>("select id from public.workspaces order by name")).rows.map((r) => r.id));
        expect(seen).toEqual([ws, later]);
        const edit = await as(db, { userId: who }, async (tx) => (await one<{ e: boolean }>(tx, "select public.can_edit_workspace($1) as e", [later])).e);
        expect(edit).toBe(true);
      }
      expect(await as(db, { userId: outsider }, async (tx) => (await tx.query("select id from public.workspaces")).rows.length)).toBe(0);
      expect(await as(db, { userId: outsider }, async (tx) => (await one<{ e: boolean }>(tx, "select public.can_edit_workspace($1) as e", [ws])).e)).toBe(false);
      // Members work on leads in any workspace.
      await as(db, { userId: member }, (tx) => tx.query("insert into public.companies (workspace_id, name) values ($1, 'Fresh Lead Ltd')", [later]));
    });

    it("lets only Owners and Admins create, rename and delete workspaces", async () => {
      await expect(as(db, { userId: member }, (tx) => tx.query("select public.create_workspace('Mine', 'mine')"))).rejects.toThrow(/Only an Owner or Admin can create workspaces/);
      await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.create_workspace('Mine', 'mine')"))).rejects.toThrow(/Only an Owner or Admin/);
      const renamed = await as(db, { userId: member }, async (tx) => (await tx.query("update public.workspaces set name = 'X' where id = $1", [ws])).affectedRows);
      expect(renamed).toBe(0);
      const gone = await as(db, { userId: admin }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Gone', 'gone') as id")).id);
      await expect(as(db, { userId: member }, (tx) => tx.query("select public.delete_workspace($1, 'Gone')", [gone]))).rejects.toThrow(/not found/);
      await as(db, { userId: admin }, (tx) => tx.query("select public.delete_workspace($1, 'Gone')", [gone]));
    });

    it("keeps workspace_members derived from the team", async () => {
      const rows = await db.query<{ user_id: string; role: string }>("select user_id, role::text from public.workspace_members where workspace_id = $1", [ws]);
      expect(new Map(rows.rows.map((r) => [r.user_id, r.role]))).toEqual(new Map([[owner, "owner"], [admin, "owner"], [member, "editor"]]));
    });
  });

  describe("approvals that go live", () => {
    const request = (kind: string, requestedBy: string | null = null) =>
      as(db, { role: "service_role" }, async (tx) =>
        (await one<{ id: string }>(
          tx,
          "insert into public.approvals (workspace_id, kind, title, payload, payload_hash, estimated_cost_cents, requested_by) values ($1, $2, $3, '{}', 'h', 0, $4) returning id",
          [ws, kind, `Test ${kind}`, requestedBy],
        )).id,
      );

    it("never lets a Member approve outreach, posts, pages, journeys, experiments or ad spend", async () => {
      for (const kind of ["outreach.email", "content.publish", "page.publish", "journey.activate", "experiment.start", "ads.launch", "ads.budget"]) {
        const id = await request(kind);
        await expect(as(db, { userId: member }, (tx) => tx.query("select public.decide_approval($1, true)", [id])), kind).rejects.toThrow(/Only an Owner or Admin can approve/);
        await expect(as(db, { userId: member }, (tx) => tx.query("select public.decide_approval($1, false)", [id])), kind).rejects.toThrow(/Only an Owner or Admin can approve/);
      }
    });

    it("lets Owners and Admins approve, and a Member withdraw their own request", async () => {
      const byAdmin = await request("email.send");
      await as(db, { userId: admin }, (tx) => tx.query("select public.decide_approval($1, true)", [byAdmin]));
      const byOwner = await request("email.send");
      await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, false, 'Not now')", [byOwner]));
      const mine = await request("email.send", member);
      const status = await as(db, { userId: member }, async (tx) => (await one<{ s: string }>(tx, "select public.decide_approval($1, false, 'Withdrawn') as s", [mine])).s);
      expect(status).toBe("rejected");
    });

    it("blocks a Member even when the go-live triggers are reached directly", async () => {
      const id = await request("ads.launch");
      await expect(
        as(db, { userId: member }, (tx) => tx.query("update public.approvals set status = 'approved' where id = $1", [id])),
      ).rejects.toThrow(/permission denied|Only an Owner or Admin/);
    });

    it("tells the Owner and Admins when a Member asks, at most once an hour per approval", async () => {
      const id = await request("outreach.email", member);
      await db.query("delete from public.notifications");
      const sent = await as(db, { userId: member }, async (tx) => (await one<{ n: number }>(tx, "select public.remind_approvers($1) as n", [id])).n);
      expect(sent).toBe(2);
      const again = await as(db, { userId: member }, async (tx) => (await one<{ n: number }>(tx, "select public.remind_approvers($1) as n", [id])).n);
      expect(again).toBe(0);
      const who = await db.query<{ user_id: string }>("select user_id from public.notifications where kind = 'approval.reminder' order by user_id");
      expect(who.rows.map((r) => r.user_id).sort()).toEqual([owner, admin].sort());
      await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.remind_approvers($1)", [id]))).rejects.toThrow(/not found/);
    });

    it("sends new requests to the Owner and Admins, not Members", async () => {
      await db.query("delete from public.notifications");
      await request("email.send", member);
      const who = await db.query<{ user_id: string }>("select user_id from public.notifications where kind = 'approval.requested'");
      expect(who.rows.map((r) => r.user_id).sort()).toEqual([owner, admin].sort());
    });
  });

  describe("managing people", () => {
    it("adds people by email: straight away if they've signed in, else when they first do", async () => {
      const known = await createUser(db, "known@example.com");
      await expect(as(db, { userId: member }, (tx) => tx.query("select public.team_add('known@example.com', 'member')"))).rejects.toThrow(/Only an Owner or Admin can add people/);
      const added = await as(db, { userId: admin }, async (tx) => (await one<{ r: string }>(tx, "select public.team_add(' Known@Example.com ', 'member') as r")).r);
      expect(added).toBe("added");
      expect(await role(known)).toBe("member");
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.team_add('known@example.com', 'admin')"))).rejects.toThrow(/already on the team/);

      const invited = await as(db, { userId: admin }, async (tx) => (await one<{ r: string }>(tx, "select public.team_add('later@example.com', 'admin') as r")).r);
      expect(invited).toBe("invited");
      const adminList = await as(db, { userId: admin }, async (tx) => (await tx.query<{ email: string; user_id: string | null; role: string }>("select email, user_id, role from public.team_list()")).rows);
      expect(adminList.find((r) => r.email === "later@example.com")).toEqual({ email: "later@example.com", user_id: null, role: "admin" });
      // Members see the team but not pending invites.
      const memberList = await as(db, { userId: member }, async (tx) => (await tx.query<{ email: string }>("select email from public.team_list()")).rows.map((r) => r.email));
      expect(memberList).toContain("owner@example.com");
      expect(memberList).not.toContain("later@example.com");
      await expect(as(db, { userId: outsider }, (tx) => tx.query("select * from public.team_list()"))).rejects.toThrow(/not on the team/);

      // They sign in on a Mac: the engine admits them with the invited role.
      const later = await createUser(db, "later@example.com");
      const got = await db.query<{ r: string }>("select public.team_admit($1) as r", [later]);
      expect(got.rows[0].r).toBe("admin");
      expect((await db.query("select 1 from public.team_invites where email = 'later@example.com'")).rows).toHaveLength(0);
      await as(db, { userId: admin }, (tx) => tx.query("select public.team_remove($1)", [later]));
      await as(db, { userId: admin }, (tx) => tx.query("select public.team_remove($1)", [known]));
    });

    it("refuses Owner through add and role changes, and keeps the Admin's hands off the Owner", async () => {
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.team_add('x@example.com', 'owner')"))).rejects.toThrow(/hands over ownership/);
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.team_set_role($1, 'owner')", [member]))).rejects.toThrow(/hands over ownership/);
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.team_set_role($1, 'member')", [owner]))).rejects.toThrow(/Owner's role can't be changed/);
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.team_remove($1)", [owner]))).rejects.toThrow(/Owner can't be removed/);
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.team_transfer_ownership($1)", [admin]))).rejects.toThrow(/Only the Owner/);
      await expect(as(db, { userId: admin }, (tx) => tx.query("select public.admin_set_user_suspended($1, true)", [owner]))).rejects.toThrow(/Owner can't be suspended/);
      // Not even by writing the table from a security-definer path as an Admin.
      await expect(
        as(db, { userId: admin }, (tx) => tx.query("select public.team_set_role($1, 'admin')", [owner])),
      ).rejects.toThrow(/Owner's role can't be changed/);
      // Signed-in people can't write the table at all.
      await expect(as(db, { userId: owner }, (tx) => tx.query("update public.team_members set role = 'admin' where user_id = $1", [member]))).rejects.toThrow(/permission denied/);
      expect(await role(owner)).toBe("owner");
    });

    it("lets Owners and Admins switch people between Admin and Member, and Members nobody", async () => {
      await expect(as(db, { userId: member }, (tx) => tx.query("select public.team_set_role($1, 'member')", [admin]))).rejects.toThrow(/Only an Owner or Admin can change roles/);
      await as(db, { userId: admin }, (tx) => tx.query("select public.team_set_role($1, 'admin')", [member]));
      expect(await role(member)).toBe("admin");
      const derived = await db.query<{ role: string }>("select role::text from public.workspace_members where workspace_id = $1 and user_id = $2", [ws, member]);
      expect(derived.rows[0].role).toBe("owner");
      await as(db, { userId: owner }, (tx) => tx.query("select public.team_set_role($1, 'member')", [member]));
      expect(await role(member)).toBe("member");
      const log = await db.query<{ action: string }>("select action from public.audit_log where target_id = $1 and action = 'team.role_changed'", [member]);
      expect(log.rows).toHaveLength(2);
    });

    it("removes someone from every workspace at once", async () => {
      const temp = await createUser(db, "temp@example.com");
      await joinTeam(db, temp, "member");
      expect(await as(db, { userId: temp }, async (tx) => (await tx.query("select id from public.workspaces")).rows.length)).toBeGreaterThan(0);
      await as(db, { userId: admin }, (tx) => tx.query("select public.team_remove($1)", [temp]));
      expect(await as(db, { userId: temp }, async (tx) => (await tx.query("select id from public.workspaces")).rows.length)).toBe(0);
      expect((await db.query("select 1 from public.workspace_members where user_id = $1", [temp])).rows).toHaveLength(0);
    });
  });

  describe("exactly one Owner", () => {
    it("won't take a second Owner or lose the only one", async () => {
      await expect(db.query("update public.team_members set role = 'owner' where user_id = $1", [admin])).rejects.toThrow(/exactly one Owner/);
      await expect(db.query("update public.team_members set role = 'admin' where user_id = $1", [owner])).rejects.toThrow(/exactly one Owner/);
      await expect(db.query("delete from auth.users where id = $1", [owner])).rejects.toThrow(/exactly one Owner/);
      const owners = await db.query("select 1 from public.team_members where role = 'owner'");
      expect(owners.rows).toHaveLength(1);
    });

    it("hands ownership over: the new Owner gets everything, the old one becomes Admin", async () => {
      await expect(as(db, { userId: owner }, (tx) => tx.query("select public.team_transfer_ownership($1)", [outsider]))).rejects.toThrow(/not on the team/);
      await expect(as(db, { userId: owner }, (tx) => tx.query("select public.team_transfer_ownership($1)", [owner]))).rejects.toThrow(/someone else/);
      await expect(as(db, { userId: member }, (tx) => tx.query("select public.team_transfer_ownership($1)", [member]))).rejects.toThrow(/Only the Owner/);
      await as(db, { userId: owner }, (tx) => tx.query("select public.team_transfer_ownership($1)", [member]));
      expect(await role(member)).toBe("owner");
      expect(await role(owner)).toBe("admin");
      // The old Owner is an Admin now: hands off the new Owner.
      await expect(as(db, { userId: owner }, (tx) => tx.query("select public.team_set_role($1, 'member')", [member]))).rejects.toThrow(/Owner's role can't be changed/);
      // And back again.
      await as(db, { userId: member }, (tx) => tx.query("select public.team_transfer_ownership($1)", [owner]));
      expect(await role(owner)).toBe("owner");
      expect(await role(member)).toBe("admin");
      await as(db, { userId: owner }, (tx) => tx.query("select public.team_set_role($1, 'member')", [member]));
      const audits = await db.query("select 1 from public.audit_log where action = 'team.ownership_transferred'");
      expect(audits.rows).toHaveLength(2);
    });

    it("stops the Owner deleting their account while others are on the team", async () => {
      const blockers = await as(db, { userId: owner }, async (tx) => (await tx.query<{ slug: string }>("select slug from public.account_deletion_blockers()")).rows);
      expect(blockers.length).toBeGreaterThan(0);
      const forMember = await as(db, { userId: member }, async (tx) => (await tx.query("select * from public.account_deletion_blockers()")).rows);
      expect(forMember).toEqual([]);
    });
  });

  describe("the Admin area", () => {
    it("is for Owners and Admins only", async () => {
      for (const who of [owner, admin]) {
        await as(db, { userId: who }, (tx) => tx.query("select public.admin_overview()"));
      }
      for (const who of [member, outsider]) {
        await expect(as(db, { userId: who }, (tx) => tx.query("select public.admin_overview()"))).rejects.toThrow(/Only an Owner or Admin/);
      }
    });
  });
});

describe("joining on a Mac (team_admit)", () => {
  it("makes the first person on a new database Owner and later people Members", async () => {
    const db = await freshDatabase();
    const first = await createUser(db, "first@example.com");
    const second = await createUser(db, "second@example.com");
    const admit = async (id: string) => (await db.query<{ r: string }>("select public.team_admit($1) as r", [id])).rows[0].r;
    expect(await admit(first)).toBe("owner");
    expect(await admit(first)).toBe("owner");
    expect(await admit(second)).toBe("member");
    expect(await teamOf(db)).toEqual({ "first@example.com": "owner", "second@example.com": "member" });
  });

  it("isn't callable by signed-in people", async () => {
    const db = await freshDatabase();
    const me = await createUser(db, "me@example.com");
    await expect(as(db, { userId: me }, (tx) => tx.query("select public.team_admit($1)", [me]))).rejects.toThrow(/permission denied/);
  });
});
