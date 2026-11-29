// publish_due_posts against the real migrations (PGlite) with a fake fetch:
// nothing reaches a real network or account.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { BlueskyCredentials, BlueskySession, FetchLike, FetchResponse } from "@climbos/social";
import { as, createUser, freshDatabase } from "./db";
import type { Database, Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { open, parseKey, seal } from "../apps/worker/src/secrets";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makePublishDuePosts } from "../apps/worker/src/tasks/publish-posts";

// The web module imports server-only, which throws outside Next.js; mock it where the web app resolves it.
vi.mock("../apps/web/node_modules/server-only", () => ({}));

const KEY_B64 = Buffer.alloc(32, 9).toString("base64");
const key = parseKey(KEY_B64);
const lines: string[] = [];
const ctx: JobContext = { log: createLog({ level: "debug", write: (l) => lines.push(l) }), attempts: 1, maxAttempts: 1 };

let pg: PGlite;
let ws: string;
let db: Database;

const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) =>
  as(pg, { role: "service_role" }, async (tx) => (await tx.query<T>(text, args)).rows);

async function duePost(channels: string[]) {
  const [{ id }] = await sql<{ id: string }>(
    `insert into public.content_items (workspace_id, title, body, kind, channels, scheduled_at, status)
     values ($1, 'Launch', 'Open Saturday #local acme.com', 'social', $2, now() - interval '1 minute', 'draft') returning id`,
    [ws, channels],
  );
  const [{ hash }] = await sql<{ hash: string }>("select public.content_publish_hash(ci) as hash from public.content_items ci where id = $1", [id]);
  const [{ id: appr }] = await sql<{ id: string }>(
    "insert into public.approvals (workspace_id, kind, title, payload_hash, status, decided_at) values ($1, 'content.publish', 'Launch', $2, 'approved', now()) returning id",
    [ws, hash],
  );
  await sql("update public.content_items set status = 'scheduled', approval_id = $2 where id = $1", [id, appr]);
  return id;
}

function fakeFetch(routes: [string, (body: string) => { status?: number; json: unknown }][]) {
  const calls: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push(url);
    const r = routes.find(([k]) => url.includes(k));
    if (!r) throw new Error(`Unexpected request to ${url}`);
    const out = r[1](String(init?.body ?? ""));
    const status = out.status ?? 200;
    const res: FetchResponse = {
      ok: status < 300,
      status,
      headers: { get: () => "application/json" },
      json: async () => out.json,
      text: async () => JSON.stringify(out.json),
      arrayBuffer: async () => new ArrayBuffer(0),
    };
    return res;
  };
  return { fetch, calls };
}

/**
 * Stands in for the OAuth client (apps/worker/src/bluesky.ts): opens the
 * stored session, can rotate it like a token refresh does, and adds the
 * DPoP-bound header the real session would.
 */
const opener =
  (fetch: FetchLike, rotate?: Record<string, unknown>) =>
  async (c: BlueskyCredentials, persist: (next: BlueskyCredentials) => Promise<void>): Promise<BlueskySession> => {
    if (rotate) await persist({ ...c, session: rotate });
    return { did: c.did, handle: c.handle, pds: "https://pds.test", xrpc: (path, init) => fetch(`https://pds.test${path}`, { ...init, headers: { ...init?.headers, authorization: "DPoP at" } }) };
  };

const state = async (id: string) =>
  (await sql<{ status: string; publish_state: string | null }>("select status, publish_state from public.content_items where id = $1", [id]))[0]!;
const attempts = (id: string) =>
  sql<{ network: string; status: string; error: string | null; platform_url: string | null }>(
    "select network, status, error, platform_url from public.post_attempts where content_id = $1 order by network",
    [id],
  );

beforeAll(async () => {
  pg = await freshDatabase();
  const owner = await createUser(pg, "o@example.com");
  ws = await as(pg, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  db = {
    asService: (fn) => as(pg, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable)),
    asUser: (userId, fn) => as(pg, { userId }, (tx) => fn(tx as unknown as Queryable)),
  };
  process.env.CONNECTIONS_KEY = KEY_B64;
  // Sealed by the web app's own code, so the worker must read the same format.
  const { seal: webSeal } = await import("../apps/web/src/lib/secrets");
  await sql(
    "insert into public.connections (workspace_id, provider, external_id, account_label, secret_ciphertext) values ($1, 'social_bluesky', 'did:plc:me', '@acme.bsky.social', $2)",
    [ws, webSeal(JSON.stringify({ network: "bluesky", did: "did:plc:me", handle: "acme.bsky.social", session: { dpopJwk: { kty: "EC" }, tokenSet: { refresh_token: "abcd-efgh-ijkl-mnop" } } }))],
  );
});

beforeEach(async () => {
  lines.length = 0;
  await sql("update public.content_items set status = 'cancelled' where status = 'scheduled'");
});

describe("secrets", () => {
  it("round-trips in the web app's format", () => {
    const s = seal("hello", key);
    expect(s.split(".")[0]).toBe("v1");
    expect(open(s, key)).toBe("hello");
    expect(() => open(s, parseKey(Buffer.alloc(32, 1).toString("base64")))).toThrow();
  });
});

describe("publish_due_posts", () => {
  it("posts to connected networks and dry-runs the rest", async () => {
    const id = await duePost(["bluesky", "threads"]);
    const { fetch, calls } = fakeFetch([["createRecord", () => ({ json: { uri: "at://did:plc:me/app.bsky.feed.post/3kq", cid: "c" } })]]);
    await makePublishDuePosts({ db, connectionsKey: key, fetch, blueskySession: opener(fetch) })({}, ctx);
    expect(await attempts(id)).toEqual([
      { network: "bluesky", status: "published", error: null, platform_url: "https://bsky.app/profile/acme.bsky.social/post/3kq" },
      { network: "threads", status: "skipped", error: "not connected", platform_url: null },
    ]);
    // Bluesky went out but Threads has no account: recorded, not published, not retried.
    expect(await state(id)).toEqual({ status: "scheduled", publish_state: "partial" });
    expect(calls.filter((c) => c.includes("createRecord"))).toHaveLength(1);
    // Nothing secret reaches the logs.
    expect(lines.join("\n")).not.toMatch(/abcd-efgh|DPoP|Open Saturday/);
  });

  it("publishes the item when every channel succeeds", async () => {
    const id = await duePost(["bluesky"]);
    const { fetch } = fakeFetch([
      ["createRecord", (body) => {
        expect(JSON.parse(body).record.text).toBe("Open Saturday #local acme.com");
        return { json: { uri: "at://did:plc:me/app.bsky.feed.post/1", cid: "c" } };
      }],
    ]);
    // A refresh during the post rotates the session; the new one is sealed back at once.
    await makePublishDuePosts({ db, connectionsKey: key, fetch, blueskySession: opener(fetch, { rotated: true }) })({}, ctx);
    expect(await state(id)).toEqual({ status: "published", publish_state: "done" });
    const [row] = await sql<{ secret_ciphertext: string }>("select secret_ciphertext from public.connections where provider = 'social_bluesky'");
    expect(JSON.parse(open(row!.secret_ciphertext, key)).session).toEqual({ rotated: true });
  });

  it("skips Bluesky when the worker can't open OAuth sessions", async () => {
    const id = await duePost(["bluesky"]);
    const { fetch, calls } = fakeFetch([]);
    await makePublishDuePosts({ db, connectionsKey: key, fetch })({}, ctx);
    expect(calls).toEqual([]);
    expect((await attempts(id))[0]).toMatchObject({ status: "skipped", error: "not connected" });
  });

  it("is a dry run without CONNECTIONS_KEY", async () => {
    const id = await duePost(["bluesky"]);
    const { fetch, calls } = fakeFetch([]);
    await makePublishDuePosts({ db, fetch })({}, ctx);
    expect(calls).toEqual([]);
    expect(await state(id)).toEqual({ status: "scheduled", publish_state: "dry_run" });
  });

  it("records a failure for retry and flags a rejected login", async () => {
    const id = await duePost(["bluesky"]);
    const { fetch } = fakeFetch([["createRecord", () => ({ status: 401, json: { error: "invalid_token" } })]]);
    await makePublishDuePosts({ db, connectionsKey: key, fetch, blueskySession: opener(fetch) })({}, ctx);
    expect(await state(id)).toEqual({ status: "scheduled", publish_state: "retrying" });
    expect((await attempts(id))[0]).toMatchObject({ status: "failed", error: expect.stringMatching(/signed climbOS out/) });
    const [conn] = await sql<{ status: string }>("select status from public.connections where provider = 'social_bluesky'");
    expect(conn!.status).toBe("error");
    await sql("update public.connections set status = 'connected', last_error = null where provider = 'social_bluesky'");
  });
});
