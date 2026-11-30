import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let founder: string; // the seeded bootstrap email
let stranger: string; // signed up, not on the team
let support: string; // an Admin (support staff became Admins, 20261201060000)
let wsOwner: string; // an Admin (workspace owners became Admins)
let wsEditor: string; // a Member
let ws: string;

const one = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];

beforeAll(async () => {
  db = await freshDatabase();
  stranger = await createUser(db, "stranger@example.com");
  founder = await createUser(db, "FaisalIbnIslam@gmail.com", "Faisal");
  support = await createUser(db, "support@example.com", "Sam Support");
  wsOwner = await createUser(db, "owner@acme.example", "Olive Owner");
  wsEditor = await createUser(db, "editor@acme.example");
  // The founder claims the Owner seat on the empty team; the claim itself is tested on its own database below.
  await as(db, { userId: founder }, (tx) => tx.query("select public.claim_first_admin()"));
  await joinTeam(db, support, "admin");
  await joinTeam(db, wsOwner, "admin");
  await joinTeam(db, wsEditor, "member");
  ws = await as(db, { userId: wsOwner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Acme', 'acme') as id")).id);
});

describe("bootstrap", () => {
  // Its own empty database: the claim only works while the team is empty.
  let db: PGlite;
  let founder: string;
  let stranger: string;
  beforeAll(async () => {
    db = await freshDatabase();
    stranger = await createUser(db, "stranger@example.com");
    founder = await createUser(db, "FaisalIbnIslam@gmail.com", "Faisal");
  });

  it("only offers the claim to the seeded email", async () => {
    const strangerCan = await as(db, { userId: stranger }, async (tx) => (await one<{ c: boolean }>(tx, "select public.can_claim_first_admin() as c")).c);
    const founderCan = await as(db, { userId: founder }, async (tx) => (await one<{ c: boolean }>(tx, "select public.can_claim_first_admin() as c")).c);
    expect(strangerCan).toBe(false);
    expect(founderCan).toBe(true);
    await expect(as(db, { userId: stranger }, (tx) => tx.query("select public.claim_first_admin()"))).rejects.toThrow(/can't claim/);
  });

  it("lets the seeded email claim once, then nobody else", async () => {
    const role = await as(db, { userId: founder }, async (tx) => (await one<{ r: string }>(tx, "select public.claim_first_admin() as r")).r);
    expect(role).toBe("owner");
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.claim_first_admin()"))).rejects.toThrow(/can't claim/);
    const can = await as(db, { userId: founder }, async (tx) => (await one<{ c: boolean }>(tx, "select public.can_claim_first_admin() as c")).c);
    expect(can).toBe(false);
    const isAdmin = await as(db, { userId: founder }, async (tx) => (await one<{ a: boolean }>(tx, "select public.is_platform_admin() as a")).a);
    expect(isAdmin).toBe(true);
    const teamRole = await as(db, { userId: founder }, async (tx) => (await one<{ r: string }>(tx, "select public.team_role() as r")).r);
    expect(teamRole).toBe("owner");
    const audited = await db.query("select 1 from public.audit_log where action = 'admin.claimed' and platform and workspace_id is null");
    expect(audited.rows).toHaveLength(1);
  });
});

describe("non-admins", () => {
  const calls: [string, unknown[]][] = [
    ["select public.admin_overview()", []],
    ["select * from public.admin_list_users()", []],
    ["select * from public.admin_list_workspaces()", []],
    ["select public.admin_workspace_detail($1)", ["ws"]],
    ["select public.admin_set_plan($1, 'pro')", ["ws"]],
    ["select public.admin_adjust_credits($1, 100)", ["ws"]],
    ["select public.admin_set_workspace_suspended($1, true)", ["ws"]],
    ["select public.admin_set_user_suspended($1, true)", ["editor"]],
    ["select * from public.admin_list_secrets()", []],
    ["select public.admin_add_secret('openai', 'Main', 'v1.a.b.c', 'abcd')", []],
    ["select public.admin_secret_ciphertext('openai')", []],
    ["select * from public.admin_get_settings()", []],
    ["select public.admin_set_setting('signups_open', 'false')", []],
    ["select * from public.admin_audit_log()", []],
    ["select public.team_add('stranger@example.com', 'admin')", []],
    ["select public.team_set_role($1, 'member')", ["support"]],
    ["select public.team_remove($1)", ["support"]],
  ];

  it("can't call any admin function, whether off the team or a Member", async () => {
    for (const who of [stranger, wsEditor]) {
      for (const [sql, params] of calls) {
        const p = params.map((x) => (x === "ws" ? ws : x === "editor" ? wsEditor : x === "support" ? support : x));
        await expect(as(db, { userId: who }, (tx) => tx.query(sql, p)), sql).rejects.toThrow(/Only an Owner or Admin/);
      }
    }
  });

  it("can't call them signed out either", async () => {
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.admin_overview()"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.claim_first_admin()"))).rejects.toThrow(/permission denied/);
  });

  it("can't read the new tables or internal helpers", async () => {
    for (const t of ["platform_admins", "platform_settings", "platform_secrets"]) {
      await expect(as(db, { userId: stranger }, (tx) => tx.query(`select * from public.${t}`))).rejects.toThrow(/permission denied/);
    }
    await expect(
      as(db, { userId: stranger }, (tx) => tx.query("select public.write_platform_audit(null, 'admin.fake')")),
    ).rejects.toThrow(/permission denied/);
  });

  it("can't set their own suspension or plan through the tables", async () => {
    await expect(as(db, { userId: wsOwner }, (tx) => tx.query("update public.profiles set suspended_at = null where id = $1", [wsOwner]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: wsOwner }, (tx) => tx.query("update public.workspaces set plan = 'agency' where id = $1", [ws]))).rejects.toThrow(/permission denied/);
  });
});

describe("the team's Owner and Admins", () => {
  it("lists the Owner and Admins under the old platform_admins name", async () => {
    const rows = await db.query<{ user_id: string; role: string }>("select user_id, role from public.platform_admins");
    expect(new Map(rows.rows.map((r) => [r.user_id, r.role]))).toEqual(new Map([[founder, "owner"], [support, "admin"], [wsOwner, "admin"]]));
    const role = await as(db, { userId: support }, async (tx) => (await one<{ r: string }>(tx, "select public.platform_admin_role() as r")).r);
    expect(role).toBe("admin");
    const memberRole = await as(db, { userId: wsEditor }, async (tx) => (await one<{ r: string | null }>(tx, "select public.platform_admin_role() as r")).r);
    expect(memberRole).toBeNull();
  });

  it("lets Admins do what used to be platform-owner only", async () => {
    await as(db, { userId: support }, (tx) => tx.query("select public.admin_set_setting('signups_open', 'false')"));
    const rows = await as(db, { userId: support }, async (tx) => (await tx.query<{ key: string; value: unknown }>("select key, value from public.admin_get_settings()")).rows);
    expect(rows.find((r) => r.key === "signups_open")?.value).toBe(false);
  });

  it("won't let an Admin remove or demote the Owner", async () => {
    await expect(as(db, { userId: support }, (tx) => tx.query("select public.team_remove($1)", [founder]))).rejects.toThrow(/Owner can't be removed/);
    await expect(as(db, { userId: support }, (tx) => tx.query("select public.team_set_role($1, 'member')", [founder]))).rejects.toThrow(/Owner's role can't be changed/);
    const owners = await db.query("select 1 from public.platform_admins where role = 'owner'");
    expect(owners.rows).toHaveLength(1);
  });
});

describe("users", () => {
  it("searches by email or name and lists workspaces", async () => {
    const rows = await as(db, { userId: support }, async (tx) =>
      (await tx.query<{ email: string; workspaces: { slug: string; role: string }[]; total: number }>("select * from public.admin_list_users('olive')")).rows,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe("owner@acme.example");
    expect(rows[0].workspaces).toEqual([expect.objectContaining({ slug: "acme", role: "owner" })]);
    expect((rows[0] as unknown as { admin_role: string }).admin_role).toBe("admin");
    expect(Number(rows[0].total)).toBe(1);
  });

  it("takes all workspace access away from a suspended user and gives it back", async () => {
    const visible = () =>
      as(db, { userId: wsEditor }, async (tx) => (await tx.query("select id from public.workspaces where id = $1", [ws])).rows.length);
    expect(await visible()).toBe(1);
    await as(db, { userId: support }, (tx) => tx.query("select public.admin_set_user_suspended($1, true, 'spam')", [wsEditor]));
    expect(await visible()).toBe(0);
    const canEdit = await as(db, { userId: wsEditor }, async (tx) => (await one<{ e: boolean }>(tx, "select public.can_edit_workspace($1) as e", [ws])).e);
    expect(canEdit).toBe(false);
    await expect(as(db, { userId: wsEditor }, (tx) => tx.query("select public.create_workspace('Spam', 'spam')"))).rejects.toThrow(/Only an Owner or Admin/);
    await as(db, { userId: support }, (tx) => tx.query("select public.admin_set_user_suspended($1, false)", [wsEditor]));
    expect(await visible()).toBe(1);
    const log = await db.query<{ action: string }>("select action from public.audit_log where target_id = $1 and platform order by id", [wsEditor]);
    expect(log.rows.map((r) => r.action)).toEqual(["admin.user_suspended", "admin.user_unsuspended"]);
  });

  it("won't let anyone suspend the Owner, or themselves", async () => {
    await expect(as(db, { userId: support }, (tx) => tx.query("select public.admin_set_user_suspended($1, true)", [founder]))).rejects.toThrow(/Owner can't be suspended/);
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_set_user_suspended($1, true)", [founder]))).rejects.toThrow(/yourself/);
  });
});

describe("workspaces", () => {
  it("changes the plan with a free-until date and audits it", async () => {
    const until = new Date(Date.now() + 30 * 864e5).toISOString();
    // Plans and credits are money: Owners and Admins only, never Members.
    await expect(as(db, { userId: wsEditor }, (tx) => tx.query("select public.admin_set_plan($1, 'growth', $2, 'free upgrade')", [ws, until]))).rejects.toThrow(/Only an Owner or Admin/);
    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_set_plan($1, 'growth', $2, 'free upgrade')", [ws, until]));
    const w = await db.query<{ plan: string; plan_note: string; plan_free_until: Date }>("select plan, plan_note, plan_free_until from public.workspaces where id = $1", [ws]);
    expect(w.rows[0].plan).toBe("growth");
    expect(w.rows[0].plan_note).toBe("free upgrade");
    expect(w.rows[0].plan_free_until).not.toBeNull();
    const a = await db.query<{ details: { from: string; to: string } }>("select details from public.audit_log where action = 'admin.plan_changed' and workspace_id = $1", [ws]);
    expect(a.rows[0].details).toMatchObject({ from: "free", to: "growth" });
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_set_plan($1, 'platinum')", [ws]))).rejects.toThrow(/Choose/);
  });

  it("grants and removes credits through the ledger and audits them", async () => {
    await expect(as(db, { userId: wsEditor }, (tx) => tx.query("select public.admin_adjust_credits($1, 500, 'welcome')", [ws]))).rejects.toThrow(/Only an Owner or Admin/);
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_adjust_credits($1, 500)", [ws]))).rejects.toThrow(/note/);
    const bal = await as(db, { userId: founder }, async (tx) => (await one<{ b: number }>(tx, "select public.admin_adjust_credits($1, 500, 'welcome') as b", [ws])).b);
    expect(Number(bal)).toBe(500);
    const after = await as(db, { userId: founder }, async (tx) => (await one<{ b: number }>(tx, "select public.admin_adjust_credits($1, -200, 'correction') as b", [ws])).b);
    expect(Number(after)).toBe(300);
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_adjust_credits($1, -1000, 'too much')", [ws]))).rejects.toThrow(/below zero/);
    const ledger = await db.query<{ delta: number; reason: string; reference: string }>("select delta, reason, reference from public.credit_ledger where workspace_id = $1 order by id", [ws]);
    expect(ledger.rows.map((r) => [r.delta, r.reason])).toEqual([[500, "admin.grant"], [-200, "admin.remove"]]);
    expect(new Set(ledger.rows.map((r) => r.reference)).size).toBe(2);
    const memberSees = await as(db, { userId: wsOwner }, async (tx) => (await one<{ b: number }>(tx, "select public.credit_balance($1) as b", [ws])).b);
    expect(Number(memberSees)).toBe(300);
    const audits = await db.query("select 1 from public.audit_log where action like 'admin.credits_%' and workspace_id = $1", [ws]);
    expect(audits.rows).toHaveLength(2);
  });

  it("makes a suspended workspace read-only", async () => {
    await as(db, { userId: support }, (tx) => tx.query("select public.admin_set_workspace_suspended($1, true, 'chargeback')", [ws]));
    const result = await as(db, { userId: wsEditor }, async (tx) => {
      const read = (await tx.query("select workspace_id from public.business_profiles where workspace_id = $1", [ws])).rows.length;
      const edit = (await one<{ e: boolean }>(tx, "select public.can_edit_workspace($1) as e", [ws])).e;
      const wrote = (await tx.query("update public.business_profiles set goal = 'x' where workspace_id = $1", [ws])).affectedRows;
      const renamed = (await tx.query("update public.workspaces set name = 'Renamed' where id = $1", [ws])).affectedRows;
      return { read, edit, wrote, renamed };
    });
    expect(result).toEqual({ read: 1, edit: false, wrote: 0, renamed: 0 });
    await expect(
      as(db, { userId: wsOwner }, (tx) => tx.query("select public.create_invite($1, 'x@example.com', 'editor', 'hash-1')", [ws])),
    ).rejects.toThrow(/suspended/);
    await as(db, { userId: support }, (tx) => tx.query("select public.admin_set_workspace_suspended($1, false)", [ws]));
    const editAgain = await as(db, { userId: wsOwner }, async (tx) => (await one<{ e: boolean }>(tx, "select public.can_edit_workspace($1) as e", [ws])).e);
    expect(editAgain).toBe(true);
  });

  it("shows the workspace with members and balance", async () => {
    const d = await as(db, { userId: support }, async (tx) =>
      (await one<{ d: { plan: string; credit_balance: number; members: { email: string }[] } }>(tx, "select public.admin_workspace_detail($1) as d", [ws])).d,
    );
    expect(d.plan).toBe("growth");
    expect(Number(d.credit_balance)).toBe(300);
    // Everyone on the team is in every workspace.
    expect(d.members.map((m) => m.email.toLowerCase()).sort()).toEqual(["editor@acme.example", "faisalibnislam@gmail.com", "owner@acme.example", "support@example.com"]);
  });
});

describe("platform API keys", () => {
  it("stores keys without ever returning the ciphertext to a list", async () => {
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_add_secret('openai', 'Main', 'plain-key', 'abcd')"))).rejects.toThrow(/Encrypt/);
    const id = await as(db, { userId: founder }, async (tx) => (await one<{ id: string }>(tx, "select public.admin_add_secret('openai', 'Main', 'v1.iv.tag.body', 'wxyz') as id")).id);
    const rows = await as(db, { userId: support }, async (tx) => (await tx.query<Record<string, unknown>>("select * from public.admin_list_secrets()")).rows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("ciphertext");
    expect(rows[0].last4).toBe("wxyz");
    expect(JSON.stringify(rows)).not.toContain("v1.iv");

    await expect(as(db, { userId: founder }, (tx) => tx.query("select ciphertext from public.platform_secrets"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: wsOwner }, (tx) => tx.query("select * from public.platform_secrets"))).rejects.toThrow(/permission denied/);

    const c = await as(db, { userId: founder }, async (tx) => (await one<{ c: string }>(tx, "select public.admin_secret_ciphertext('openai') as c")).c);
    expect(c).toBe("v1.iv.tag.body");

    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_rotate_secret($1, 'v1.new.tag.body', '9876')", [id]));
    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_set_secret_active($1, false)", [id]));
    const none = await as(db, { userId: founder }, async (tx) => (await one<{ c: string | null }>(tx, "select public.admin_secret_ciphertext('openai') as c")).c);
    expect(none).toBeNull();
    const actions = await db.query<{ action: string }>("select action from public.audit_log where target_id = $1 order by id", [id]);
    expect(actions.rows.map((r) => r.action)).toEqual(["admin.secret_added", "admin.secret_read", "admin.secret_rotated", "admin.secret_deactivated"]);
  });
});

describe("settings and audit log", () => {
  it("lets Owners and Admins change settings and records the old value", async () => {
    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_set_setting('signups_open', 'false')"));
    const rows = await as(db, { userId: support }, async (tx) => (await tx.query<{ key: string; value: unknown }>("select key, value from public.admin_get_settings()")).rows);
    expect(rows.find((r) => r.key === "signups_open")?.value).toBe(false);
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_set_setting('bootstrap_admin_emails', '\"x@y.z\"')"))).rejects.toThrow(/list/);
  });

  it("filters the platform audit log and pages newest first", async () => {
    const all = await as(db, { userId: support }, async (tx) => (await tx.query<{ id: number; action: string }>("select id, action from public.admin_audit_log()")).rows);
    expect(all.length).toBeGreaterThan(5);
    expect(Number(all[0].id)).toBeGreaterThan(Number(all[1].id));
    const credits = await as(db, { userId: support }, async (tx) => (await tx.query<{ action: string }>("select action from public.admin_audit_log('admin.credits')")).rows);
    expect(credits.map((r) => r.action).sort()).toEqual(["admin.credits_granted", "admin.credits_removed"]);
    const inWs = await as(db, { userId: support }, async (tx) => (await tx.query<{ workspace_slug: string }>("select workspace_slug from public.admin_audit_log(null, 'acme')")).rows);
    expect(inWs.length).toBeGreaterThan(0);
    expect(inWs.every((r) => r.workspace_slug === "acme")).toBe(true);
    const byUser = await as(db, { userId: support }, async (tx) => (await tx.query<{ actor_email: string; action: string }>("select actor_email, action from public.admin_audit_log(null, null, 'owner@acme.example')")).rows);
    expect(byUser.map((r) => r.action)).toContain("workspace.created");
    const page2 = await as(db, { userId: support }, async (tx) =>
      (await tx.query<{ id: number }>("select id from public.admin_audit_log(null, null, null, $1, 2)", [all[1].id])).rows,
    );
    expect(page2.map((r) => Number(r.id))).toEqual([Number(all[2].id), Number(all[3].id)]);
  });

  it("shows platform totals", async () => {
    const o = await as(db, { userId: support }, async (tx) => (await one<{ o: Record<string, unknown> }>(tx, "select public.admin_overview() as o")).o);
    expect(o).toMatchObject({ users: 5, workspaces: 1, plans: { growth: 1 }, credits_granted_by_staff: 500, audits_run: 0, leads_stored: 0 });
  });
});
