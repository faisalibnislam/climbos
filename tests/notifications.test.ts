// Notifications and web push subscriptions
// (supabase/migrations/20261129130000_notifications.sql).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let outsider: string;
let ws: string;
let other: string;

type Row = { id: string; user_id: string; kind: string; title: string; body: string | null; link: string | null; read_at: string | null };

const service = <T>(fn: (tx: Parameters<Parameters<typeof as>[2]>[0]) => Promise<T>) => as(db, { role: "service_role" }, fn);

const mine = (userId: string, kind?: string) =>
  as(db, { userId }, async (tx) => {
    const { rows } = await tx.query<Row>(
      `select id, user_id, kind, title, body, link, read_at from public.notifications
       where ($1::text is null or kind = $1) order by created_at, id`,
      [kind ?? null],
    );
    return rows;
  });

const clear = () => service((tx) => tx.query("delete from public.notifications"));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id");
    return rows[0].id;
  });
  // The owner is the team's Owner (and owns both workspaces); the editor and viewer join as Members; the outsider is on no team.
  other = await as(db, { userId: owner }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.create_workspace('Other', 'other') as id");
    return rows[0].id;
  });
  await service(async (tx) => {
    await tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
    await tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
  });
});

describe("notify()", () => {
  it("is internal: signed-in users and anon can't call it", async () => {
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("select public.notify($1, 'x', 'Hi')", [ws])),
    ).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.notify($1, 'x', 'Hi')", [ws]))).rejects.toThrow(
      /permission denied/,
    );
  });

  it("writes one row per person in the audience, people on the team only", async () => {
    await clear();
    const count = (audience: string, target: string | null = null, skip: string | null = null) =>
      service(async (tx) => {
        const { rows } = await tx.query<{ n: number }>(
          "select public.notify($1, 'test', 'Hello', 'Body', '/app/acme', $2, $3, $4) as n",
          [ws, audience, target, skip],
        );
        return rows[0].n;
      });
    // members and editors are the whole team (no viewers any more); owners are the Owner and Admins.
    expect(await count("members")).toBe(3);
    expect(await count("editors")).toBe(3);
    expect(await count("owners")).toBe(1);
    expect(await count("user", viewer)).toBe(1);
    expect(await count("user", outsider)).toBe(0);
    expect(await count("editors", null, owner)).toBe(2);
    await expect(count("everyone")).rejects.toThrow(/Unknown notification audience/);
    expect((await mine(owner)).length).toBe(3);
    expect((await mine(viewer)).length).toBe(4);
    expect(await mine(outsider)).toEqual([]);
  });

  it("drops links that aren't app paths", async () => {
    await clear();
    await service((tx) =>
      tx.query("select public.notify($1, 'test', 'A', null, 'https://evil.example', 'owners'), public.notify($1, 'test', 'B', null, '//evil.example', 'owners')", [ws]),
    );
    expect((await mine(owner)).map((r) => r.link)).toEqual([null, null]);
    await expect(
      service((tx) =>
        tx.query("insert into public.notifications (workspace_id, user_id, kind, title, link) values ($1, $2, 'x', 'y', 'javascript:alert(1)')", [ws, owner]),
      ),
    ).rejects.toThrow(/notifications_link_check/);
  });
});

describe("reading and marking read", () => {
  it("shows people only their own rows and lets them mark only those read", async () => {
    await clear();
    await service((tx) => tx.query("select public.notify($1, 'test', 'One', null, null, 'members')", [ws]));
    await service((tx) => tx.query("select public.notify($1, 'test', 'Two', null, null, 'members')", [ws]));
    const ownerRows = await mine(owner);
    const viewerRows = await mine(viewer);
    expect(ownerRows.every((r) => r.user_id === owner)).toBe(true);

    // Marking someone else's ids changes nothing.
    const n = await as(db, { userId: viewer }, async (tx) => {
      const { rows } = await tx.query<{ n: number }>("select public.mark_notifications_read($1::uuid[]) as n", [ownerRows.map((r) => r.id)]);
      return rows[0].n;
    });
    expect(n).toBe(0);
    expect((await mine(owner)).every((r) => r.read_at === null)).toBe(true);

    // One by id, then the rest of the workspace.
    await as(db, { userId: viewer }, (tx) => tx.query("select public.mark_notifications_read($1::uuid[])", [[viewerRows[0].id]]));
    expect((await mine(viewer)).filter((r) => r.read_at).length).toBe(1);
    const rest = await as(db, { userId: viewer }, async (tx) => {
      const { rows } = await tx.query<{ n: number }>("select public.mark_notifications_read(null, $1) as n", [ws]);
      return rows[0].n;
    });
    expect(rest).toBe(1);
    expect((await mine(owner)).every((r) => r.read_at === null)).toBe(true);

    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.mark_notifications_read()"))).rejects.toThrow(/permission denied/);
  });

  it("doesn't let people insert or delete notifications", async () => {
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.notifications (workspace_id, user_id, kind, title) values ($1, $2, 'x', 'y')", [ws, owner]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("delete from public.notifications"))).rejects.toThrow(/permission denied/);
  });
});

describe("triggers", () => {
  it("tells the Owner and Admins when an approval is requested, and the requester when it is decided", async () => {
    await clear();
    const approval = await service(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into public.approvals (workspace_id, kind, title, summary, payload_hash, requested_by)
         values ($1, 'test', 'Send the welcome email', '1 step', 'h', $2) returning id`,
        [ws, editor],
      );
      return rows[0].id;
    });
    const asked = await mine(owner, "approval.requested");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ title: "Approval needed: Send the welcome email", link: "/app/acme/approvals" });
    expect(await mine(editor, "approval.requested")).toEqual([]); // the requester
    expect(await mine(viewer, "approval.requested")).toEqual([]);

    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, false, 'Not yet')", [approval]));
    const decided = await mine(editor, "approval.rejected");
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ title: "Not approved: Send the welcome email", body: "Not yet" });
    expect(await mine(owner, "approval.rejected")).toEqual([]);
  });

  it("tells whoever ran a site audit when it finishes or fails", async () => {
    await clear();
    const audit = await as(db, { userId: editor }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select public.start_site_audit($1, 'https://acme.example') as id", [ws]);
      return rows[0].id;
    });
    await as(db, { userId: editor }, (tx) =>
      tx.query("select public.finish_site_audit($1, $2::jsonb)", [audit, JSON.stringify({ score: 81, plan: { summary: "2 fixes", items: [] } })]),
    );
    const done = await mine(editor, "audit.done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ title: "Site audit finished: score 81", body: "2 fixes", link: "/app/acme/plan" });
    expect(await mine(owner, "audit.done")).toEqual([]);

    const second = await as(db, { userId: owner }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select public.start_site_audit($1, 'https://acme.example') as id", [ws]);
      return rows[0].id;
    });
    await as(db, { userId: owner }, (tx) => tx.query("select public.fail_site_audit($1, 'Site blocked us')", [second]));
    expect(await mine(owner, "audit.failed")).toMatchObject([{ title: "Site audit failed", body: "Site blocked us" }]);
  });

  it("tells whoever asked when a job request finishes or finally fails, but not for cache hits or retries", async () => {
    await clear();
    const enqueue = (payload: unknown) =>
      as(db, { userId: editor }, async (tx) => {
        const { rows } = await tx.query<{ id: string }>("select public.enqueue_job($1, 'lead_search', $2::jsonb) as id", [ws, JSON.stringify(payload)]);
        return rows[0].id;
      });
    const id = await enqueue({ category: "dentist", place: "Leeds" });
    const set = (status: string, extra = "") =>
      service((tx) => tx.query(`update public.job_requests set status = $2${extra} where id = $1 and workspace_id = $3`, [id, status, ws]));

    await set("running");
    await set("queued"); // a retry
    expect(await mine(editor, "job.failed")).toEqual([]);
    await service((tx) =>
      tx.query("update public.job_requests set status = 'done', result = $2::jsonb where id = $1", [id, JSON.stringify({ companies: [{}, {}], cached: false })]),
    );
    const done = await mine(editor, "job.done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      title: "Lead search for dentist in Leeds finished",
      body: "2 businesses found",
      link: `/app/acme/leads?request=${id}`,
    });
    expect(await mine(owner, "job.done")).toEqual([]);

    const failing = await enqueue({ category: "gym", place: "York" });
    await service((tx) => tx.query("update public.job_requests set status = 'failed', error = 'Overpass is busy' where id = $1", [failing]));
    expect(await mine(editor, "job.failed")).toMatchObject([{ title: "Lead search for gym in York failed", body: "Overpass is busy" }]);

    // A fresh cached answer finishes on the spot, with no notification.
    await service((tx) =>
      tx.query(
        "insert into public.worker_cache (key, value, expires_at) values (public.lead_search_cache_key('cafe', 'Bath'), $1::jsonb, now() + interval '1 day')",
        [JSON.stringify({ companies: [], place: { name: "Bath" } })],
      ),
    );
    const cached = await enqueue({ category: "cafe", place: "Bath" });
    expect((await service((tx) => tx.query<{ status: string }>("select status from public.job_requests where id = $1", [cached]))).rows[0].status).toBe("done");
    expect((await mine(editor, "job.done")).length).toBe(1);
  });
});

describe("inbound messages", () => {
  it("tells the whole team about a new landing page form response, if that table exists", async () => {
    const exists = await service(async (tx) => (await tx.query<{ t: string | null }>("select to_regclass('public.page_submissions')::text as t")).rows[0].t);
    if (!exists) return; // the landing pages migration isn't here yet
    await clear();
    const page = await service(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "insert into public.landing_pages (workspace_id, slug, title) values ($1, 'offer', 'Offer') returning id",
        [ws],
      );
      return rows[0].id;
    });
    await service((tx) =>
      tx.query("insert into public.page_submissions (page_id, workspace_id, fields) values ($1, $2, $3::jsonb)", [
        page,
        ws,
        JSON.stringify({ email: "lead@example.com" }),
      ]),
    );
    expect(await mine(owner, "page.submission")).toMatchObject([
      { title: "New form response", body: "lead@example.com", link: `/app/acme/pages/${page}` },
    ]);
    expect((await mine(editor, "page.submission")).length).toBe(1);
    expect((await mine(viewer, "page.submission")).length).toBe(1);
    expect(await mine(outsider, "page.submission")).toEqual([]);
  });
});

describe("web push subscriptions", () => {
  const sub = (endpoint = "https://push.example/abc") => [endpoint, "p".repeat(40), "a".repeat(16), "Test browser"];

  it("lets people save, see and delete only their own", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("select public.save_push_subscription($1, $2, $3, $4)", sub()));
    await as(db, { userId: viewer }, (tx) => tx.query("select public.save_push_subscription($1, $2, $3, $4)", sub("https://push.example/viewer")));
    // Only through save_push_subscription (migration 20261129320000).
    await expect(
      as(db, { userId: viewer }, (tx) =>
        tx.query("insert into public.web_push_subscriptions (endpoint, p256dh, auth) values ($1, $2, $3)", sub("https://push.example/v2").slice(0, 3)),
      ),
    ).rejects.toThrow(/permission denied/);
    const list = (userId: string) =>
      as(db, { userId }, async (tx) => (await tx.query<{ endpoint: string; user_id: string }>("select endpoint, user_id from public.web_push_subscriptions")).rows);
    expect(await list(owner)).toEqual([{ endpoint: "https://push.example/abc", user_id: owner }]);
    expect(await list(viewer)).toEqual([{ endpoint: "https://push.example/viewer", user_id: viewer }]);
    expect(await list(outsider)).toEqual([]);

    // Can't insert for someone else, or delete theirs.
    await expect(
      as(db, { userId: outsider }, (tx) =>
        tx.query("insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)", [owner, ...sub("https://push.example/x").slice(0, 3)]),
      ),
    ).rejects.toThrow(/permission denied/);
    const deleted = await as(db, { userId: outsider }, async (tx) => (await tx.query("delete from public.web_push_subscriptions returning id")).rows);
    expect(deleted).toEqual([]);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.web_push_subscriptions"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.save_push_subscription('http://plain.example', $1, $2)", sub().slice(1, 3)))).rejects.toThrow(
      /check constraint/,
    );
  });

  it("never hands a browser's endpoint to another account", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("select public.save_push_subscription($1, $2, $3, $4)", sub()));
    await expect(as(db, { userId: editor }, (tx) => tx.query("select public.save_push_subscription($1, $2, $3, $4)", sub()))).rejects.toThrow(/another account/);
    // Saving again as the same person just refreshes the keys.
    await as(db, { userId: owner }, (tx) => tx.query("select public.save_push_subscription($1, $2, $3, $4)", sub()));
    const owners = await service(async (tx) => (await tx.query<{ user_id: string }>("select user_id from public.web_push_subscriptions where endpoint = 'https://push.example/abc'")).rows);
    expect(owners).toEqual([{ user_id: owner }]);
  });
});

describe("one team", () => {
  it("notifies everyone on the team about any workspace, and nobody outside it", async () => {
    await clear();
    await service((tx) => tx.query("select public.notify($1, 'test', 'Other only', null, null, 'members')", [other]));
    expect((await mine(owner)).map((r) => r.title)).toEqual(["Other only"]);
    expect((await mine(viewer)).map((r) => r.title)).toEqual(["Other only"]);
    expect(await mine(outsider)).toEqual([]);
  });
});
