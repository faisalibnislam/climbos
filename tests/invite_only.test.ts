// Invite-only access (migration 20261129360000): who may get an account, demo
// requests from visitors, and the staff tools that approve them.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let founder: string;
let member: string;
let stranger: string;
let ws: string;

const one = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];
const hook = async (email: string) =>
  (await db.query<{ r: { error?: { http_code: number; message: string } } }>("select public.hook_before_user_created($1::jsonb) as r", [
    JSON.stringify({ user: { email } }),
  ])).rows[0].r;

beforeAll(async () => {
  db = await freshDatabase();
  founder = await createUser(db, "FaisalIbnIslam@gmail.com", "Faisal");
  await as(db, { userId: founder }, (tx) => tx.query("select public.claim_first_admin()"));
  member = await createUser(db, "member@acme.example");
  stranger = await createUser(db, "stranger@example.com");
  // The founder claimed the first seat, so they are the team's Owner; the member is a Member.
  await joinTeam(db, member, "member");
  ws = await as(db, { userId: founder }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Acme', 'acme') as id")).id);
});

describe("the sign-up rule", () => {
  it("is closed by default", async () => {
    const r = await db.query<{ value: unknown }>("select value from public.platform_settings where key = 'signups_open'");
    expect(r.rows[0].value).toBe(false);
  });

  it("refuses an unknown email with a plain message", async () => {
    const r = await hook("someone@new.example");
    expect(r.error?.http_code).toBe(403);
    expect(r.error?.message).toMatch(/invite-only/);
  });

  it("lets in bootstrap admin emails, any case", async () => {
    expect(await hook("faisalibnislam@GMAIL.com")).toEqual({});
  });

  it("lets in someone with a pending invite, and not once it expired", async () => {
    await db.query(
      "insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by) values ($1, 'Invitee@Acme.example', 'editor', 'h1', $2)",
      [ws, member],
    );
    expect(await hook("invitee@acme.example")).toEqual({});
    await db.query("update public.workspace_invites set expires_at = now() - interval '1 minute' where token_hash = 'h1'");
    expect((await hook("invitee@acme.example")).error).toBeDefined();
  });

  it("lets in someone added to the team by email, until the invite is cancelled", async () => {
    expect((await hook("newhire@acme.example")).error).toBeDefined();
    await as(db, { userId: founder }, (tx) => tx.query("select public.team_add('NewHire@Acme.example', 'member')"));
    expect(await hook("newhire@acme.example")).toEqual({});
    await as(db, { userId: founder }, (tx) => tx.query("select public.team_cancel_invite('newhire@acme.example')"));
    expect((await hook("newhire@acme.example")).error).toBeDefined();
  });

  it("opens to everyone when an owner turns sign-ups on", async () => {
    await db.query("update public.platform_settings set value = 'true' where key = 'signups_open'");
    expect(await hook("anyone@new.example")).toEqual({});
    await db.query("update public.platform_settings set value = 'false' where key = 'signups_open'");
  });

  it("is not callable by visitors or signed-in people", async () => {
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.hook_before_user_created('{}'::jsonb)"))).rejects.toThrow(/permission/);
    await expect(as(db, { userId: stranger }, (tx) => tx.query("select public.signup_allowed('x@y.z')"))).rejects.toThrow(/permission/);
  });

  it("my_access_allowed: the team yes, a stranger no", async () => {
    const check = (userId: string) => as(db, { userId }, async (tx) => (await one<{ a: boolean }>(tx, "select public.my_access_allowed() as a")).a);
    expect(await check(member)).toBe(true);
    expect(await check(founder)).toBe(true);
    expect(await check(stranger)).toBe(false);
  });
});

describe("demo requests", () => {
  const request = (email: string, name = "Dana Demo", company: string | null = "Dana's Bakery") =>
    as(db, { role: "anon" }, (tx) =>
      tx.query("select public.request_demo($1, $2, $3, 'https://dana.example', 'More bookings')", [name, email, company]),
    );

  it("takes a request from a visitor, and asking again updates it", async () => {
    await request("Dana@Bakery.example");
    await request("dana@bakery.example", "Dana D.");
    const rows = await db.query<{ name: string; email: string }>("select name, email from public.demo_requests where email = 'dana@bakery.example'");
    expect(rows.rows).toEqual([{ name: "Dana D.", email: "dana@bakery.example" }]);
  });

  it("checks the input", async () => {
    await expect(request("not-an-email")).rejects.toThrow(/valid email/);
    await expect(request("a@b.example", " ")).rejects.toThrow(/your name/);
  });

  it("keeps requests away from visitors and customers", async () => {
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.demo_requests"))).rejects.toThrow(/permission/);
    await expect(as(db, { userId: member }, (tx) => tx.query("select * from public.admin_list_demo_requests()"))).rejects.toThrow();
  });

  it("staff approve a request, which lets that email sign up", async () => {
    const rows = await as(db, { userId: founder }, async (tx) =>
      (await tx.query<{ id: string; email: string; status: string; total: string }>("select * from public.admin_list_demo_requests()")).rows,
    );
    const dana = rows.find((r) => r.email === "dana@bakery.example")!;
    expect(dana.status).toBe("new");
    expect((await hook("dana@bakery.example")).error).toBeDefined();

    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_handle_demo_request($1, true)", [dana.id]));
    expect(await hook("dana@bakery.example")).toEqual({});
    await expect(as(db, { userId: founder }, (tx) => tx.query("select public.admin_handle_demo_request($1, false)", [dana.id]))).rejects.toThrow(/already handled/);
    const audited = await db.query("select 1 from public.audit_log where action = 'admin.demo_approved' and platform");
    expect(audited.rows.length).toBe(1);
  });

  it("a declined request lets nobody in, and the person can ask again", async () => {
    await request("eve@nope.example", "Eve", null);
    const id = (await db.query<{ id: string }>("select id from public.demo_requests where email = 'eve@nope.example'")).rows[0].id;
    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_handle_demo_request($1, false)", [id]));
    expect((await hook("eve@nope.example")).error).toBeDefined();
    await request("eve@nope.example", "Eve");
    const open = await db.query("select 1 from public.demo_requests where email = 'eve@nope.example' and status = 'new'");
    expect(open.rows.length).toBe(1);
  });

  it("staff can allow and remove an email directly", async () => {
    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_allow_signup(' Team@Climbos.app ', 'Internal')"));
    expect(await hook("team@climbos.app")).toEqual({});
    const list = await as(db, { userId: founder }, async (tx) => (await tx.query<{ email: string }>("select * from public.admin_list_allowed_signups()")).rows);
    expect(list.map((r) => r.email)).toContain("team@climbos.app");
    await as(db, { userId: founder }, (tx) => tx.query("select public.admin_remove_allowed_signup('team@climbos.app')"));
    expect((await hook("team@climbos.app")).error).toBeDefined();
    await expect(as(db, { userId: member }, (tx) => tx.query("select public.admin_allow_signup('x@y.example')"))).rejects.toThrow();
  });
});
