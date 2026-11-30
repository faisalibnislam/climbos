// Personal settings (migration 20261130190000): user_settings RLS, the avatars
// bucket, name and photo on profiles, notification preferences and the
// delivery claim, the outreach reply notification, and shell_context's "me".

import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let alice: string;
let bob: string;
let carol: string;
let ws: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const q = async <T>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc: Who = { role: "service_role" };

beforeAll(async () => {
  db = await freshDatabase();
  alice = await createUser(db, "alice@example.com", "Alice Adams");
  bob = await createUser(db, "bob@example.com", "Bob Brown");
  carol = await createUser(db, "carol@example.com", "Carol Clark");
  ws = (await q<{ id: string }>({ userId: alice }, "select public.create_workspace('Acme', 'acme') as id"))[0]!.id;
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, bob]);
});

describe("user_settings", () => {
  it("lets people create, read and change only their own row", async () => {
    await q({ userId: alice }, "insert into public.user_settings (theme) values ('dark')");
    await q({ userId: bob }, "insert into public.user_settings (user_id, theme) values ($1, 'light')", [bob]);
    expect(await q({ userId: alice }, "select user_id, theme from public.user_settings")).toEqual([{ user_id: alice, theme: "dark" }]);
    // Someone else's row: invisible, and can't be written or claimed.
    await q({ userId: alice }, "update public.user_settings set theme = 'system' where user_id = $1", [bob]);
    expect((await q<{ theme: string }>({ userId: bob }, "select theme from public.user_settings"))[0]!.theme).toBe("light");
    await expect(q({ userId: carol }, "insert into public.user_settings (user_id, theme) values ($1, 'dark')", [alice])).rejects.toThrow(
      /row-level security|duplicate key/,
    );
    await expect(q({ userId: carol }, "insert into public.user_settings (user_id) values ($1)", [bob])).rejects.toThrow(/row-level security|duplicate key/);
    expect(await q({ role: "anon" }, "select 1 from public.user_settings").catch((e: Error) => e.message)).toMatch(/permission denied/);
  });

  // Exactly what the app sends (supabase-js upsert with onConflict: "user_id"):
  // the SET list includes user_id, which needs UPDATE rights even on a first insert.
  it("saves through the app's upsert, first time and after, and never for someone else", async () => {
    const upsert = (who: string, row: string, theme: string) =>
      q(
        { userId: who },
        "insert into public.user_settings (user_id, theme) values ($1, $2) on conflict (user_id) do update set user_id = excluded.user_id, theme = excluded.theme",
        [row, theme],
      );
    await upsert(carol, carol, "dark"); // first save: insert
    await upsert(carol, carol, "light"); // later saves: update
    expect((await q<{ theme: string }>({ userId: carol }, "select theme from public.user_settings"))[0]!.theme).toBe("light");
    await expect(upsert(carol, alice, "light")).rejects.toThrow(/row-level security/);
    expect((await q<{ theme: string }>({ userId: alice }, "select theme from public.user_settings"))[0]!.theme).toBe("dark");
  });

  it("checks theme, time zone and language", async () => {
    await q({ userId: alice }, "update public.user_settings set time_zone = 'Europe/London' where user_id = $1", [alice]);
    await expect(q({ userId: alice }, "update public.user_settings set time_zone = 'Mars/Olympus' where user_id = $1", [alice])).rejects.toThrow(/time zone/);
    await expect(q({ userId: alice }, "update public.user_settings set theme = 'neon' where user_id = $1", [alice])).rejects.toThrow(/check constraint/);
    await expect(q({ userId: alice }, "update public.user_settings set language = 'fr' where user_id = $1", [alice])).rejects.toThrow(/check constraint/);
  });

  it("only changes notification preferences through set_my_notification_pref", async () => {
    await expect(
      q({ userId: alice }, `update public.user_settings set notification_prefs = '{"jobs":{"email":true}}' where user_id = $1`, [alice]),
    ).rejects.toThrow(/permission denied/);
    const prefs = await q<{ p: unknown }>({ userId: alice }, "select public.set_my_notification_pref('jobs', 'email', true) as p");
    expect(prefs[0]!.p).toEqual({ jobs: { email: true } });
    // Another switch keeps the first.
    const both = await q<{ p: unknown }>({ userId: alice }, "select public.set_my_notification_pref('jobs', 'push', false) as p");
    expect(both[0]!.p).toEqual({ jobs: { email: true, push: false } });
    await expect(q({ userId: alice }, "select public.set_my_notification_pref('nope', 'email', true)")).rejects.toThrow(/Unknown/);
    await expect(q({ userId: alice }, "select public.set_my_notification_pref('jobs', 'sms', true)")).rejects.toThrow(/Unknown/);
    // Creates the row for someone without one.
    await q({ userId: carol }, "select public.set_my_notification_pref('approvals', 'push', false)");
    expect((await q<{ n: number }>(svc, "select count(*)::int as n from public.user_settings where user_id = $1", [carol]))[0]!.n).toBe(1);
  });
});

describe("profiles: name and photo", () => {
  it("lets people rename themselves and set a photo in their own folder", async () => {
    await q({ userId: bob }, "update public.profiles set full_name = 'Bobby B' where id = $1", [bob]);
    await q({ userId: bob }, "update public.profiles set avatar_path = $2 where id = $1", [bob, `${bob}/a1.png`]);
    // Teammates see both.
    const seen = await q<{ full_name: string; avatar_path: string }>({ userId: alice }, "select full_name, avatar_path from public.profiles where id = $1", [bob]);
    expect(seen).toEqual([{ full_name: "Bobby B", avatar_path: `${bob}/a1.png` }]);
    // Not someone else's folder, and not someone else's profile.
    await expect(q({ userId: bob }, "update public.profiles set avatar_path = $2 where id = $1", [bob, `${alice}/x.png`])).rejects.toThrow(/check constraint/);
    await q({ userId: carol }, "update public.profiles set full_name = 'Hacked' where id = $1", [bob]);
    expect((await q<{ full_name: string }>(svc, "select full_name from public.profiles where id = $1", [bob]))[0]!.full_name).toBe("Bobby B");
    await expect(q({ userId: bob }, "update public.profiles set full_name = '' where id = $1", [bob])).rejects.toThrow(/check constraint/);
    await expect(q({ userId: bob }, "update public.profiles set full_name = $2 where id = $1", [bob, "x".repeat(81)])).rejects.toThrow(/check constraint/);
  });

  it("returns photos from workspace_member_profiles and shell_context", async () => {
    const people = await q<{ id: string; avatar_path: string | null }>({ userId: alice }, "select id, avatar_path from public.workspace_member_profiles($1)", [ws]);
    expect(people.find((p) => p.id === bob)?.avatar_path).toBe(`${bob}/a1.png`);
    const [ctx] = await q<{ c: { me: { name: string; email: string; theme: string }; credits: number } }>(
      { userId: alice },
      "select public.shell_context('acme') as c",
    );
    expect(ctx!.c.me).toMatchObject({ name: "Alice Adams", email: "alice@example.com", theme: "dark" });
    expect(typeof ctx!.c.credits).toBe("number");
    const [other] = await q<{ c: { credits: number | null } }>({ userId: carol }, "select public.shell_context('acme') as c");
    expect(other!.c.credits).toBeNull();
  });
});

describe("avatars bucket", () => {
  it("is public with a size and type limit", async () => {
    const [b] = await q<{ public: boolean; file_size_limit: number; allowed_mime_types: string[] }>(
      svc,
      "select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'avatars'",
    );
    expect(b).toEqual({ public: true, file_size_limit: 1000000, allowed_mime_types: ["image/png", "image/jpeg", "image/webp"] });
  });

  it("only lets people write in their own folder", async () => {
    await q({ userId: alice }, "insert into storage.objects (bucket_id, name) values ('avatars', $1)", [`${alice}/me.png`]);
    await expect(q({ userId: bob }, "insert into storage.objects (bucket_id, name) values ('avatars', $1)", [`${alice}/evil.png`])).rejects.toThrow(
      /row-level security/,
    );
    await expect(q({ userId: alice }, "insert into storage.objects (bucket_id, name) values ('avatars', $1)", [`${alice}/../x.svg`])).rejects.toThrow(
      /row-level security/,
    );
    // Bob can't delete or overwrite Alice's photo.
    await q({ userId: bob }, "delete from storage.objects where bucket_id = 'avatars' and name = $1", [`${alice}/me.png`]);
    await q({ userId: bob }, "update storage.objects set name = $2 where bucket_id = 'avatars' and name = $1", [`${alice}/me.png`, `${bob}/me.png`]);
    expect((await q<{ n: number }>(svc, "select count(*)::int as n from storage.objects where name = $1", [`${alice}/me.png`]))[0]!.n).toBe(1);
    await q({ userId: alice }, "delete from storage.objects where bucket_id = 'avatars' and name = $1", [`${alice}/me.png`]);
    expect((await q<{ n: number }>(svc, "select count(*)::int as n from storage.objects where name = $1", [`${alice}/me.png`]))[0]!.n).toBe(0);
  });
});

describe("notification preferences", () => {
  it("maps kinds to categories", async () => {
    const rows = await q<{ k: string; c: string | null }>(
      svc,
      `select k, public.notification_category(k) as c from unnest(array['approval.requested','job.done','audit.failed','outreach.reply',
         'page.submission','feedback.received','content.publish_failed','ads.live','weekly.summary','something.else']) k`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.k, r.c]))).toEqual({
      "approval.requested": "approvals",
      "job.done": "jobs",
      "audit.failed": "jobs",
      "outreach.reply": "outreach",
      "page.submission": "responses",
      "feedback.received": "responses",
      "content.publish_failed": "publishing",
      "ads.live": "ads",
      "weekly.summary": "weekly",
      "something.else": null,
    });
  });

  it("uses each person's choice, else the default", async () => {
    const wanted = async (uid: string, kind: string, channel: string) =>
      (await q<{ w: boolean }>(svc, "select public.notification_wanted($1, $2, $3) as w", [uid, kind, channel]))[0]!.w;
    // Alice turned job email on and job push off; Bob has the defaults.
    expect(await wanted(alice, "job.done", "email")).toBe(true);
    expect(await wanted(alice, "job.done", "push")).toBe(false);
    expect(await wanted(bob, "job.done", "email")).toBe(false);
    expect(await wanted(bob, "job.done", "push")).toBe(true);
    expect(await wanted(bob, "approval.requested", "email")).toBe(true);
    // Kinds without a category: push only.
    expect(await wanted(bob, "something.else", "push")).toBe(true);
    expect(await wanted(bob, "something.else", "email")).toBe(false);
  });

  it("is not callable by signed-in people", async () => {
    await expect(q({ userId: alice }, "select public.notification_wanted($1, 'job.done', 'email')", [bob])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: alice }, "select * from public.claim_notification_deliveries('push')")).rejects.toThrow(/permission denied/);
  });

  it("claims each notification once per channel and returns only the wanted ones", async () => {
    await q(svc, "delete from public.notifications");
    await q(svc, "select public.notify($1, 'job.done', 'Lead search finished', null, '/app/acme/leads', 'members')", [ws]);
    await q(svc, "select public.notify($1, 'approval.requested', 'Approval needed', null, '/app/acme/approvals', 'members')", [ws]);

    const push = await q<{ user_id: string; kind: string }>(svc, "select user_id, kind from public.claim_notification_deliveries('push')");
    // Alice turned job push off.
    expect(push.map((r) => `${r.user_id === alice ? "alice" : "bob"}:${r.kind}`).sort()).toEqual([
      "alice:approval.requested",
      "bob:approval.requested",
      "bob:job.done",
    ]);
    const email = await q<{ user_id: string; kind: string; email: string }>(svc, "select user_id, kind, email from public.claim_notification_deliveries('email')");
    expect(email.map((r) => `${r.email}:${r.kind}`).sort()).toEqual([
      "alice@example.com:approval.requested",
      "alice@example.com:job.done",
      "bob@example.com:approval.requested",
    ]);
    // Everything was marked, so a second run finds nothing.
    expect(await q(svc, "select * from public.claim_notification_deliveries('push')")).toEqual([]);
    expect(await q(svc, "select * from public.claim_notification_deliveries('email')")).toEqual([]);
    // The bell still has all four.
    expect((await q<{ n: number }>(svc, "select count(*)::int as n from public.notifications"))[0]!.n).toBe(4);
  });

  it("skips read and old notifications", async () => {
    await q(svc, "delete from public.notifications");
    await q(svc, "select public.notify($1, 'approval.requested', 'Old', null, null, 'user', $2)", [ws, bob]);
    await q(svc, "update public.notifications set created_at = now() - interval '2 hours'");
    await q(svc, "select public.notify($1, 'approval.requested', 'Read', null, null, 'user', $2)", [ws, bob]);
    await q(svc, "update public.notifications set read_at = now() where title = 'Read'");
    expect(await q(svc, "select * from public.claim_notification_deliveries('email')")).toEqual([]);
  });
});

describe("outreach reply notification", () => {
  it("tells whoever made the batch, once", async () => {
    await q(svc, "delete from public.notifications");
    const [contact] = await q<{ id: string }>(svc, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Dana Dee', 'dana@shop.test') returning id", [ws]);
    const [batch] = await q<{ id: string }>(svc, "insert into public.outreach_batches (workspace_id, name, created_by) values ($1, 'Spring', $2) returning id", [ws, bob]);
    const [item] = await q<{ id: string }>(
      svc,
      `insert into public.outreach_items (workspace_id, batch_id, contact_id, email, vars, status) values ($1, $2, $3, 'dana@shop.test', '{"full_name":"Dana Dee"}', 'emailed') returning id`,
      [ws, batch!.id, contact!.id],
    );
    await q(svc, "update public.outreach_items set status = 'replied', reply_excerpt = 'Yes please, call me' where id = $1", [item!.id]);
    await q(svc, "update public.outreach_items set reply_excerpt = 'Edited' where id = $1", [item!.id]);
    const notes = await q<{ user_id: string; kind: string; title: string; body: string; link: string }>(svc, "select user_id, kind, title, body, link from public.notifications");
    expect(notes).toEqual([
      { user_id: bob, kind: "outreach.reply", title: "Reply from Dana Dee", body: "Yes please, call me", link: `/app/acme/outreach/campaigns/${batch!.id}` },
    ]);
  });
});
