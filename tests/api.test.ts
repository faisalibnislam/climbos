// API keys, rate counters and outgoing webhooks
// (supabase/migrations/20261129190000_api.sql), plus the worker's
// deliver_webhooks task, against in-memory Postgres.
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeDeliverWebhooks } from "../apps/worker/src/tasks/deliver-webhooks";
import { verifySvix } from "../apps/web/src/lib/svix";

let db: PGlite;
let owner: string;
let editor: string;
let outsider: string;
let otherAdmin: string;
let ws: string;
let otherWs: string;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const workerDb = (d: PGlite): Database => createDatabase((fn) => d.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows[0].id);
  // One team: an Admin with a second workspace, and the editor as a Member.
  // The outsider isn't on the team.
  otherAdmin = await createUser(db, "a@example.com");
  await joinTeam(db, otherAdmin, "admin");
  await joinTeam(db, editor, "member");
  otherWs = await as(db, { userId: otherAdmin }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Other', 'other') as id")).rows[0].id);
});

const createKey = (userId: string, scopes: string[] = ["read"], name = "Zapier", days: number | null = null) =>
  as(db, { userId, role: "service_role" }, async (tx) =>
    (await tx.query<{ id: string; key: string; prefix: string }>("select * from public.create_api_key($1, $2, $3, $4)", [ws, name, scopes, days])).rows[0],
  );

const resolve = (key: string) =>
  as(db, { role: "service_role" }, async (tx) =>
    (await tx.query<{ key_id: string; workspace_id: string; workspace_slug: string; scopes: string[]; rate_limit: number }>(
      "select * from public.resolve_api_key($1)",
      [sha256(key)],
    )).rows[0] ?? null,
  );

describe("API keys", () => {
  it("lets owners create a key, shown once and stored only as a hash", async () => {
    const k = await createKey(owner, ["write:contacts", "read", "read"]);
    expect(k.key).toMatch(/^cos_[0-9a-f]{64}$/);
    expect(k.prefix).toBe(k.key.slice(0, 12));
    const stored = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ key_hash: string; scopes: string[] }>("select key_hash, scopes from public.api_keys where id = $1", [k.id])).rows[0],
    );
    expect(stored.key_hash).toBe(sha256(k.key));
    expect(stored.scopes).toEqual(["read", "write:contacts"]);
    const all = JSON.stringify(await as(db, { role: "service_role" }, async (tx) => (await tx.query("select * from public.api_keys")).rows));
    expect(all).not.toContain(k.key);
  });

  it("refuses editors, outsiders, unknown scopes and bad expiry", async () => {
    // Members can't call the old owner functions at all (keys come from the admin console).
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("select * from public.create_api_key($1, 'k', array['read'])", [ws])),
    ).rejects.toThrow(/permission denied/);
    await expect(createKey(editor)).rejects.toThrow(/Only an Owner or Admin/);
    await expect(createKey(outsider)).rejects.toThrow(/Only an Owner or Admin/);
    await expect(createKey(owner, ["admin"])).rejects.toThrow(/valid scope/);
    await expect(createKey(owner, [])).rejects.toThrow(/valid scope/);
    await expect(createKey(owner, ["read"], "x", 0)).rejects.toThrow(/expire/);
  });

  it("hides the hash from owners and keys from everyone else", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select key_hash from public.api_keys"))).rejects.toThrow(/permission denied/);
    const ownerSees = await as(db, { userId: owner }, async (tx) => (await tx.query("select id, prefix from public.api_keys")).rows.length);
    expect(ownerSees).toBeGreaterThan(0);
    const editorSees = await as(db, { userId: editor }, async (tx) => (await tx.query("select id from public.api_keys")).rows.length);
    expect(editorSees).toBe(0);
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.api_keys set revoked_at = null"))).rejects.toThrow(/permission denied/);
  });

  it("resolves a live key to its workspace and scopes, and records use", async () => {
    const k = await createKey(owner, ["read", "write:deals"]);
    const r = await resolve(k.key);
    expect(r).toMatchObject({ key_id: k.id, workspace_id: ws, workspace_slug: "acme", scopes: ["read", "write:deals"], rate_limit: 120 });
    const used = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ last_used_at: string | null }>("select last_used_at from public.api_keys where id = $1", [k.id])).rows[0].last_used_at,
    );
    expect(used).not.toBeNull();
    expect(await resolve("cos_" + "0".repeat(64))).toBeNull();
  });

  it("can't be resolved by signed-in users or anon", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select * from public.resolve_api_key($1)", ["0".repeat(64)]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.resolve_api_key($1)", ["0".repeat(64)]))).rejects.toThrow(/permission denied/);
  });

  it("stops working once revoked or expired, or when the workspace is suspended", async () => {
    const k = await createKey(owner);
    await expect(as(db, { userId: editor, role: "service_role" }, (tx) => tx.query("select public.revoke_api_key($1)", [k.id]))).rejects.toThrow(/not found/);
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("select public.revoke_api_key($1)", [k.id]));
    expect(await resolve(k.key)).toBeNull();

    const e = await createKey(owner, ["read"], "Short", 1);
    expect(await resolve(e.key)).not.toBeNull();
    await as(db, { role: "service_role" }, (tx) => tx.query("update public.api_keys set expires_at = now() - interval '1 second' where id = $1", [e.id]));
    expect(await resolve(e.key)).toBeNull();

    const s = await createKey(owner);
    await as(db, { role: "service_role" }, (tx) => tx.query("update public.workspaces set suspended_at = now() where id = $1", [ws]));
    expect(await resolve(s.key)).toBeNull();
    await as(db, { role: "service_role" }, (tx) => tx.query("update public.workspaces set suspended_at = null where id = $1", [ws]));
    expect(await resolve(s.key)).not.toBeNull();
  });

  it("counts requests per key per minute", async () => {
    const k = await createKey(owner);
    const hit = (max: number) =>
      as(db, { role: "service_role" }, async (tx) =>
        (await tx.query<{ allowed: boolean; hits: number; max: number }>("select * from public.api_rate_limit_hit($1, $2)", [k.id, max])).rows[0],
      );
    expect(await hit(2)).toMatchObject({ allowed: true, hits: 1, max: 2 });
    expect(await hit(2)).toMatchObject({ allowed: true, hits: 2 });
    expect(await hit(2)).toMatchObject({ allowed: false, hits: 3 });
    await expect(as(db, { userId: owner }, (tx) => tx.query("select * from public.api_rate_limit_hit($1, 1)", [k.id]))).rejects.toThrow(/permission denied/);
  });

  it("queues lead searches for a workspace without a signed-in user", async () => {
    const id = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ id: string }>("select public.api_enqueue_job($1, 'lead_search', $2) as id", [ws, { category: "dentist", place: "Leeds" }])).rows[0].id,
    );
    const r = await as(db, { userId: owner }, async (tx) => (await tx.query<{ status: string; workspace_id: string }>("select status, workspace_id from public.job_requests where id = $1", [id])).rows[0]);
    expect(r).toEqual({ status: "queued", workspace_id: ws });
    await expect(
      as(db, { role: "service_role" }, (tx) => tx.query("select public.api_enqueue_job($1, 'site_audit', '{}')", [ws])),
    ).rejects.toThrow(/Only lead searches/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.api_enqueue_job($1, 'lead_search', '{}')", [ws]))).rejects.toThrow(/permission denied/);
  });
});

describe("webhooks", () => {
  let endpointId: string;
  let secret: string;

  it("lets owners add https endpoints with a whsec_ secret", async () => {
    const e = await as(db, { userId: owner, role: "service_role" }, async (tx) =>
      (await tx.query<{ id: string; secret: string }>("select * from public.create_webhook_endpoint($1, 'https://hooks.example.com/climbos', $2, 'CRM sync')", [ws, ["contact.created", "deal.stage_changed"]])).rows[0],
    );
    endpointId = e.id;
    secret = e.secret;
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/=]{40,}$/);
    expect(Buffer.from(secret.slice(6), "base64").length).toBe(32);
    await expect(
      as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("select * from public.create_webhook_endpoint($1, 'http://insecure.example.com')", [ws])),
    ).rejects.toThrow(/https/);
    await expect(
      as(db, { userId: editor, role: "service_role" }, (tx) => tx.query("select * from public.create_webhook_endpoint($1, 'https://x.example.com')", [ws])),
    ).rejects.toThrow(/Only an Owner or Admin/);
    await expect(
      as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("select * from public.create_webhook_endpoint($1, 'https://x.example.com', $2)", [ws, ["everything"]])),
    ).rejects.toThrow(/event types/);
  });

  it("keeps the secret away from table reads but shows it to owners on request", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select secret from public.webhook_endpoints"))).rejects.toThrow(/permission denied/);
    const again = await as(db, { userId: owner, role: "service_role" }, async (tx) => (await tx.query<{ s: string }>("select public.webhook_endpoint_secret($1) as s", [endpointId])).rows[0].s);
    expect(again).toBe(secret);
    await expect(as(db, { userId: editor, role: "service_role" }, (tx) => tx.query("select public.webhook_endpoint_secret($1)", [endpointId]))).rejects.toThrow(/not found/);
  });

  it("records a delivery when a contact is created or a deal changes stage", async () => {
    const contactId = await as(db, { userId: editor }, async (tx) =>
      (await tx.query<{ id: string }>("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Ana Lee', 'ana@smile.example') returning id", [ws])).rows[0].id,
    );
    const dealId = await as(db, { userId: editor }, async (tx) =>
      (await tx.query<{ id: string }>("insert into public.deals (workspace_id, title, contact_id) values ($1, 'Whitening', $2) returning id", [ws, contactId])).rows[0].id,
    );
    await as(db, { userId: editor }, (tx) => tx.query("update public.deals set title = 'Whitening plus' where id = $1", [dealId]));
    await as(db, { userId: editor }, (tx) => tx.query("update public.deals set stage = 'won' where id = $1", [dealId]));
    // Another workspace's contact makes no delivery here.
    await as(db, { userId: otherAdmin }, (tx) => tx.query("insert into public.contacts (workspace_id, full_name) values ($1, 'Nobody')", [otherWs]));

    const rows = await as(db, { userId: owner }, async (tx) =>
      (await tx.query<{ event_type: string; payload: { type: string; data: Record<string, unknown> } }>(
        "select event_type, payload from public.webhook_deliveries where endpoint_id = $1 order by created_at, event_type",
        [endpointId],
      )).rows,
    );
    expect(rows.map((r) => r.event_type)).toEqual(["contact.created", "deal.stage_changed"]);
    expect(rows[0].payload.data).toMatchObject({ id: contactId, email: "ana@smile.example", consent: "none" });
    expect(rows[1].payload).toMatchObject({ type: "deal.stage_changed", data: { id: dealId, from: "lead", to: "won" } });
    const editorSees = await as(db, { userId: editor }, async (tx) => (await tx.query("select id from public.webhook_deliveries")).rows.length);
    expect(editorSees).toBe(0);
  });

  it("only sends events an endpoint subscribed to, and nothing to disabled endpoints", async () => {
    const e = await as(db, { userId: owner, role: "service_role" }, async (tx) =>
      (await tx.query<{ id: string }>("select id from public.create_webhook_endpoint($1, 'https://deals.example.com', $2)", [ws, ["deal.stage_changed"]])).rows[0].id,
    );
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("update public.webhook_endpoints set enabled = false where id = $1", [endpointId]));
    await as(db, { userId: editor }, (tx) => tx.query("insert into public.contacts (workspace_id, full_name) values ($1, 'Ben')", [ws]));
    const counts = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ endpoint_id: string; n: number }>(
        "select endpoint_id, count(*)::int as n from public.webhook_deliveries where event_type = 'contact.created' group by endpoint_id",
      )).rows,
    );
    expect(counts).toEqual([{ endpoint_id: endpointId, n: 1 }]);
    expect(counts.find((c) => c.endpoint_id === e)).toBeUndefined();
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("update public.webhook_endpoints set enabled = true where id = $1", [endpointId]));
  });

  it("delivers signed webhooks from the worker and retries failures with backoff", async () => {
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("select public.send_test_webhook($1)", [endpointId]));
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    let failNext = true;
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      seen.push({ url: String(url), headers, body: String(init?.body) });
      if (failNext) {
        failNext = false;
        return new Response("nope", { status: 500 });
      }
      return new Response("ok", { status: 200 });
    };
    const deliver = makeDeliverWebhooks({ db: workerDb(db), fetch: fakeFetch as typeof fetch, lookup: async () => ["93.184.216.34"] });
    await deliver({}, { log: quiet, attempts: 1, maxAttempts: 1 });

    expect(seen.length).toBe(3);
    for (const s of seen) {
      expect(s.url).toBe("https://hooks.example.com/climbos");
      const ok = verifySvix(secret, { id: s.headers["webhook-id"]!, timestamp: s.headers["webhook-timestamp"]!, signature: s.headers["webhook-signature"]! }, s.body);
      expect(ok).toBe(true);
      expect(s.headers["svix-id"]).toBe(s.headers["webhook-id"]);
    }
    const status = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ status: string; attempts: number; next_in: number; event_type: string }>(
        "select status, attempts, extract(epoch from next_attempt_at - now())::int as next_in, event_type from public.webhook_deliveries where endpoint_id = $1 order by created_at, event_type",
        [endpointId],
      )).rows,
    );
    // The first one sent failed and waits ~5 seconds; the others went through.
    expect(status.filter((s) => s.status === "succeeded").length).toBe(2);
    const failed = status.find((s) => s.status === "pending")!;
    expect(failed.attempts).toBe(1);
    expect(failed.next_in).toBeGreaterThan(0);
    expect(failed.next_in).toBeLessThanOrEqual(5);
    const attempts = await as(db, { userId: owner }, async (tx) => (await tx.query<{ ok: boolean; status_code: number }>("select ok, status_code from public.webhook_attempts order by id")).rows);
    expect(attempts.map((a) => `${a.ok}:${a.status_code}`).sort()).toEqual(["false:500", "true:200", "true:200"]);
  });

  it("gives up after eight failed attempts", async () => {
    const d = await as(db, { userId: owner, role: "service_role" }, async (tx) => (await tx.query<{ id: string }>("select public.send_test_webhook($1) as id", [endpointId])).rows[0].id);
    const outcomes: string[] = [];
    for (let i = 0; i < 8; i++) {
      outcomes.push(
        await as(db, { role: "service_role" }, async (tx) =>
          (await tx.query<{ s: string }>("select public.record_webhook_attempt($1, false, 503, 'Service unavailable', 12) as s", [d])).rows[0].s,
        ),
      );
    }
    expect(outcomes.slice(0, 7).every((o) => o === "pending")).toBe(true);
    expect(outcomes[7]).toBe("failed");
  });

  it("refuses private addresses without sending", async () => {
    const e = await as(db, { userId: owner, role: "service_role" }, async (tx) =>
      (await tx.query<{ id: string }>("select id from public.create_webhook_endpoint($1, 'https://internal.example.com/hook')", [ws])).rows[0].id,
    );
    await as(db, { role: "service_role" }, (tx) => tx.query("update public.webhook_deliveries set status = 'failed' where status <> 'succeeded'"));
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("select public.send_test_webhook($1)", [e]));
    let called = 0;
    const deliver = makeDeliverWebhooks({
      db: workerDb(db),
      fetch: (async () => {
        called++;
        return new Response("ok");
      }) as typeof fetch,
      lookup: async () => ["10.0.0.5"],
    });
    await deliver({}, { log: quiet, attempts: 1, maxAttempts: 1 });
    expect(called).toBe(0);
    const last = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ last_error: string }>("select last_error from public.webhook_deliveries where endpoint_id = $1", [e])).rows[0],
    );
    expect(last.last_error).toMatch(/private/i);
  });

  it("lets owners remove endpoints, which removes their deliveries", async () => {
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("delete from public.webhook_endpoints where id = $1", [endpointId]));
    const left = await as(db, { role: "service_role" }, async (tx) => (await tx.query("select id from public.webhook_deliveries where endpoint_id = $1", [endpointId])).rows.length);
    expect(left).toBe(0);
  });
});

// One round trip per API request (migration 20261201012000).
describe("authenticate_api_key", () => {
  const auth = (key: string) =>
    as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ key_id: string; workspace_id: string; workspace_slug: string; scopes: string[]; allowed: boolean; hits: number; max_hits: number; reset_at: string }>(
        "select * from public.authenticate_api_key($1)",
        [sha256(key)],
      )).rows[0] ?? null,
    );
  const counters = (keyId: string) =>
    as(db, { role: "service_role" }, async (tx) =>
      Number((await tx.query<{ n: string }>("select coalesce(sum(hits), 0) as n from public.api_rate_counters where key_id = $1", [keyId])).rows[0].n),
    );

  it("resolves the key and counts the request in one call", async () => {
    const k = await createKey(owner, ["read"]);
    const first = await auth(k.key);
    expect(first).toMatchObject({ key_id: k.id, workspace_id: ws, workspace_slug: "acme", scopes: ["read"], allowed: true, hits: 1, max_hits: 120 });
    expect(new Date(first!.reset_at).getTime()).toBeGreaterThan(Date.now());
    expect(await auth(k.key)).toMatchObject({ allowed: true, hits: 2 });
    expect(await counters(k.id)).toBe(2);
  });

  it("says not allowed once the key is over its limit", async () => {
    const k = await createKey(owner);
    await as(db, { role: "service_role" }, (tx) => tx.query("update public.api_keys set rate_limit = 1 where id = $1", [k.id]));
    expect(await auth(k.key)).toMatchObject({ allowed: true, hits: 1, max_hits: 1 });
    expect(await auth(k.key)).toMatchObject({ allowed: false, hits: 2, max_hits: 1 });
  });

  it("returns nothing and counts nothing for unknown, revoked or malformed keys", async () => {
    expect(await auth("cos_" + "0".repeat(64))).toBeNull();
    const k = await createKey(owner);
    await as(db, { userId: owner, role: "service_role" }, (tx) => tx.query("select public.revoke_api_key($1)", [k.id]));
    expect(await auth(k.key)).toBeNull();
    expect(await counters(k.id)).toBe(0);
    const bad = await as(db, { role: "service_role" }, async (tx) => (await tx.query("select * from public.authenticate_api_key('not-a-hash')")).rows);
    expect(bad).toEqual([]);
  });

  it("can't be called by signed-in users or anon", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select * from public.authenticate_api_key($1)", ["0".repeat(64)]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.authenticate_api_key($1)", ["0".repeat(64)]))).rejects.toThrow(/permission denied/);
  });
});
