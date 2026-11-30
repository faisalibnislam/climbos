import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const SERVICE: Who = { role: "service_role" };

const one = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0]);
const all = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const run = (who: Who, sql: string, args: unknown[] = []) => as(db, who, (tx) => tx.query(sql, args));

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

/** A scheduled post whose approved time has come (set up as the service role, the way an approval would). */
async function duePost(workspace: string, channels = ["bluesky", "x"], minutesAgo = 1) {
  const id = (
    await one<{ id: string }>(
      SERVICE,
      `insert into public.content_items (workspace_id, title, body, kind, channels, channel_text, scheduled_at, status, media_urls, media_alt)
       values ($1, 'Launch', 'We are open on Saturday.', 'social', $2, '{"x": "Open Saturday!"}', now() - make_interval(mins => $3), 'draft',
               '{https://cdn.acme.test/a.jpg}', '{"A shop front"}') returning id`,
      [workspace, channels, minutesAgo],
    )
  ).id;
  const { hash } = await one<{ hash: string }>(SERVICE, "select public.content_publish_hash(ci) as hash from public.content_items ci where id = $1", [id]);
  const appr = (
    await one<{ id: string }>(
      SERVICE,
      `insert into public.approvals (workspace_id, kind, title, payload, payload_hash, status, decided_at)
       values ($1, 'content.publish', 'Schedule post: Launch', jsonb_build_object('content_id', $2::text), $3, 'approved', now()) returning id`,
      [workspace, id, hash],
    )
  ).id;
  await run(SERVICE, "update public.content_items set status = 'scheduled', approval_id = $2 where id = $1", [id, appr]);
  return id;
}

type Claimed = { content_id: string; workspace_id: string; channels: string[]; texts: Record<string, string>; media_urls: string[]; media_alt: string[]; done_networks: string[] };
const claim = (max = 10, lease = "5 minutes") => all<Claimed>(SERVICE, "select * from public.claim_due_posts($1, $2::interval)", [max, lease]);
const mark = async (id: string, results: unknown[]) =>
  (await one<{ s: string }>(SERVICE, "select public.mark_post_result($1, $2::jsonb) as s", [id, JSON.stringify(results)])).s;
const item = (id: string) =>
  one<{ status: string; publish_state: string | null; publish_lease_until: string | null; published_at: string | null }>(
    SERVICE,
    "select status, publish_state, publish_lease_until, published_at from public.content_items where id = $1",
    [id],
  );
const attempts = (id: string) =>
  all<{ network: string; status: string; attempt_count: number; platform_url: string | null; error: string | null }>(
    SERVICE,
    "select network, status, attempt_count, platform_url, error from public.post_attempts where content_id = $1 order by network",
    [id],
  );
/** Lets a backed-off item be claimed again. */
const expireLease = (id: string) => run(SERVICE, "update public.content_items set publish_lease_until = now() - interval '1 second' where id = $1", [id]);
/** Nothing else is due between tests. */
const clearDue = () => run(SERVICE, "update public.content_items set status = 'cancelled' where status = 'scheduled'");

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await newWorkspace(owner, "acme");
  // Both workspaces belong to the one team (the owner is its Owner, the viewer a Member); the rival is on no team.
  rivalWs = await newWorkspace(owner, "rival");
  await run(SERVICE, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

describe("claim_due_posts", () => {
  it("claims due, approved posts once, with per-channel text and alt text", async () => {
    await clearDue();
    const id = await duePost(ws);
    const later = await duePost(ws, ["x"], -60); // an hour from now
    const first = await claim();
    expect(first.map((c) => c.content_id)).toEqual([id]);
    expect(first[0]).toMatchObject({
      workspace_id: ws,
      channels: ["bluesky", "x"],
      texts: { bluesky: "We are open on Saturday.", x: "Open Saturday!" },
      media_alt: ["A shop front"],
      done_networks: [],
    });
    expect((await item(id)).publish_lease_until).not.toBeNull();
    // Leased: a second runner gets nothing.
    expect(await claim()).toEqual([]);
    expect((await item(later)).publish_lease_until).toBeNull();
  });

  it("skips posts whose approval no longer matches", async () => {
    await clearDue();
    const id = await duePost(ws, ["bluesky"]);
    await run(SERVICE, "update public.approvals set payload_hash = 'other' where id = (select approval_id from public.content_items where id = $1)", [id]);
    expect(await claim()).toEqual([]);
  });

  it("respects max and checks its inputs", async () => {
    await clearDue();
    await duePost(ws, ["x"]);
    await duePost(rivalWs, ["x"]);
    expect(await claim(1)).toHaveLength(1);
    expect(await claim(1)).toHaveLength(1);
    await expect(claim(0)).rejects.toThrow(/max_items/);
    await expect(claim(5, "1 second")).rejects.toThrow(/lease/);
  });

  it("is only for the service role", async () => {
    await expect(run({ userId: owner }, "select * from public.claim_due_posts(10, '5 minutes')")).rejects.toThrow(/permission denied/);
    await expect(run({ role: "anon" }, "select * from public.claim_due_posts(10, '5 minutes')")).rejects.toThrow(/permission denied/);
    const id = await duePost(ws, ["x"]);
    await expect(run({ userId: owner }, "select public.mark_post_result($1, '[]')", [id])).rejects.toThrow(/permission denied/);
  });
});

describe("mark_post_result", () => {
  it("publishes the item only when every channel succeeded", async () => {
    await clearDue();
    const id = await duePost(ws, ["bluesky", "x"]);
    await claim();
    const state = await mark(id, [
      { network: "bluesky", status: "published", post_id: "at://did:plc:1/app.bsky.feed.post/3k", url: "https://bsky.app/profile/acme/post/3k" },
      { network: "x", status: "failed", error: "X said no (503)." },
    ]);
    expect(state).toBe("retrying");
    expect(await item(id)).toMatchObject({ status: "scheduled", publish_state: "retrying" });
    expect(await attempts(id)).toMatchObject([
      { network: "bluesky", status: "published", attempt_count: 1, platform_url: "https://bsky.app/profile/acme/post/3k" },
      { network: "x", status: "failed", attempt_count: 1, error: "X said no (503)." },
    ]);

    // Backed off: not claimable until the lease passes; then Bluesky is reported done.
    expect(await claim()).toEqual([]);
    await expireLease(id);
    const [again] = await claim();
    expect(again.done_networks).toEqual(["bluesky"]);

    // A late duplicate for Bluesky can't overwrite the success.
    expect(await mark(id, [{ network: "x", status: "published", post_id: "155", url: "https://x.com/acme/status/155" }, { network: "bluesky", status: "failed", error: "dup" }])).toBe("done");
    const done = await item(id);
    expect(done).toMatchObject({ status: "published", publish_state: "done", publish_lease_until: null });
    expect(done.published_at).not.toBeNull();
    expect((await attempts(id)).map((a) => [a.network, a.status, a.attempt_count])).toEqual([
      ["bluesky", "published", 1],
      ["x", "published", 2],
    ]);
    // Published posts are locked for people.
    await expect(run({ userId: owner }, "update public.content_items set body = 'edit' where id = $1", [id])).rejects.toThrow(/already published/);
    expect(await claim()).toEqual([]);
  });

  it("records a partial failure after the last attempt and tells editors", async () => {
    await clearDue();
    const id = await duePost(ws, ["bluesky", "linkedin"]);
    await mark(id, [{ network: "bluesky", status: "published", post_id: "at://x" }]);
    let state = "";
    for (let i = 0; i < 5; i++) state = await mark(id, [{ network: "linkedin", status: "failed", error: "LinkedIn said no (500)." }]);
    expect(state).toBe("partial");
    expect(await item(id)).toMatchObject({ status: "scheduled", publish_state: "partial", publish_lease_until: null });
    expect((await attempts(id)).find((a) => a.network === "linkedin")).toMatchObject({ attempt_count: 5 });
    expect(await claim()).toEqual([]);
    const notes = await all<{ kind: string }>(SERVICE, "select kind from public.notifications where workspace_id = $1 and kind like 'content.publish%'", [ws]);
    expect(notes.map((n) => n.kind)).toContain("content.publish_partial");
  });

  it("is a dry run when no channel is connected", async () => {
    await clearDue();
    const id = await duePost(ws, ["threads"]);
    expect(await mark(id, [{ network: "threads", status: "skipped", error: "not connected" }])).toBe("dry_run");
    expect(await attempts(id)).toMatchObject([{ network: "threads", status: "skipped", attempt_count: 0, error: "not connected" }]);
    expect(await claim()).toEqual([]);
    // Unscheduling clears the runner's state.
    await run({ userId: owner }, "update public.content_items set status = 'draft' where id = $1", [id]);
    expect(await item(id)).toMatchObject({ status: "draft", publish_state: null });
  });

  it("rejects bad results", async () => {
    await clearDue();
    const id = await duePost(ws, ["x"]);
    await expect(mark(id, [{ network: "bluesky", status: "published", post_id: "1" }])).rejects.toThrow(/isn't on this post/);
    await expect(mark(id, [{ network: "x", status: "published" }])).rejects.toThrow(/post id/);
    await expect(mark(id, [{ network: "x", status: "posted" }])).rejects.toThrow(/Unknown result/);
    await expect(run(SERVICE, "select public.mark_post_result($1, '{}'::jsonb)", [id])).rejects.toThrow(/list/);
    await run(SERVICE, "update public.content_items set status = 'cancelled' where id = $1", [id]);
    // A post taken back while it was being posted: a failure isn't recorded, but nothing raises
    // (a channel that went out must still be recordable; see tests/worker_safety.test.ts).
    expect(await mark(id, [{ network: "x", status: "failed", error: "e" }])).toBe("unscheduled");
    expect((await all(SERVICE, "select 1 from public.post_attempts where content_id = $1", [id])).length).toBe(0);
  });

  it("ignores a connection from another workspace", async () => {
    await clearDue();
    const id = await duePost(ws, ["x"]);
    const theirs = (
      await one<{ id: string }>(SERVICE, "insert into public.connections (workspace_id, provider, external_id) values ($1, 'social_x', '9') returning id", [rivalWs])
    ).id;
    await mark(id, [{ network: "x", status: "published", post_id: "1", connection_id: theirs }]);
    expect((await one<{ connection_id: string | null }>(SERVICE, "select connection_id from public.post_attempts where content_id = $1", [id])).connection_id).toBeNull();
  });
});

describe("post_attempts access", () => {
  it("members read their workspace's attempts; nobody else reads or writes them", async () => {
    await clearDue();
    const id = await duePost(ws, ["x"]);
    await mark(id, [{ network: "x", status: "failed", error: "nope" }]);
    expect(await all({ userId: viewer }, "select id from public.post_attempts where content_id = $1", [id])).toHaveLength(1);
    expect(await all({ userId: rival }, "select id from public.post_attempts where content_id = $1", [id])).toHaveLength(0);
    await expect(run({ userId: owner }, "update public.post_attempts set status = 'published' where content_id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(
      run({ userId: owner }, "insert into public.post_attempts (workspace_id, content_id, network, status) values ($1, $2, 'x', 'failed')", [ws, id]),
    ).rejects.toThrow(/permission denied/);
    await expect(run({ role: "anon" }, "select id from public.post_attempts")).rejects.toThrow(/permission denied/);
  });

  it("lets editors write alt text but not the runner's columns", async () => {
    const id = (
      await one<{ id: string }>({ userId: owner }, "insert into public.content_items (workspace_id, title, media_urls, media_alt) values ($1, 'Alt', '{https://cdn.acme.test/logo.png}', '{\"Logo\"}') returning id", [ws])
    ).id;
    await run({ userId: owner }, "update public.content_items set media_alt = '{\"New logo\"}' where id = $1", [id]);
    await expect(run({ userId: owner }, "update public.content_items set publish_state = 'done' where id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(run({ userId: owner }, "update public.content_items set publish_lease_until = now() where id = $1", [id])).rejects.toThrow(/permission denied/);
  });
});
