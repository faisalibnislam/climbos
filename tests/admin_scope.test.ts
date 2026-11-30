import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

// supabase/migrations/20261129290000_admin_scope.sql: staff-run setup tools,
// business profile defaults and platform limit defaults.

let db: PGlite;
// Team roles (20261201060000): one team-wide role per person.
let founder: string; // the team's Owner (bootstrap email)
let support: string; // an Admin
let owner: string; // a Member (there are no per-workspace owners any more)
let editor: string; // a Member
let ws: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const q = async <T>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;
const platformAudit = async (action: string) =>
  (await db.query<{ workspace_id: string | null; actor_id: string }>("select workspace_id, actor_id from public.audit_log where platform and action = $1", [action])).rows;

type Setup = {
  api_keys: { id: string; prefix: string; revoked_at: string | null; created_by_email: string | null }[];
  webhook_endpoints: { id: string; url: string; enabled: boolean }[];
  webhook_deliveries: { event_type: string }[];
  ai: { daily_credit_cap: number | null; cap: number; used_today: number; own_key: { provider: string; last4: string } | null };
  sending_domains: { id: string; domain: string; status: string; provider_id: string | null; records: unknown[] }[];
  connections: { provider: string; status: string }[];
};
const setup = async (who: string) => (await one<{ s: Setup }>({ userId: who }, "select public.admin_workspace_setup($1) as s", [ws])).s;

beforeAll(async () => {
  db = await freshDatabase();
  founder = await createUser(db, "faisalibnislam@gmail.com", "Faisal");
  support = await createUser(db, "support@example.com", "Sam");
  owner = await createUser(db, "owner@acme.example", "Olive");
  editor = await createUser(db, "editor@acme.example");
  await q({ userId: founder }, "select public.claim_first_admin()");
  await joinTeam(db, support, "admin");
  await joinTeam(db, owner, "member");
  await joinTeam(db, editor, "member");
  ws = (await one<{ id: string }>({ userId: founder }, "select public.create_workspace('Acme', 'acme') as id")).id;
});

describe("access", () => {
  const calls: [string, unknown[]][] = [
    ["select public.admin_workspace_setup($1)", ["ws"]],
    ["select * from public.admin_create_api_key($1, 'k', array['read'])", ["ws"]],
    ["select public.admin_revoke_api_key(gen_random_uuid())", []],
    ["select * from public.admin_create_webhook_endpoint($1, 'https://hooks.example.com')", ["ws"]],
    ["select public.admin_set_webhook_endpoint_enabled(gen_random_uuid(), true)", []],
    ["select public.admin_delete_webhook_endpoint(gen_random_uuid())", []],
    ["select public.admin_webhook_endpoint_secret(gen_random_uuid())", []],
    ["select public.admin_send_test_webhook(gen_random_uuid())", []],
    ["select public.admin_set_ai_daily_cap($1, 5)", ["ws"]],
    ["select public.admin_save_ai_key($1, 'ai_openai', 'Own', 'v1.sealed.secret.value', 'abcd')", ["ws"]],
    ["select public.admin_remove_ai_key($1)", ["ws"]],
    ["select public.admin_add_sending_domain($1, 'mail.acme.test')", ["ws"]],
    ["select public.admin_record_sending_domain(gen_random_uuid(), 'd_1', 'pending')", []],
    ["select * from public.admin_remove_sending_domain(gen_random_uuid())", []],
  ];

  it("refuses Members, who have no Admin area", async () => {
    for (const who of [owner, editor]) {
      for (const [sql, params] of calls) {
        const p = params.map((x) => (x === "ws" ? ws : x));
        await expect(q({ userId: who }, sql, p), sql).rejects.toThrow(/Only an Owner or Admin/);
      }
    }
  });

  it("refuses visitors and keeps the helper off the API", async () => {
    await expect(q({ role: "anon" }, "select public.admin_workspace_setup($1)", [ws])).rejects.toThrow(/permission denied/);
    await expect(q({ role: "anon" }, "select public.platform_defaults()")).rejects.toThrow(/permission denied/);
    await expect(q({ userId: support }, "select public.admin_require_workspace($1)", [ws])).rejects.toThrow(/permission denied/);
  });

  it("keeps creating and revealing credentials to Owners and Admins", async () => {
    await expect(q({ userId: editor }, "select * from public.admin_create_api_key($1, 'k', array['read'])", [ws])).rejects.toThrow(/Only an Owner or Admin/);
    await expect(q({ userId: editor }, "select * from public.admin_create_webhook_endpoint($1, 'https://hooks.example.com')", [ws])).rejects.toThrow(/Only an Owner or Admin/);
    await expect(q({ userId: editor }, "select public.admin_save_ai_key($1, 'ai_openai', 'Own', 'v1.sealed.secret.value', 'abcd')", [ws])).rejects.toThrow(/Only an Owner or Admin/);
  });

  it("says when the workspace doesn't exist", async () => {
    await expect(q({ userId: founder }, "select public.admin_workspace_setup(gen_random_uuid())")).rejects.toThrow(/Workspace not found/);
    await expect(q({ userId: founder }, "select * from public.admin_create_api_key(gen_random_uuid(), 'k', array['read'])")).rejects.toThrow(/Workspace not found/);
  });
});

describe("API keys", () => {
  it("creates a working key on the workspace's behalf, shown once, and audits it", async () => {
    const k = await one<{ id: string; key: string; prefix: string }>({ userId: founder }, "select * from public.admin_create_api_key($1, 'Zapier', array['read', 'write:contacts'], 30)", [ws]);
    expect(k.key).toMatch(/^cos_[0-9a-f]{64}$/);
    expect(k.prefix).toBe(k.key.slice(0, 12));
    const hash = createHash("sha256").update(k.key).digest("hex");
    const resolved = await q<{ workspace_id: string }>({ role: "service_role" }, "select * from public.resolve_api_key($1)", [hash]);
    expect(resolved[0]?.workspace_id).toBe(ws);
    // The workspace owner sees it in the table too, without the hash.
    const s = await setup(support);
    expect(s.api_keys).toEqual([expect.objectContaining({ id: k.id, prefix: k.prefix, revoked_at: null, created_by_email: "faisalibnislam@gmail.com" })]);
    expect(JSON.stringify(s)).not.toContain(hash);
    expect(await platformAudit("admin.api_key_created")).toEqual([{ workspace_id: ws, actor_id: founder }]);
  });

  it("validates like the owner function", async () => {
    await expect(q({ userId: founder }, "select * from public.admin_create_api_key($1, '', array['read'])", [ws])).rejects.toThrow(/name/);
    await expect(q({ userId: founder }, "select * from public.admin_create_api_key($1, 'x', array['admin'])", [ws])).rejects.toThrow(/valid scope/);
    await expect(q({ userId: founder }, "select * from public.admin_create_api_key($1, 'x', array['read'], 0)", [ws])).rejects.toThrow(/1 to 3650/);
  });

  it("lets support revoke a key", async () => {
    const [k] = (await setup(founder)).api_keys;
    await q({ userId: support }, "select public.admin_revoke_api_key($1)", [k!.id]);
    expect((await setup(founder)).api_keys[0]!.revoked_at).not.toBeNull();
    expect(await platformAudit("admin.api_key_revoked")).toEqual([{ workspace_id: ws, actor_id: support }]);
    await expect(q({ userId: support }, "select public.admin_revoke_api_key(gen_random_uuid())")).rejects.toThrow(/not found/);
  });
});

describe("webhooks", () => {
  let endpoint: string;

  it("adds an endpoint and returns its signing secret once", async () => {
    const e = await one<{ id: string; secret: string }>(
      { userId: founder },
      "select * from public.admin_create_webhook_endpoint($1, 'https://hooks.example.com/climbos', array['contact.created'], 'CRM')",
      [ws],
    );
    endpoint = e.id;
    expect(e.secret).toMatch(/^whsec_/);
    await expect(q({ userId: founder }, "select * from public.admin_create_webhook_endpoint($1, 'http://insecure.example.com')", [ws])).rejects.toThrow(/https/);
    const s = await setup(support);
    expect(s.webhook_endpoints).toEqual([expect.objectContaining({ id: endpoint, enabled: true })]);
    expect(JSON.stringify(s)).not.toContain(e.secret);
  });

  it("reveals the secret only to Owners and Admins, auditing each read", async () => {
    await expect(q({ userId: editor }, "select public.admin_webhook_endpoint_secret($1)", [endpoint])).rejects.toThrow(/Only an Owner or Admin/);
    const { s } = await one<{ s: string }>({ userId: founder }, "select public.admin_webhook_endpoint_secret($1) as s", [endpoint]);
    expect(s).toMatch(/^whsec_/);
    expect(await platformAudit("admin.webhook_secret_read")).toHaveLength(1);
  });

  it("pauses, tests and deletes as support", async () => {
    await q({ userId: support }, "select public.admin_set_webhook_endpoint_enabled($1, false)", [endpoint]);
    expect((await setup(founder)).webhook_endpoints[0]!.enabled).toBe(false);
    await q({ userId: support }, "select public.admin_send_test_webhook($1)", [endpoint]);
    expect((await setup(founder)).webhook_deliveries.map((d) => d.event_type)).toEqual(["webhook.test"]);
    await q({ userId: support }, "select public.admin_delete_webhook_endpoint($1)", [endpoint]);
    expect((await setup(founder)).webhook_endpoints).toEqual([]);
    await expect(q({ userId: support }, "select public.admin_delete_webhook_endpoint($1)", [endpoint])).rejects.toThrow(/not found/);
    expect(await platformAudit("admin.webhook_endpoint_deleted")).toHaveLength(1);
  });
});

describe("AI", () => {
  it("sets the daily cap, which the workspace then works within", async () => {
    await q({ userId: support }, "select public.admin_set_ai_daily_cap($1, 7)", [ws]);
    const cap = await one<{ c: number }>({ userId: owner }, "select public.ai_daily_cap($1) as c", [ws]);
    expect(cap.c).toBe(7);
    expect((await setup(support)).ai).toEqual(expect.objectContaining({ daily_credit_cap: 7, cap: 7, used_today: 0 }));
    await expect(q({ userId: support }, "select public.admin_set_ai_daily_cap($1, -1)", [ws])).rejects.toThrow(/between 0 and 100000/);
    await q({ userId: support }, "select public.admin_set_ai_daily_cap($1, null)", [ws]);
    expect((await setup(support)).ai).toEqual(expect.objectContaining({ daily_credit_cap: null, cap: 100 }));
  });

  it("saves and removes the workspace's own key without exposing it", async () => {
    await q({ userId: founder }, "select public.admin_save_ai_key($1, 'ai_openai', 'OpenAI', 'v1.sealed.secret.value', 'wxyz')", [ws]);
    await q({ userId: founder }, "select public.admin_save_ai_key($1, 'ai_anthropic', 'Anthropic', 'v1.sealed.secret.value', 'abcd')", [ws]);
    const s = await setup(support);
    expect(s.ai.own_key).toEqual(expect.objectContaining({ provider: "ai_anthropic", last4: "abcd" }));
    expect(JSON.stringify(s)).not.toContain("v1.sealed.secret.value");
    const providers = await q<{ provider: string }>({ role: "service_role" }, "select provider from public.connections where workspace_id = $1 and provider like 'ai_%'", [ws]);
    expect(providers.map((r) => r.provider)).toEqual(["ai_anthropic"]);
    await expect(q({ userId: founder }, "select public.admin_save_ai_key($1, 'ai_gemini', 'x', 'v1.sealed.secret.value', 'abcd')", [ws])).rejects.toThrow(/Unsupported/);
    await q({ userId: support }, "select public.admin_remove_ai_key($1)", [ws]);
    expect((await setup(support)).ai.own_key).toBeNull();
    expect(await platformAudit("admin.ai_key_removed")).toEqual([{ workspace_id: ws, actor_id: support }]);
  });
});

describe("sending domains", () => {
  let domain: string;

  it("adds a domain, normalised, and refuses duplicates and nonsense", async () => {
    const { id } = await one<{ id: string }>({ userId: support }, "select public.admin_add_sending_domain($1, ' Mail.Acme.test ', 'Hello') as id", [ws]);
    domain = id;
    expect((await setup(founder)).sending_domains).toEqual([expect.objectContaining({ domain: "mail.acme.test", status: "not_started" })]);
    await expect(q({ userId: support }, "select public.admin_add_sending_domain($1, 'mail.acme.test')", [ws])).rejects.toThrow(/already added/);
    await expect(q({ userId: support }, "select public.admin_add_sending_domain($1, 'not a domain')", [ws])).rejects.toThrow(/yourbusiness\.com/);
  });

  it("records what Resend says, and verified addresses become the From address", async () => {
    await q({ userId: support }, "select public.admin_record_sending_domain($1, 'd_1', 'pending', $2)", [domain, JSON.stringify([{ type: "TXT", name: "x", value: "y" }])]);
    let row = (await setup(founder)).sending_domains[0]!;
    expect(row).toEqual(expect.objectContaining({ status: "pending", provider_id: "d_1" }));
    expect(row.records).toHaveLength(1);
    await expect(q({ userId: support }, "select public.admin_record_sending_domain($1, 'd_1', 'great')", [domain])).rejects.toThrow(/Unknown domain status/);
    await q({ userId: support }, "select public.admin_record_sending_domain($1, null, 'verified')", [domain]);
    row = (await setup(founder)).sending_domains[0]!;
    expect(row).toEqual(expect.objectContaining({ status: "verified", provider_id: "d_1" }));
    const from = await one<{ f: string }>({ role: "service_role" }, "select public.workspace_from_address($1) as f", [ws]);
    expect(from.f).toBe("hello@mail.acme.test");
  });

  it("removes a domain and hands back the provider id to clean up", async () => {
    const r = await one<{ domain: string; provider_id: string }>({ userId: support }, "select * from public.admin_remove_sending_domain($1)", [domain]);
    expect(r).toEqual({ domain: "mail.acme.test", provider_id: "d_1" });
    expect((await setup(founder)).sending_domains).toEqual([]);
    expect(await platformAudit("admin.sending_domain_removed")).toHaveLength(1);
  });
});

describe("integrations", () => {
  it("lists connections without their secrets", async () => {
    await q({ role: "service_role" }, "insert into public.connections (workspace_id, provider, external_id, account_label, secret_ciphertext) values ($1, 'livoform', 'acct', 'Acme forms', 'v1.top.secret.blob')", [ws]);
    const s = await setup(support);
    expect(s.connections).toEqual([expect.objectContaining({ provider: "livoform", status: "connected" })]);
    expect(JSON.stringify(s)).not.toContain("top.secret");
  });
});

describe("business profile defaults", () => {
  it("lets owners and editors save sender details, with sane limits", async () => {
    await q({ userId: editor }, "update public.business_profiles set sender_name = 'Acme Dental', postal_address = '1 High St, Leeds LS1 1AA', time_zone = 'Europe/London' where workspace_id = $1", [ws]);
    const row = await one<{ sender_name: string; time_zone: string }>({ userId: owner }, "select sender_name, time_zone from public.business_profiles where workspace_id = $1", [ws]);
    expect(row).toEqual({ sender_name: "Acme Dental", time_zone: "Europe/London" });
    await expect(q({ userId: owner }, "update public.business_profiles set postal_address = 'x' where workspace_id = $1", [ws])).rejects.toThrow(/check constraint/);
    await expect(q({ userId: owner }, "update public.business_profiles set time_zone = 'not a zone; drop' where workspace_id = $1", [ws])).rejects.toThrow(/check constraint/);
    await expect(q({ userId: owner }, "update public.business_profiles set sender_name = '   ' where workspace_id = $1", [ws])).rejects.toThrow(/check constraint/);
  });

  it("shows sender details in a published page's footer only", async () => {
    expect(await q({ role: "anon" }, "select * from public.get_published_page_footer('acme', 'offer')")).toEqual([]);
    await db.transaction(async (tx) => {
      await tx.exec("set local session_replication_role = replica");
      await tx.query(
        "insert into public.landing_pages (workspace_id, slug, title, status, data, published_data) values ($1, 'offer', 'Offer', 'published', '{}', '{}')",
        [ws],
      );
    });
    expect(await q({ role: "anon" }, "select * from public.get_published_page_footer('acme', 'offer')")).toEqual([
      { sender_name: "Acme Dental", postal_address: "1 High St, Leeds LS1 1AA" },
    ]);
  });
});

describe("platform defaults", () => {
  it("are seeded and readable by any signed-in person", async () => {
    const { d } = await one<{ d: Record<string, unknown> }>({ userId: editor }, "select public.platform_defaults() as d");
    expect(d).toEqual({ journey_daily_cap: 50, outreach_daily_max: 100, quiet_hours_default: { start: 21, end: 8 } });
  });

  it("only Owners and Admins change them, within limits", async () => {
    await expect(q({ userId: editor }, "select public.admin_set_setting('journey_daily_cap', '80')")).rejects.toThrow(/Only an Owner or Admin/);
    await expect(q({ userId: founder }, "select public.admin_set_setting('journey_daily_cap', '0')")).rejects.toThrow(/1 to 10000/);
    await expect(q({ userId: founder }, "select public.admin_set_setting('journey_daily_cap', '2.5')")).rejects.toThrow(/whole number/);
    await expect(q({ userId: founder }, "select public.admin_set_setting('outreach_daily_max', '500')")).rejects.toThrow(/1 to 100/);
    await expect(q({ userId: founder }, "select public.admin_set_setting('quiet_hours_default', '{\"start\": 25, \"end\": 8}')")).rejects.toThrow(/0 to 23/);
    await q({ userId: founder }, "select public.admin_set_setting('journey_daily_cap', '80')");
    await q({ userId: founder }, "select public.admin_set_setting('quiet_hours_default', '{\"start\": 20, \"end\": 7}')");
    const { d } = await one<{ d: Record<string, unknown> }>({ userId: owner }, "select public.platform_defaults() as d");
    expect(d).toEqual(expect.objectContaining({ journey_daily_cap: 80, quiet_hours_default: { start: 20, end: 7 } }));
    // Customers still can't touch the table itself.
    await expect(q({ userId: owner }, "update public.platform_settings set value = '9999' where key = 'journey_daily_cap'")).rejects.toThrow(/permission denied/);
  });
});
