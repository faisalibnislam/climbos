// Engagement signals (supabase/migrations/20261201002000_intent_engagement.sql):
// Unibox replies and their labels (the hook), clicks, visits through tracked
// links, forms, surveys and opens, collected once each; people moving
// companies; and the daily pass learning weights from won and lost deals.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { REPLY_LABELS, UNLABELLED_REPLY, replyStrength } from "../packages/leads/src/intent";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeIntentDaily, makeIntentEngagement } from "../apps/worker/src/tasks/intent-daily";

let db: PGlite;
let owner: string;
let ws: string;
let mailbox: string;
let company: string;
let ann: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const engagement = (contact: string) =>
  svc<{ reason: string; strength: number; dedupe_key: string; company_id: string | null }>(
    "select reason, strength, dedupe_key, company_id from public.company_signals where contact_id = $1 order by reason",
    [contact],
  );

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await svc("insert into public.business_profiles (workspace_id, website_url) values ($1, 'https://www.acme.test') on conflict (workspace_id) do update set website_url = excluded.website_url", [ws]);
  mailbox = (await one<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address) values ($1, 'gmail', 'me@acme.test') returning id", [ws])).id;
  company = (await one<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Buyer Co') returning id", [ws])).id;
  ann = (await one<{ id: string }>("insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Ann', 'ann@buyer.test') returning id", [ws, company])).id;
});

describe("reply labels", () => {
  it("match the app's list", async () => {
    for (const [label, v] of Object.entries(REPLY_LABELS)) {
      expect(await one("select public.intent_reply_strength($1)::numeric as s, public.intent_reply_reason($1) as r", [label])).toEqual({ s: String(v.strength), r: v.reason });
    }
    expect(await one("select public.intent_reply_strength(null)::numeric as s, public.intent_reply_reason(null) as r")).toEqual({ s: String(UNLABELLED_REPLY.strength), r: UNLABELLED_REPLY.reason });
    expect(replyStrength("pricing_question")).toEqual({ strength: 0.8, reason: "Replied (pricing question)" });
  });

  it("a reply is recorded at once and follows its label", async () => {
    const thread = (await one<{ id: string }>("insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, subject, last_inbound_at) values ($1, $2, $3, 'Quick question', now()) returning id", [ws, mailbox, ann])).id;
    expect((await engagement(ann)).map((s) => [s.reason, s.strength])).toEqual([["Replied to your email", 0.8]]);
    await svc("update public.outreach_threads set label = 'interested', label_source = 'ai' where id = $1", [thread]);
    expect((await engagement(ann)).map((s) => [s.reason, s.strength, s.company_id])).toEqual([["Replied: interested", 1, company]]);
    expect((await one<{ intent_score: number }>("select intent_score from public.companies where id = $1", [company])).intent_score).toBe(100);
    expect((await one<{ intent_score: number }>("select intent_score from public.contacts where id = $1", [ann])).intent_score).toBe(100);
    // Not interested is kept as evidence but adds nothing.
    await svc("update public.outreach_threads set label = 'not_interested' where id = $1", [thread]);
    expect((await engagement(ann)).map((s) => [s.reason, s.strength])).toEqual([["Replied: not interested", 0]]);
    expect((await one<{ intent_score: number | null }>("select intent_score from public.companies where id = $1", [company])).intent_score).toBeNull();
    await svc("update public.outreach_threads set label = 'meeting_booked' where id = $1", [thread]);
  });
});

describe("collecting engagement", () => {
  it("records clicks, opens, forms, surveys and old replies once each", async () => {
    const bob = (await one<{ id: string }>("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Bob', 'bob@nowhere.test') returning id", [ws])).id;
    await svc("insert into public.outreach_messages (workspace_id, mailbox_id, contact_id, direction, kind, status, idempotency_key, clicked_at, click_count, opened_at, open_count) values ($1, $2, $3, 'out', 'campaign', 'sent', 'k1', now(), 2, now(), 3)", [ws, mailbox, ann]);
    await svc("insert into public.outreach_messages (workspace_id, mailbox_id, contact_id, direction, kind, status, idempotency_key, opened_at, open_count) values ($1, $2, $3, 'out', 'campaign', 'sent', 'k2', now(), 1)", [ws, mailbox, bob]);
    const page = (await one<{ id: string }>("insert into public.landing_pages (workspace_id, slug, title) values ($1, 'demo', 'Book a demo') returning id", [ws])).id;
    await svc("insert into public.page_submissions (workspace_id, page_id, fields, contact_id) values ($1, $2, '{}', $3)", [ws, page, bob]);
    await svc("insert into public.feedback (workspace_id, source, contact_id, text) values ($1, 'livoform', $2, 'Pricing is unclear')", [ws, ann]);
    const batch = (await one<{ id: string }>("insert into public.outreach_batches (workspace_id, name) values ($1, 'Old batch') returning id", [ws])).id;
    await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, status, replied_at) values ($1, $2, $3, 'bob@nowhere.test', 'replied', now())", [ws, batch, bob]);

    expect((await svc<{ workspace_id: string }>("select * from public.intent_engagement_workspaces()")).map((r) => r.workspace_id)).toEqual([ws]);
    await makeIntentEngagement({ db: workerDb() })({}, ctx);
    expect((await engagement(ann)).map((s) => s.reason)).toEqual(["Answered your survey", "Booked a meeting", "Clicked the link in your email"]);
    expect((await engagement(bob)).map((s) => [s.reason, s.company_id])).toEqual([
      ["Filled in your form", null],
      ["Opened your email", null],
      ["Replied to your email", null],
    ]);
    // Bob has no company, but he has his own score.
    expect((await one<{ intent_score: number }>("select intent_score from public.contacts where id = $1", [bob])).intent_score).toBe(Math.round(100 * Math.min(1, 0.85 + 0.35 * 0.85 + 0.12 * 0.15)));

    // Nothing new: nothing to do, and running it again adds nothing.
    expect(await svc("select * from public.intent_engagement_workspaces()")).toEqual([]);
    expect((await one<{ n: number }>("select public.intent_collect_engagement($1, now() - interval '1 day') as n", [ws])).n).toBe(0);

    // Bob joins a company: his engagement goes with him.
    await svc("update public.contacts set company_id = $2 where id = $1", [bob, company]);
    expect((await engagement(bob)).every((s) => s.company_id === company)).toBe(true);
  });

  it("a tracked click through to the workspace's pricing page, landing page or site is a visit", async () => {
    await svc("update public.outreach_messages set rfc_message_id = '<m1@acme.test>' where idempotency_key = 'k1'");
    const visit = (url: string) => one<{ ok: boolean }>("select public.record_intent_visit('<m1@acme.test>', $1) as ok", [url]);
    expect((await visit("https://www.acme.test/pricing")).ok).toBe(true);
    expect((await visit("https://www.acme.test/pricing")).ok).toBe(false); // once
    expect((await visit("https://climbos.app/p/acme/demo")).ok).toBe(true);
    expect((await visit("https://acme.test/about")).ok).toBe(true);
    expect((await visit("https://elsewhere.test/blog")).ok).toBe(false);
    expect((await one<{ ok: boolean }>("select public.record_intent_visit('<unknown>', 'https://www.acme.test/pricing') as ok")).ok).toBe(false);
    expect((await engagement(ann)).map((s) => s.reason)).toEqual(expect.arrayContaining(["Opened your pricing page", "Visited your landing page", "Visited your website"]));
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.record_intent_visit('<m1@acme.test>', 'https://www.acme.test/pricing')"))).rejects.toThrow(/permission denied/);
  });
});

describe("the daily pass", () => {
  it("learns weights once there are enough won and lost deals", async () => {
    const daily = makeIntentDaily({ db: workerDb() });
    await daily({}, ctx);
    expect((await one<{ learned: { deals: number; reason: string } }>("select learned from public.intent_settings where workspace_id = $1", [ws])).learned).toMatchObject({ deals: 0, reason: expect.stringMatching(/Needs 20/) });

    // 24 closed deals: funding came before most wins.
    for (let i = 0; i < 24; i++) {
      const won = i < 12;
      const c = (await one<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, $2) returning id", [ws, `Deal Co ${i}`])).id;
      await svc("insert into public.deals (workspace_id, title, company_id, stage, closed_at) values ($1, $2, $3, $4, now() - interval '5 days')", [ws, `Deal ${i}`, c, won ? "won" : "lost"]);
      if (won ? i < 10 : i === 12) {
        await svc("insert into public.company_signals (workspace_id, company_id, kind, title, event_at, dedupe_key) values ($1, $2, 'funding', 'Raised', now() - interval '30 days', 'f')", [ws, c]);
      }
    }
    await daily({}, ctx);
    const learned = (await one<{ learned: { deals: number; weights: { funding?: number }; kinds: { funding?: { deals: number } } } }>("select learned from public.intent_settings where workspace_id = $1", [ws])).learned;
    expect(learned.deals).toBe(24);
    expect(learned.kinds.funding?.deals).toBe(11);
    expect(learned.weights.funding).toBeGreaterThan(0.95);
    expect((await one<{ w: number }>("select public.intent_weight($1, 'funding') as w", [ws])).w).toBeCloseTo(learned.weights.funding!, 5);
    // Today's scores are kept for "Hot this week".
    expect((await one<{ n: number }>("select count(*)::int as n from public.company_intent_history where workspace_id = $1", [ws])).n).toBeGreaterThan(0);
  });
});
