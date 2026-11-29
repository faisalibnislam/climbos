// publish_due_posts with uploaded media: signed Storage links, file details
// and alt text reach the publisher. Fake fetch only; nothing leaves the test.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { BlueskyCredentials, BlueskySession, FetchLike, FetchResponse } from "@climbos/social";
import { as, createUser, freshDatabase } from "./db";
import type { Database, Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { parseKey } from "../apps/worker/src/secrets";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makePublishDuePosts } from "../apps/worker/src/tasks/publish-posts";

vi.mock("../apps/web/node_modules/server-only", () => ({}));

const KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const key = parseKey(KEY_B64);
const lines: string[] = [];
const ctx: JobContext = { log: createLog({ level: "debug", write: (l) => lines.push(l) }), attempts: 1, maxAttempts: 1 };
const STORAGE = { supabaseUrl: "https://proj.supabase.test/", secretKey: "sb_secret_test" };

let pg: PGlite;
let ws: string;
let db: Database;

const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) =>
  as(pg, { role: "service_role" }, async (tx) => (await tx.query<T>(text, args)).rows);

async function duePost(media: string[], alt: string[], meta: unknown[]) {
  const [{ id }] = await sql<{ id: string }>(
    `insert into public.content_items (workspace_id, title, body, kind, channels, scheduled_at, status, media_urls, media_alt, media_meta)
     values ($1, 'Tour', 'Take a look', 'social', '{bluesky}', now() - interval '1 minute', 'draft', $2, $3, $4) returning id`,
    [ws, media, alt, JSON.stringify(meta)],
  );
  const [{ hash }] = await sql<{ hash: string }>("select public.content_publish_hash(ci) as hash from public.content_items ci where id = $1", [id]);
  const [{ id: appr }] = await sql<{ id: string }>(
    "insert into public.approvals (workspace_id, kind, title, payload_hash, status, decided_at) values ($1, 'content.publish', 'Tour', $2, 'approved', now()) returning id",
    [ws, hash],
  );
  await sql("update public.content_items set status = 'scheduled', approval_id = $2 where id = $1", [id, appr]);
  return id;
}

type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array };
function fakeFetch(routes: [string, (c: Call) => { status?: number; json?: unknown; type?: string }][]) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, ...init };
    calls.push(call);
    const r = routes.find(([k]) => url.includes(k));
    if (!r) throw new Error(`Unexpected request to ${url}`);
    const out = r[1](call);
    const status = out.status ?? 200;
    const res: FetchResponse = {
      ok: status < 300,
      status,
      headers: { get: (n) => (n === "content-type" ? out.type ?? "application/json" : null) },
      json: async () => out.json,
      text: async () => JSON.stringify(out.json),
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer as ArrayBuffer,
    };
    return res;
  };
  return { fetch, calls };
}

const results = (id: string) => sql<{ status: string; error: string | null }>("select status, error from public.post_attempts where content_id = $1", [id]);

beforeAll(async () => {
  pg = await freshDatabase();
  const owner = await createUser(pg, "o@example.com");
  ws = await as(pg, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  db = {
    asService: (fn) => as(pg, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable)),
    asUser: (userId, fn) => as(pg, { userId }, (tx) => fn(tx as unknown as Queryable)),
  };
  process.env.CONNECTIONS_KEY = KEY_B64;
  const { seal: webSeal } = await import("../apps/web/src/lib/secrets");
  await sql(
    "insert into public.connections (workspace_id, provider, external_id, account_label, secret_ciphertext) values ($1, 'social_bluesky', 'did:plc:me', '@acme.bsky.social', $2)",
    [ws, webSeal(JSON.stringify({ network: "bluesky", did: "did:plc:me", handle: "acme.bsky.social", session: { tokenSet: {} } }))],
  );
});

beforeEach(async () => {
  lines.length = 0;
  await sql("update public.content_items set status = 'cancelled' where status = 'scheduled'");
});

/** Stands in for the OAuth client (apps/worker/src/bluesky.ts), adding the DPoP-bound header the real session would. */
const opener = (fetch: FetchLike) => async (c: BlueskyCredentials): Promise<BlueskySession> => ({
  did: c.did,
  handle: c.handle,
  pds: "https://pds.test",
  xrpc: (path, init) => fetch(`https://pds.test${path}`, { ...init, headers: { ...init?.headers, authorization: "DPoP at" } }),
});

describe("publish_due_posts with uploaded media", () => {
  it("signs uploaded files and posts a video with its description", async () => {
    const path = `ws/${ws}/0b7c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3.mp4`;
    const id = await duePost([`storage:${path}`], ["A walk round the shop"], [{ kind: "video", mime: "video/mp4", bytes: 3, duration_seconds: 20, width: 1080, height: 1920 }]);
    const blob = { $type: "blob", ref: { $link: "bafyv" }, mimeType: "video/mp4", size: 3 };
    const { fetch, calls } = fakeFetch([
      [`/storage/v1/object/sign/content-media/${path}?token=signed`, () => ({ type: "video/mp4" })],
      [`/storage/v1/object/sign/content-media/${path}`, () => ({ json: { signedURL: `/object/sign/content-media/${path}?token=signed` } })],
      ["getServiceAuth", () => ({ json: { token: "svc" } })],
      ["uploadVideo", () => ({ json: { jobStatus: { jobId: "j", did: "did:plc:me", state: "JOB_STATE_COMPLETED", blob } } })],
      ["createRecord", () => ({ json: { uri: "at://did:plc:me/app.bsky.feed.post/3v", cid: "c" } })],
    ]);
    await makePublishDuePosts({ db, connectionsKey: key, fetch, blueskySession: opener(fetch), storage: STORAGE, sleep: async () => {} })({}, ctx);
    expect(await results(id)).toEqual([{ status: "published", error: null }]);

    const sign = calls.find((c) => c.method === "POST" && c.url.includes("/object/sign/"))!;
    expect(sign.url).toBe(`https://proj.supabase.test/storage/v1/object/sign/content-media/${path}`);
    expect(sign.headers).toMatchObject({ apikey: "sb_secret_test", authorization: "Bearer sb_secret_test" });
    expect(JSON.parse(String(sign.body))).toEqual({ expiresIn: 21600 });
    // The publisher downloaded the signed link, not the storage: ref.
    expect(calls.some((c) => c.method === "GET" && c.url === `https://proj.supabase.test/storage/v1/object/sign/content-media/${path}?token=signed`)).toBe(true);
    const record = JSON.parse(String(calls.find((c) => c.url.includes("createRecord"))!.body)).record;
    expect(record.embed).toEqual({ $type: "app.bsky.embed.video", video: blob, alt: "A walk round the shop", aspectRatio: { width: 1080, height: 1920 } });
    expect(lines.join("\n")).not.toMatch(/sb_secret_test|token=signed/);
  });

  it("fails with a reason when the worker can't sign uploads", async () => {
    const id = await duePost([`storage:ws/${ws}/a.jpg`], [], []);
    const { fetch } = fakeFetch([]);
    await makePublishDuePosts({ db, connectionsKey: key, fetch, blueskySession: opener(fetch) })({}, ctx);
    expect(await results(id)).toEqual([{ status: "failed", error: expect.stringMatching(/SUPABASE_URL and SUPABASE_SECRET_KEY/) }]);
  });

  it("refuses an upload that is too big for the network before posting", async () => {
    const id = await duePost([`storage:ws/${ws}/big.jpg`], ["Big"], [{ kind: "image", mime: "image/jpeg", bytes: 3_000_000 }]);
    const { fetch, calls } = fakeFetch([
      ["/storage/v1/object/sign/", () => ({ json: { signedURL: "/object/sign/content-media/x?token=t" } })],
    ]);
    await makePublishDuePosts({ db, connectionsKey: key, fetch, blueskySession: opener(fetch), storage: STORAGE })({}, ctx);
    expect(await results(id)).toEqual([{ status: "failed", error: expect.stringMatching(/up to 2 MB/) }]);
    expect(calls.some((c) => c.url.includes("createRecord"))).toBe(false);
  });
});
