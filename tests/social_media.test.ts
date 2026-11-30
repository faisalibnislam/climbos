// Uploaded post media (the content-media bucket, its folder-per-workspace
// policies, content_media_info) and alt text in the approval hash.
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
const all = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T>(who: Who, sql: string, args: unknown[] = []) => (await all<T>(who, sql, args))[0];
const run = (who: Who, sql: string, args: unknown[] = []) => as(db, who, (tx) => tx.query(sql, args));

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

const putObject = (who: Who, name: string, size = 1234, mime = "image/jpeg") =>
  run(who, "insert into storage.objects (bucket_id, name, metadata) values ('content-media', $1, $2)", [name, JSON.stringify({ size, mimetype: mime })]);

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

describe("content-media bucket", () => {
  it("is private with a size limit and media types only", async () => {
    const b = await one<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(SERVICE, "select * from storage.buckets where id = 'content-media'");
    expect(b.public).toBe(false);
    expect(Number(b.file_size_limit)).toBe(1_000_000_000);
    expect(b.allowed_mime_types).toContain("video/mp4");
    expect(b.allowed_mime_types).not.toContain("text/html");
  });

  it("lets the team upload into a workspace's folder, and nobody else", async () => {
    await putObject({ userId: owner }, `ws/${ws}/a1.jpg`);
    await expect(putObject({ userId: rival }, `ws/${rivalWs}/a1.jpg`)).rejects.toThrow(/row-level security/);
    await expect(putObject({ userId: owner }, `elsewhere/${ws}/a1.jpg`)).rejects.toThrow(/row-level security/);
    await expect(putObject({ userId: owner }, `ws/${ws}/../a1.jpg`)).rejects.toThrow(/row-level security/);
    await expect(putObject({ userId: rival }, `ws/${ws}/v1.jpg`)).rejects.toThrow(/row-level security/);
    await expect(putObject({}, `ws/${ws}/anon.jpg`)).rejects.toThrow(/row-level security/);
  });

  it("lets the team read and remove; people outside it see nothing", async () => {
    const seen = (who: Who) => all<{ name: string }>(who, "select name from storage.objects where bucket_id = 'content-media' order by name");
    expect((await seen({ userId: viewer })).map((r) => r.name)).toEqual([`ws/${ws}/a1.jpg`]);
    expect(await seen({ userId: rival })).toEqual([]);
    const gone = await as(db, { userId: rival }, (tx) => tx.query("delete from storage.objects where name = $1", [`ws/${ws}/a1.jpg`]));
    expect(gone.affectedRows).toBe(0);
    // Members (once viewers) upload and remove too.
    await putObject({ userId: viewer }, `ws/${ws}/tmp.jpg`);
    const removed = await as(db, { userId: viewer }, (tx) => tx.query("delete from storage.objects where name = $1", [`ws/${ws}/tmp.jpg`]));
    expect(removed.affectedRows).toBe(1);
  });

  it("reports size and type of a workspace's files to the team only", async () => {
    await putObject({ userId: owner }, `ws/${ws}/clip.mp4`, 5_000_000, "video/mp4");
    const paths = [`ws/${ws}/clip.mp4`, `ws/${ws}/missing.jpg`];
    const mine = await all<{ path: string; bytes: string | number; mime: string }>({ userId: viewer }, "select * from public.content_media_info($1, $2)", [ws, paths]);
    expect(mine.map((r) => ({ ...r, bytes: Number(r.bytes) }))).toEqual([{ path: `ws/${ws}/clip.mp4`, bytes: 5_000_000, mime: "video/mp4" }]);
    expect(await all({ userId: rival }, "select * from public.content_media_info($1, $2)", [ws, paths])).toEqual([]);
    // Asking under another workspace id doesn't reveal this one's files.
    expect(await all({ userId: owner }, "select * from public.content_media_info($1, $2)", [rivalWs, paths])).toEqual([]);
  });
});

describe("content items with uploaded media", () => {
  const insert = (who: Who, media: string[], alt: string[] = [], meta: unknown[] = []) =>
    one<{ id: string }>(
      who,
      `insert into public.content_items (workspace_id, title, body, kind, channels, media_urls, media_alt, media_meta)
       values ($1, 'Post', 'Hello', 'social', '{bluesky}', $2, $3, $4) returning id`,
      [ws, media, alt, JSON.stringify(meta)],
    );

  it("takes files from its own workspace and https links", async () => {
    const row = await insert({ userId: owner }, [`storage:ws/${ws}/clip.mp4`, "https://cdn.acme.test/a.jpg"], ["A tour", "A shop"], [{ kind: "video", mime: "video/mp4", bytes: 5000000, duration_seconds: 12 }]);
    expect(row.id).toBeTruthy();
  });

  it("refuses files from another workspace, other schemes and mismatched details", async () => {
    await expect(insert({ userId: owner }, [`storage:ws/${rivalWs}/x.jpg`])).rejects.toThrow("Media files must be uploaded to this workspace.");
    await expect(insert({ userId: owner }, ["storage:/etc/passwd"])).rejects.toThrow("Media files must be uploaded to this workspace.");
    await expect(insert({ userId: owner }, ["http://cdn.acme.test/a.jpg"])).rejects.toThrow("Media links must start with https://.");
    await expect(insert({ userId: owner }, ["https://cdn.acme.test/a.jpg"], ["one", "two"])).rejects.toThrow("Media details don't match the media.");
    await expect(insert({ userId: owner }, ["https://cdn.acme.test/a.jpg"], [], [{}, {}])).rejects.toThrow("Media details don't match the media.");
    await expect(insert({ userId: owner }, ["https://cdn.acme.test/a.jpg"], [], { not: "a list" } as never)).rejects.toThrow("Media details don't match the media.");
  });

  it("puts the alt text into the approval hash, so changing it after approval unschedules the post", async () => {
    const { id } = await insert(SERVICE, ["https://cdn.acme.test/a.jpg"], ["A shop"]);
    await run(SERVICE, "update public.content_items set scheduled_at = now() + interval '1 day' where id = $1", [id]);
    const hash = async () => (await one<{ h: string }>(SERVICE, "select public.content_publish_hash(ci) as h from public.content_items ci where id = $1", [id])).h;
    const before = await hash();
    const { id: appr } = await one<{ id: string }>(
      SERVICE,
      "insert into public.approvals (workspace_id, kind, title, payload_hash, status, decided_at) values ($1, 'content.publish', 'Post', $2, 'approved', now()) returning id",
      [ws, before],
    );
    await run(SERVICE, "update public.content_items set status = 'scheduled', approval_id = $2 where id = $1", [id, appr]);

    await run({ userId: owner }, "update public.content_items set media_alt = '{\"A shop front at night\"}' where id = $1", [id]);
    expect(await hash()).not.toBe(before);
    expect((await one<{ status: string }>(SERVICE, "select status from public.content_items where id = $1", [id])).status).toBe("draft");
  });

  it("lets nobody outside the team write media details", async () => {
    const { id } = await insert({ userId: owner }, ["https://cdn.acme.test/a.jpg"]);
    const res = await as(db, { userId: rival }, (tx) => tx.query("update public.content_items set media_meta = '[{}]' where id = $1", [id]));
    expect(res.affectedRows).toBe(0);
  });
});
