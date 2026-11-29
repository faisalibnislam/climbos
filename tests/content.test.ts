import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;
let planItem: string;
let rivalPlanItem: string;
let campaign: string;
let rivalCampaign: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

const one = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0]);
const run = (who: Who, sql: string, args: unknown[] = []) => as(db, who, (tx) => tx.query(sql, args));

const item = (id: string) =>
  one<{ status: string; approval_id: string | null; channels: string[]; published_at: string | null }>(
    { role: "service_role" },
    "select status, approval_id, channels, published_at from public.content_items where id = $1",
    [id],
  );
const approval = (id: string) => one<{ status: string; kind: string; payload: Record<string, unknown> }>({ role: "service_role" }, "select status, kind, payload from public.approvals where id = $1", [id]);

const future = () => new Date(Date.now() + 3 * 86400_000).toISOString();

async function newPost(fields: { channels?: string[]; body?: string; at?: string | null; kind?: string } = {}) {
  return (
    await one<{ id: string }>(
      { userId: editor },
      "insert into public.content_items (workspace_id, title, body, kind, channels, scheduled_at, status, created_by) values ($1, 'Launch post', $2, $3, $4, $5, 'draft', $6) returning id",
      [ws, fields.body ?? "We are open on Saturday.", fields.kind ?? "social", fields.channels ?? ["x", "bluesky"], fields.at === undefined ? future() : fields.at, editor],
    )
  ).id;
}

const request = async (id: string, who = editor) => (await one<{ id: string }>({ userId: who }, "select public.request_content_publish($1) as id", [id])).id;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await newWorkspace(owner, "acme");
  rivalWs = await newWorkspace(rival, "rival");
  await run({ role: "service_role" }, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
  const audit = async (w: string) =>
    (await one<{ id: string }>({ role: "service_role" }, "insert into public.site_audits (workspace_id, url, status) values ($1, 'https://acme.test', 'done') returning id", [w])).id;
  const plan = async (w: string, a: string) =>
    (
      await one<{ id: string }>(
        { role: "service_role" },
        `insert into public.plan_items (workspace_id, audit_id, key, module, title, why, evidence, effort, impact, confidence, rank)
         values ($1, $2, 'blog', 'content', 'Write a guide', 'Searchers ask', '["x"]', 'low', '{}', 'high', 1) returning id`,
        [w, a],
      )
    ).id;
  planItem = await plan(ws, await audit(ws));
  rivalPlanItem = await plan(rivalWs, await audit(rivalWs));
  const camp = async (w: string) => (await one<{ id: string }>({ role: "service_role" }, "insert into public.campaigns (workspace_id, name) values ($1, 'Spring') returning id", [w])).id;
  campaign = await camp(ws);
  rivalCampaign = await camp(rivalWs);
});

describe("content calendar", () => {
  it("keeps other workspaces out and viewers read-only", async () => {
    const id = await newPost();
    expect((await as(db, { userId: rival }, (tx) => tx.query("select id from public.content_items"))).rows).toHaveLength(0);
    expect((await as(db, { userId: viewer }, (tx) => tx.query("select id from public.content_items where id = $1", [id]))).rows).toHaveLength(1);
    await expect(run({ userId: viewer }, "insert into public.content_items (workspace_id, title) values ($1, 'Nope')", [ws])).rejects.toThrow(/row-level security/);
    const changed = await as(db, { userId: viewer }, async (tx) => (await tx.query("update public.content_items set title = 'hacked' returning id")).rows.length);
    expect(changed).toBe(0);
    await expect(run({ userId: viewer }, "select public.request_content_publish($1)", [id])).rejects.toThrow(/owners and editors/);
    await expect(run({ userId: rival }, "select public.request_content_publish($1)", [id])).rejects.toThrow(/not found/);
    await expect(run({ role: "anon" }, "select id from public.content_items")).rejects.toThrow(/permission denied/);
  });

  it("links plan items and campaigns only from the same workspace", async () => {
    const ok = await one<{ id: string }>(
      { userId: editor },
      "insert into public.content_items (workspace_id, title, kind, plan_item_id, campaign_id, owner_id) values ($1, 'From the plan', 'blog', $2, $3, $4) returning id",
      [ws, planItem, campaign, owner],
    );
    expect(ok.id).toBeTruthy();
    await expect(
      run({ userId: editor }, "insert into public.content_items (workspace_id, title, plan_item_id) values ($1, 'x', $2)", [ws, rivalPlanItem]),
    ).rejects.toThrow(/plan item belongs to another workspace/);
    await expect(
      run({ userId: editor }, "insert into public.content_items (workspace_id, title, campaign_id) values ($1, 'x', $2)", [ws, rivalCampaign]),
    ).rejects.toThrow(/campaign belongs to another workspace/);
    await expect(
      run({ userId: editor }, "insert into public.content_items (workspace_id, title, owner_id) values ($1, 'x', $2)", [ws, rival]),
    ).rejects.toThrow(/member of this workspace/);
    await expect(
      run({ userId: editor }, "insert into public.content_items (workspace_id, title, channels) values ($1, 'x', '{myspace}')", [ws]),
    ).rejects.toThrow(/check constraint/);
    await expect(
      run({ userId: editor }, "insert into public.content_items (workspace_id, title, media_urls) values ($1, 'x', '{http://insecure.test/a.png}')", [ws]),
    ).rejects.toThrow(/https/);
    // Editors can't attach an approval themselves.
    await expect(
      run({ userId: editor }, "update public.content_items set approval_id = null where id = $1", [ok.id]),
    ).rejects.toThrow(/permission denied/);
  });

  it("de-duplicates channels", async () => {
    const id = await newPost({ channels: ["x", "bluesky", "x"] });
    expect((await item(id)).channels).toEqual(["bluesky", "x"]);
  });

  it("won't let people schedule or publish posts directly", async () => {
    const id = await newPost();
    await expect(run({ userId: owner }, "update public.content_items set status = 'scheduled' where id = $1", [id])).rejects.toThrow(/only through an approval/);
    await expect(run({ userId: owner }, "update public.content_items set status = 'published' where id = $1", [id])).rejects.toThrow(/only through an approval/);
    await expect(
      run({ userId: owner }, "insert into public.content_items (workspace_id, title, channels, scheduled_at, status) values ($1, 'x', '{x}', now() + interval '1 day', 'scheduled')", [ws]),
    ).rejects.toThrow(/only through an approval/);
    await expect(run({ userId: owner }, "update public.content_items set published_at = now() where id = $1", [id])).rejects.toThrow(/permission denied/);
    expect((await item(id)).status).toBe("draft");
  });

  it("lets planning records without channels move freely", async () => {
    const id = (
      await one<{ id: string }>(
        { userId: editor },
        "insert into public.content_items (workspace_id, title, kind, scheduled_at, status) values ($1, 'Blog: spring guide', 'blog', now() + interval '1 day', 'scheduled') returning id",
        [ws],
      )
    ).id;
    await run({ userId: editor }, "update public.content_items set status = 'published' where id = $1", [id]);
    const it = await item(id);
    expect(it.status).toBe("published");
    expect(it.published_at).not.toBeNull();
  });

  it("checks a request has channels, text and a future time", async () => {
    await expect(request(await newPost({ channels: [] }))).rejects.toThrow(/at least one channel/);
    await expect(request(await newPost({ at: null }))).rejects.toThrow(/time in the future/);
    await expect(request(await newPost({ at: new Date(Date.now() - 60_000).toISOString() }))).rejects.toThrow(/time in the future/);
    await expect(request(await newPost({ body: "  " }))).rejects.toThrow(/every channel/);
  });

  it("schedules only when approved with the exact content", async () => {
    const id = await newPost();
    const appr = await request(id);
    let a = await approval(appr);
    expect(a.kind).toBe("content.publish");
    expect(a.status).toBe("pending");
    expect(a.payload.texts).toEqual({ bluesky: "We are open on Saturday.", x: "We are open on Saturday." });
    expect((await item(id)).approval_id).toBe(appr);

    // Viewers can't approve.
    await expect(run({ userId: viewer }, "select public.decide_approval($1, true)", [appr])).rejects.toThrow(/owners and editors/);

    // Editing the text expires the request.
    await run({ userId: editor }, `update public.content_items set channel_text = '{"x": "Open Saturday! 9-5"}' where id = $1`, [id]);
    a = await approval(appr);
    expect(a.status).toBe("expired");
    await expect(run({ userId: owner }, "select public.decide_approval($1, true)", [appr])).rejects.toThrow(/already decided/);
    expect((await item(id)).status).toBe("draft");

    // A title change doesn't touch what was approved.
    const appr2 = await request(id);
    await run({ userId: editor }, "update public.content_items set title = 'Saturday opening' where id = $1", [id]);
    expect((await approval(appr2)).status).toBe("pending");
    expect((await approval(appr2)).payload.texts).toEqual({ bluesky: "We are open on Saturday.", x: "Open Saturday! 9-5" });

    // Approved: scheduled.
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr2]);
    expect((await item(id)).status).toBe("scheduled");

    // Editing the time afterwards puts it back to draft.
    await run({ userId: editor }, "update public.content_items set scheduled_at = scheduled_at + interval '1 hour' where id = $1", [id]);
    expect((await item(id)).status).toBe("draft");
  });

  it("doesn't schedule when the approval is rejected or the time changed in between", async () => {
    const id = await newPost();
    const appr = await request(id);
    await run({ userId: owner }, "select public.decide_approval($1, false)", [appr]);
    expect((await item(id)).status).toBe("draft");

    // Content tampered with directly (bypassing the expiry path) still won't match the hash.
    const appr2 = await request(id);
    await db.exec("alter table public.content_items disable trigger content_items_b_changed");
    await db.query("update public.content_items set body = 'Something else' where id = $1", [id]);
    await db.exec("alter table public.content_items enable trigger content_items_b_changed");
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr2]);
    expect((await item(id)).status).toBe("draft");
  });

  it("expires a waiting request when the post is cancelled or deleted", async () => {
    const id = await newPost();
    const appr = await request(id);
    await run({ userId: editor }, "update public.content_items set status = 'cancelled' where id = $1", [id]);
    expect((await approval(appr)).status).toBe("expired");

    const id2 = await newPost();
    const appr2 = await request(id2);
    await run({ userId: editor }, "delete from public.content_items where id = $1", [id2]);
    expect((await approval(appr2)).status).toBe("expired");
  });

  it("only lets the runner publish, and then freezes the post", async () => {
    const id = await newPost();
    await run({ userId: owner }, "select public.decide_approval($1, true)", [await request(id)]);
    await run({ role: "service_role" }, "update public.content_items set status = 'published' where id = $1", [id]);
    const it = await item(id);
    expect(it.status).toBe("published");
    expect(it.published_at).not.toBeNull();
    await expect(run({ userId: owner }, "update public.content_items set body = 'edit' where id = $1", [id])).rejects.toThrow(/already published/);
  });
});
