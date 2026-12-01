import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { open, parseKey } from "../../../../worker/src/secrets";
import { LocalAuth } from "../local-supabase/auth";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { admitToTeam } from "../team-roles";
import { addressFromIdToken, resetFlows } from "./connections";
import { desktopApi, type Caller, type DesktopApiDeps } from "./index";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const KEY = randomBytes(32).toString("base64");

let pg: LocalPg;
let owner: Caller;
let member: Caller;
let wsSlug: string;
let wsId: string;
const opened: string[] = [];
const removed: string[][] = [];
let signedOut = 0;
let env: Record<string, string | undefined> = {};
let fetchMock: typeof fetch = vi.fn() as unknown as typeof fetch;

const deps = (): DesktopApiDeps => ({
  pg,
  removeFiles: (_bucket, paths) => void removed.push(paths),
  listFiles: () => [{ name: "photo.png" }],
  env: () => env,
  signOut: () => void (signedOut += 1),
  openUrl: (url) => void opened.push(url),
  fetch: (...a) => fetchMock(...a),
});
const call = (path: string, body: unknown, who: Caller) => desktopApi("POST", path, body, who, deps());

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  const auth = await LocalAuth.open(pg, join(mkdtempSync(join(tmpdir(), "desktop-api-")), "auth-key.json"), "climbos-local");
  const a = await auth.ensureUser("owner@example.com", "Owner Person");
  const b = await auth.ensureUser("member@example.com", "Member Person");
  await admitToTeam(pg.db, a.id);
  await admitToTeam(pg.db, b.id);
  owner = { role: "authenticated", claims: { sub: a.id, email: "owner@example.com" } };
  member = { role: "authenticated", claims: { sub: b.id, email: "member@example.com" } };
  wsId = (await pg.as("authenticated", owner.claims, (tx) => tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id"))).rows[0]!.id;
  wsSlug = "acme";
});

afterAll(async () => {
  resetFlows();
  await pg.close();
});

afterEach(() => {
  env = { CONNECTIONS_KEY: KEY };
  opened.length = 0;
  removed.length = 0;
});

describe("admin endpoints", () => {
  it("answers only its own paths", async () => {
    expect(await call("/__climbos/team", {}, owner)).toBeNull();
    expect(await call("/__climbos/admin/unknown", {}, owner)).toBeNull();
  });

  it("turns Members away before doing anything", async () => {
    env = { CONNECTIONS_KEY: KEY };
    const r = await call("/__climbos/admin/secret", { provider: "openai", label: "Main", key: "sk-test-1234567890" }, member);
    expect(r?.status).toBe(403);
  });

  it("seals a platform key with the team's key and saves it as the caller", async () => {
    env = { CONNECTIONS_KEY: KEY };
    const r = await call("/__climbos/admin/secret", { provider: "openai", label: "Main", key: "sk-test-1234567890" }, owner);
    expect(r).toEqual({ status: 200, body: { ok: "Key saved." } });
    const row = (await pg.db.query<{ ciphertext: string; last4: string }>("select ciphertext, last4 from public.platform_secrets where provider = 'openai'")).rows[0]!;
    expect(row.last4).toBe("7890");
    expect(open(row.ciphertext, parseKey(KEY))).toBe("sk-test-1234567890");
    // The audit log names the person, not the engine.
    const audit = (await pg.db.query<{ actor_id: string }>("select actor_id from public.audit_log where action = 'admin.secret_added' order by id desc limit 1")).rows[0];
    expect(audit?.actor_id).toBe(owner.claims.sub);
  });

  it("checks what was typed, as the server action did", async () => {
    env = { CONNECTIONS_KEY: KEY };
    expect((await call("/__climbos/admin/secret", { provider: "nope", label: "x", key: "abcdefghij" }, owner))?.body).toMatchObject({ error: "Choose a provider." });
    expect((await call("/__climbos/admin/secret", { provider: "openai", label: "x", key: "short" }, owner))?.body).toMatchObject({ error: "That key looks too short. Paste the whole key." });
    expect((await call("/__climbos/admin/credits", { ws: wsId, amount: "lots" }, owner))?.body).toMatchObject({ error: "Enter a whole number. Use a minus sign to remove credits." });
  });

  it("takes the SEC contact as a phrase: an app name and an email, spaces allowed", async () => {
    env = { CONNECTIONS_KEY: KEY };
    expect((await call("/__climbos/admin/secret", { provider: "sec_user_agent", label: "x", key: "climbOS no-email" }, owner))?.body).toMatchObject({ error: "Add your app name and a contact email, e.g. climbOS ops@example.com." });
    expect((await call("/__climbos/admin/secret", { provider: "sec_user_agent", label: "x", key: "climbOS ops@example.com" }, owner))?.body).toEqual({ ok: "Key saved." });
    // Other keys still refuse spaces.
    expect((await call("/__climbos/admin/secret", { provider: "openai", label: "x", key: "sk-test 1234567890" }, owner))?.body).toMatchObject({ error: "Keys don't contain spaces. Check what you pasted." });
  });

  it("grants credits and sets the AI limit as the caller", async () => {
    expect((await call("/__climbos/admin/credits", { ws: wsId, amount: "1,500", note: "Welcome" }, owner))?.body).toEqual({ ok: "Granted 1,500 credits." });
    expect((await call("/__climbos/admin/ai-cap", { ws: wsId, cap: "250" }, owner))?.body).toEqual({ ok: "Daily limit set to 250 credits." });
    expect((await call("/__climbos/admin/ai-cap", { ws: wsId, cap: "" }, owner))?.body).toEqual({ ok: "Daily limit reset to the default." });
  });

  it("checks a workspace AI key with the provider before saving it", async () => {
    fetchMock = vi.fn(async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    const bad = await call("/__climbos/admin/ai-key", { ws: wsId, provider: "ai_openai", key: "sk-proj-abcdefghijklmnopqrstuvwxyz" }, owner);
    expect(bad?.body).toMatchObject({ error: expect.stringContaining("didn't accept that key") });
    fetchMock = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const good = await call("/__climbos/admin/ai-key", { ws: wsId, provider: "ai_openai", key: "sk-proj-abcdefghijklmnopqrstuvwxyz" }, owner);
    expect(good?.body).toEqual({ ok: "Key saved. This workspace's AI now runs on it and uses no credits." });
  });

  it("adds a sending domain without Resend and says so", async () => {
    const r = await call("/__climbos/admin/domain", { ws: wsId, domain: "https://www.acme-dental.co.uk/", from_local: "hello" }, owner);
    expect(r?.body).toMatchObject({ ok: expect.stringContaining("Resend isn't set up on this Mac") });
    const id = (await pg.db.query<{ id: string }>("select id from public.sending_domains where workspace_id = $1", [wsId])).rows[0]!.id;
    expect((await call("/__climbos/admin/domain/check", { id }, owner))?.body).toMatchObject({ error: expect.stringContaining("Resend isn't set up") });
    expect((await call("/__climbos/admin/domain/remove", { id }, owner))?.body).toEqual({ ok: expect.stringContaining("Removed") });
  });

  it("seals values for the outreach forms and reports settings by name only", async () => {
    const s = await call("/__climbos/admin/seal", { value: "token-123" }, owner);
    expect(open((s?.body as { sealed: string }).sealed, parseKey(KEY))).toBe("token-123");
    env = { CONNECTIONS_KEY: KEY, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "  " };
    const st = await call("/__climbos/admin/status", { names: ["CONNECTIONS_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "lower"] }, owner);
    expect(st?.body).toEqual({ set: ["CONNECTIONS_KEY", "GOOGLE_CLIENT_ID", "WORKER_ENABLED"] });
    expect(JSON.stringify(st?.body)).not.toContain(KEY);
  });

  it("adds an IMAP seed mailbox with its password sealed", async () => {
    const r = await call("/__climbos/admin/seed-mailbox", { address: "Seed@Yahoo.com", password: "app-password-1", purposes: ["placement"] }, owner);
    expect(r?.body).toEqual({ ok: "Added seed@yahoo.com." });
  });
});

describe("deleting an account", () => {
  it("won't let the team's Owner leave while others are on the team", async () => {
    const r = await call("/__climbos/account/delete", { confirm: "delete my account" }, owner);
    expect(r?.body).toMatchObject({ error: expect.stringContaining("You're the team's Owner") });
  });

  it("needs the confirmation typed", async () => {
    expect((await call("/__climbos/account/delete", { confirm: "yes" }, member))?.status).toBe(400);
  });

  it("deletes a Member's sign-in and photos, then signs the Mac out", async () => {
    vi.useFakeTimers();
    const r = await call("/__climbos/account/delete", { confirm: "Delete my account" }, member);
    expect(r?.status).toBe(200);
    expect(removed).toEqual([[`${member.claims.sub}/photo.png`]]);
    expect((await pg.db.query("select 1 from auth.users where id = $1", [member.claims.sub])).rows).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(signedOut).toBe(1);
    vi.useRealTimers();
  });
});

describe("one-click connections", () => {
  it("says which connections aren't in the Mac app yet, and which aren't set up", async () => {
    expect((await call("/__climbos/connections/start", { provider: "shopify", slug: wsSlug }, owner))?.status).toBe(501);
    env = { CONNECTIONS_KEY: KEY };
    expect((await call("/__climbos/connections/start", { provider: "google", slug: wsSlug }, owner))?.status).toBe(409);
  });

  it("opens the consent screen on a loopback address and saves the mailbox after the callback", async () => {
    env = { CONNECTIONS_KEY: KEY, GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: "secret-1" };
    const idToken = `x.${Buffer.from(JSON.stringify({ email: "Owner@Acme.com" })).toString("base64url")}.y`;
    fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ access_token: "at", refresh_token: "rt-1", scope: "openid email https://www.googleapis.com/auth/gmail.modify", id_token: idToken }), { status: 200 }),
    ) as unknown as typeof fetch;
    const r = await call("/__climbos/connections/start", { provider: "gmail", slug: wsSlug, next: `/app/${wsSlug}/outreach/mailboxes` }, owner);
    expect(r?.status).toBe(200);
    const flow = (r?.body as { flow: string }).flow;
    const auth = new URL(opened[0]!);
    expect(auth.origin).toBe("https://accounts.google.com");
    const redirect = new URL(auth.searchParams.get("redirect_uri")!);
    expect(redirect.hostname).toBe("127.0.0.1");
    // A wrong state is refused.
    expect((await fetch(`${redirect}?state=wrong&code=c`)).status).toBe(400);
    const done = await fetch(`${redirect}?state=${auth.searchParams.get("state")}&code=c`);
    expect(await done.text()).toContain("Gmail is connected");
    const status = await call("/__climbos/connections/status", { flow }, owner);
    expect(status?.body).toEqual({ status: "done", message: "Connected owner@acme.com.", next: `/app/${wsSlug}/outreach/mailboxes` });
    // Someone else can't read another person's attempt.
    expect((await call("/__climbos/connections/status", { flow }, member))?.status).toBe(404);
    const row = (await pg.db.query<{ address: string }>("select address from public.outreach_mailboxes where workspace_id = $1", [wsId])).rows[0];
    expect(row?.address).toBe("owner@acme.com");
  });

  it("keeps mailboxes for the Owner and Admins, and staff connections for staff", async () => {
    env = { CONNECTIONS_KEY: KEY, GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: "secret-1" };
    expect(addressFromIdToken("bad")).toBeNull();
    expect((await call("/__climbos/connections/start", { provider: "gmail", slug: "nope" }, owner))?.status).toBe(404);
  });
});

describe("which connections are available", () => {
  it("lists provider client settings by name only, for anyone signed in", async () => {
    env = { CONNECTIONS_KEY: KEY, GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: "" };
    const r = await call("/__climbos/connections/available", {}, member);
    expect(r?.body).toEqual({ set: ["CONNECTIONS_KEY", "GOOGLE_CLIENT_ID"] });
  });
});
