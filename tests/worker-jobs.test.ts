// The worker's commerce_sync and livoform_import tasks against the real
// migrations (PGlite), running as the requester, with the stores and
// Livoform faked. (apps/web/src/lib/secrets.test.ts checks the worker opens
// what the web app seals.)
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { open, seal } from "../apps/worker/src/secrets";
import { makeCommerceSync } from "../apps/worker/src/tasks/commerce-sync";
import { makeLivoformImport } from "../apps/worker/src/tasks/livoform-import";

let db: PGlite;
let owner: string;
let ws: string;

const key = randomBytes(32);
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 3 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

const one = async <T>(userId: string, sql: string, args: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, args)).rows[0]!);
const svc = async <T>(sql: string, args: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, args)).rows);
const enqueue = (kind: string, payload: unknown) =>
  one<{ id: string }>(owner, "select public.enqueue_job($1, $2, $3::jsonb) as id", [ws, kind, JSON.stringify(payload)]).then((r) => r.id);
const request = (id: string) =>
  svc<{ status: string; result: Record<string, unknown> | null; error: string | null }>("select status, result, error from public.job_requests where id = $1", [id]).then((r) => r[0]!);
const connect = (provider: string, externalId: string, secret: string, settings: Record<string, unknown> = {}) =>
  one<{ id: string }>(owner, "select public.save_connection($1, $2, $3, $4, '{}', $5, $6::jsonb) as id", [ws, provider, externalId, externalId, secret, JSON.stringify(settings)]).then((r) => r.id);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19);

const wooOrder = (id: number, created: string) => ({
  id,
  status: "completed",
  currency: "GBP",
  date_created_gmt: created,
  customer_id: 7,
  billing: { email: "b@example.com" },
  discount_total: "0.00",
  shipping_total: "0.00",
  total_tax: "0.00",
  total: "20.00",
  line_items: [{ product_id: 11, variation_id: 0, name: "Candle", sku: "C-1", quantity: 2, subtotal: "20.00", total: "20.00", price: 10 }],
  refunds: [],
});

/** A WooCommerce store with two orders, no products and no customers. Records what was asked. */
function wooStore(status = 200) {
  const seen: { url: string; auth: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (status !== 200) return json({ code: "woocommerce_rest_cannot_view" }, status);
    if (url.includes("/orders")) return json([wooOrder(1, daysAgo(3)), wooOrder(2, daysAgo(2))]);
    return json([]);
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('shop', 'shop') as id")).id;
});

describe("commerce_sync", () => {
  let woo: string;

  beforeAll(async () => {
    const secret = seal(JSON.stringify({ consumerKey: "ck_x", consumerSecret: "cs_y", siteUrl: "https://shop.example.com" }), key, "connection:woocommerce");
    woo = await connect("woocommerce", "shop.example.com", secret, { siteUrl: "https://shop.example.com" });
  });

  it("syncs a WooCommerce store (v2 secret) as the requester into daily facts and the connection", async () => {
    const store = wooStore();
    const id = await enqueue("commerce_sync", { connection_id: woo });
    await makeCommerceSync({ db: workerDb(), connectionsKey: key, fetch: store.fetch })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r.error).toBeNull();
    expect(r.status).toBe("done");
    expect(r.result).toMatchObject({ orders: 2, partial: false });
    expect(String(r.result!.message)).toMatch(/^Synced 2 orders into \d+ daily numbers\.$/);
    expect(store.seen[0]!.url.startsWith("https://shop.example.com/wp-json/wc/v3/orders")).toBe(true);
    expect(store.seen[0]!.auth).toBe(`Basic ${Buffer.from("ck_x:cs_y").toString("base64")}`);

    const facts = await svc<{ metric: string; value: string }>(
      "select metric, sum(value)::text as value from public.daily_facts where workspace_id = $1 and source = 'woocommerce' and dimension = '' group by metric",
      [ws],
    );
    expect(Number(facts.find((f) => f.metric === "orders")?.value)).toBe(2);
    const [c] = await svc<{ status: string; last_error: string | null; settings: { currency: string; sync: { orders: number; facts: number } } }>(
      "select status, last_error, settings from public.connections where id = $1",
      [woo],
    );
    expect(c).toMatchObject({ status: "connected", last_error: null });
    expect(c!.settings.currency).toBe("GBP");
    expect(c!.settings.sync.orders).toBe(2);
    expect(c!.settings.sync.facts).toBe(Number(String(r.result!.message).match(/into (\d+)/)![1]));
  });

  it("builds segments from the same orders", async () => {
    const id = await enqueue("commerce_sync", { connection_id: woo, mode: "segments" });
    await makeCommerceSync({ db: workerDb(), connectionsKey: key, fetch: wooStore().fetch })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r.status).toBe("done");
    expect(r.result).toMatchObject({ orders: 2, customers: 1, message: "Built segments for 1 customers from 2 orders." });
    const [s] = await svc<{ orders: number; customers: number; currency: string; data: { since: string } }>(
      "select orders, customers, currency, data from public.customer_snapshots where connection_id = $1",
      [woo],
    );
    expect(s).toMatchObject({ orders: 2, customers: 1, currency: "GBP" });
  });

  it("records a refused key on the connection and fails for good", async () => {
    const id = await enqueue("commerce_sync", { connection_id: woo });
    await makeCommerceSync({ db: workerDb(), connectionsKey: key, fetch: wooStore(401).fetch })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r).toMatchObject({ status: "failed", error: "WooCommerce stopped giving climbOS access. Disconnect it and connect again." });
    const [c] = await svc<{ status: string; last_error: string }>("select status, last_error from public.connections where id = $1", [woo]);
    expect(c).toEqual({ status: "error", last_error: "WooCommerce stopped giving climbOS access. Disconnect it and connect again." });
  });

  it("can't open a WooCommerce secret with the wrong key, and needs CONNECTIONS_KEY", async () => {
    const id = await enqueue("commerce_sync", { connection_id: woo });
    await expect(makeCommerceSync({ db: workerDb(), connectionsKey: randomBytes(32), fetch: wooStore().fetch })({ request_id: id, workspace_id: ws }, ctx)).rejects.toThrow();
    expect((await request(id)).status).toBe("queued"); // retried later
    const id2 = await enqueue("commerce_sync", { connection_id: woo });
    await makeCommerceSync({ db: workerDb() })({ request_id: id2, workspace_id: ws }, ctx);
    expect(await request(id2)).toMatchObject({ status: "failed", error: "Store syncing isn't set up on the background worker yet." });
  });
});

describe("livoform_import", () => {
  const client = (fetch: typeof globalThis.fetch) => ({ base: "https://livoform.test", clientId: "fkc_test", fetch });

  /** One survey with two finished responses; token renewals hand out a new pair. */
  function livoform() {
    const seen: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push(url);
      if (url.endsWith("/oauth/token")) {
        const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
        return json({ access_token: `at_after_${body.refresh_token}`, refresh_token: "rt_new", expires_in: 3600 });
      }
      if (url.endsWith("/api/v2/forms")) return json({ data: [{ id: "f1", title: "Survey" }] });
      if (url.endsWith("/api/v2/forms/f1"))
        return json({
          id: "f1",
          title: "Survey",
          questions: [
            { id: "q1", type: "long-text", title: "What could we do better?" },
            { id: "q2", type: "yes-no", title: "Can we email you offers?", key: "marketing_consent" },
          ],
        });
      if (url.includes("/api/v2/forms/f1/responses"))
        return json({
          data: [
            { id: "r2", formId: "f1", submittedAt: "2026-11-21T10:00:00Z", complete: true, respondent: { email: "Bo@Example.com", name: "Bo" }, answers: [{ questionId: "q1", value: "Delivery was slow and the box was damaged." }, { questionId: "q2", value: "No" }] },
            { id: "r1", formId: "f1", submittedAt: "2026-11-20T10:00:00Z", complete: true, respondent: { email: "ana@example.com", name: "Ana" }, answers: [{ questionId: "q1", value: "Lovely staff, great service." }, { questionId: "q2", value: "Yes" }] },
          ],
          next: null,
        });
      return json({ error: { status: 404 } }, 404);
    }) as typeof globalThis.fetch;
    return { fetch, seen };
  }

  it("renews the tokens, adds contacts with consent and feedback, and records how far it got", async () => {
    const conn = await connect("livoform", "acct_1", seal(JSON.stringify({ refresh: "rt_old", access: "at_old", expiresAt: null }), key));
    const lf = livoform();
    const id = await enqueue("livoform_import", {});
    await makeLivoformImport({ db: workerDb(), connectionsKey: key, client: client(lf.fetch) })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r.error).toBeNull();
    expect(r.result).toEqual({ responses: 2, contacts: 2, feedback: 2, message: "Imported 2 responses: 2 new contacts, 2 pieces of feedback." });
    expect(lf.seen[0]).toBe("https://livoform.test/oauth/token");

    // The rotated refresh token was saved straight away (v1, as the web app seals it).
    const [{ s }] = (await svc<{ s: string }>("select secret_ciphertext as s from public.connections where id = $1", [conn])) as [{ s: string }];
    expect(JSON.parse(open(s, key))).toMatchObject({ refresh: "rt_new", access: "at_after_rt_old" });

    const people = await svc<{ email: string; consent: string; kind: string }>("select email, consent, kind from public.contacts where workspace_id = $1 order by email", [ws]);
    expect(people).toEqual([
      { email: "ana@example.com", consent: "opted_in", kind: "consumer" },
      { email: "bo@example.com", consent: "none", kind: "consumer" },
    ]);
    const fb = await svc<{ external_id: string; linked: boolean; scored: boolean }>(
      "select external_id, contact_id is not null as linked, sentiment is not null as scored from public.feedback where workspace_id = $1 and source = 'livoform' order by external_id",
      [ws],
    );
    expect(fb.map((f) => [f.external_id, f.linked])).toEqual([["f1:r1", true], ["f1:r2", true]]);
    expect(fb.every((f) => f.scored)).toBe(true);
    const [c] = await svc<{ settings: { lastImportAt: string; lastImportRunAt: string } }>("select settings from public.connections where id = $1", [conn]);
    expect(c!.settings.lastImportAt).toBe("2026-11-21T10:00:00.000Z");

    // Running again finds nothing new (the second response is at `since`).
    const again = await enqueue("livoform_import", {});
    await makeLivoformImport({ db: workerDb(), connectionsKey: key, client: client(livoform().fetch) })({ request_id: again, workspace_id: ws }, ctx);
    expect((await request(again)).result).toMatchObject({ message: "No new responses since the last import." });
  });

  it("fails for good when Livoform refuses the grant, and when it isn't set up", async () => {
    const refused = (async () => json({ error: "invalid_grant" }, 400)) as unknown as typeof globalThis.fetch;
    await svc("update public.connections set secret_ciphertext = $1 where workspace_id = $2 and provider = 'livoform'", [
      seal(JSON.stringify({ refresh: "rt_spent", access: "at", expiresAt: 0 }), key),
      ws,
    ]);
    const id = await enqueue("livoform_import", {});
    await makeLivoformImport({ db: workerDb(), connectionsKey: key, client: client(refused) })({ request_id: id, workspace_id: ws }, ctx);
    expect(await request(id)).toMatchObject({ status: "failed", error: "We couldn't reach Livoform. Try again, or reconnect it." });

    const id2 = await enqueue("livoform_import", {});
    await makeLivoformImport({ db: workerDb(), connectionsKey: key, client: { base: "https://livoform.test", clientId: null } })({ request_id: id2, workspace_id: ws }, ctx);
    expect(await request(id2)).toMatchObject({ status: "failed", error: "Importing from Livoform isn't set up on the background worker yet." });
  });
});
