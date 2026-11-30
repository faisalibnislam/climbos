// The content, ads, experiments and insights playbooks on the worker, end to
// end against the real migrations (PGlite): the playbook_run task with the
// database-backed services and a mock AI model. Nothing here reaches the
// network, a social network, an ad platform or a review site.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { makePlaybookRun } from "../apps/worker/src/tasks/playbook-run";
import { estimateRun, RECIPES, storedEstimate } from "../packages/runs/src";
import { planFacts } from "../packages/runs/src/testing";

const quiet = createLog({ level: "error", write: () => {} });
const KEY = randomBytes(32);
const svc = { role: "service_role" as const };
type Who = { userId?: string; role?: "service_role" };

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let worker: Database;
const prompts: string[] = [];

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;
const count = async (sql: string, args: unknown[] = []) => Number((await one<{ n: number }>(svc, sql, args)).n);

/** Writes copy that passes climbOS's checks, by what the prompt asks for. */
const model = new MockLanguageModelV4({
  provider: "mock",
  modelId: "mock-copy",
  doGenerate: async (options) => {
    const text = JSON.stringify(options.prompt);
    prompts.push(text);
    const out = text.includes("reply from the business owner")
      ? { title: "Reply", body: "Thank you for taking the time to tell us. We're sorry about the wait, and we'd like to put it right, so please get in touch with us directly." }
      : text.includes("opening of a helpful blog article")
        ? { title: "Looking after children's teeth", body: ["Children's teeth need the same care as ours, and good habits start early.", "Brush twice a day with a small, soft brush, and help them until they can do it well on their own.", "Bring them to a check-up so they get used to the chair and we can spot anything early, long before it hurts. If you have questions about your own family, get in touch and we will gladly help."].join("\n\n") }
        : text.includes("headline for a landing page")
        ? { title: "A free first visit for new patients", body: "Book online and we'll confirm your visit within a working day." }
        : { title: "Answering a question we hear often", body: "Here is a plain answer to a question our patients ask us often. If it's on your mind, get in touch and we'll talk it through with you." };
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 60, text: 60, reasoning: 0 } },
      warnings: [],
    };
  },
});

const task = () =>
  makePlaybookRun({
    db: worker,
    serviceDeps: {
      leads: { find: async () => ({ companies: [], place: { name: "x", bbox: [0, 0, 1, 1] } }), attribution: "© OpenStreetMap" },
      enrich: { paidCostCredits: 0, enrich: async () => { throw new Error("no enrichment here"); } },
      appUrl: "https://climbos.app",
      enrichGapMs: 0,
    },
    ai: { env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model },
  });

async function plan(key: string, params: unknown, who = editor) {
  const recipe = RECIPES.get(key)!;
  const p = recipe.params.parse(params);
  const estimate = storedEstimate(estimateRun(recipe, p, planFacts()));
  return (await one<{ id: string }>({ userId: who }, "select public.create_playbook_run($1, null, $2, $3, $4::jsonb, '[]', $5::jsonb) as id", [ws, key, recipe.title, JSON.stringify(p), JSON.stringify(estimate)])).id;
}

type RunRow = { status: string; error: string | null; state: { steps: { summary?: string; error?: string }[]; briefs: { kind?: string; title: string; items: { what: string; snippet?: string; href?: string }[] }[] } };

async function start(run: string, who = editor) {
  const job = (await one<{ j: string }>({ userId: who }, "select public.start_playbook_run($1) as j", [run])).j;
  await task()({ request_id: job, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 });
  return one<RunRow>(svc, "select status, error, state from public.playbook_runs where id = $1", [run]);
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

beforeAll(async () => {
  db = await freshDatabase();
  worker = createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
  owner = await createUser(db, "owner@clinic.example");
  editor = await createUser(db, "editor@clinic.example");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Bright Smile', 'bright') as id")).id;
  await joinTeam(db, editor, "member");
  await q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 100, 'test', 'start')", [ws]);
  await q(svc, "update public.business_profiles set website_url = 'https://brightsmile.example', customers = 'families', offerings = 'dental check-ups' where workspace_id = $1", [ws]);
  await q(svc, "insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
  await q(svc, "insert into public.connections (workspace_id, provider, external_id, status) values ($1, 'social_linkedin', 'li-1', 'connected')", [ws]);
  await q({ userId: editor }, "select public.import_feedback($1, $2::jsonb)", [
    ws,
    JSON.stringify([
      { source: "review", text: "The waiting time was awful and nobody apologised for it.", rating: 1, author: "Bo Jones", created_at: daysAgo(5), external_id: "r1" },
      { source: "review", text: "Waiting time far too long again, really disappointing visit.", rating: 2, author: "Cy Diaz", created_at: daysAgo(9), external_id: "r2" },
      { source: "review", text: "Lovely, gentle dentist and the kids actually enjoyed it. Do you open on Saturdays?", rating: 5, author: "Ann Lee", created_at: daysAgo(12), external_id: "r3" },
      { source: "survey", text: "Booking online was quick and easy.", rating: null, created_at: daysAgo(20), external_id: "s1" },
    ]),
  ]);
});

describe("content playbooks on the worker", () => {
  it("plan-steady-helpful-content: drafts in Content, one approval per post with the posts' hashes; undo removes them", async () => {
    const run = await plan("plan-steady-helpful-content", { themes: ["Caring for children's teeth"], posts: 2, blogs: 1, weeks: 2, channels: ["linkedin", "x"], link: "https://brightsmile.example/book", weekday: "tue", hour: 10 });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toMatch(/^Planned 3 pieces from .* \(UTC: set your time zone in Settings\); 2 answer questions customers asked\.$/);
    const items = await q<{ id: string; kind: string; status: string; channels: string[]; approval_id: string | null; body: string }>(svc, "select id, kind::text, status::text, channels, approval_id, body from public.content_items where workspace_id = $1 order by scheduled_at", [ws]);
    expect(items.map((i) => [i.kind, i.status, i.channels])).toEqual(
      expect.arrayContaining([
        ["social", "draft", ["linkedin"]],
        ["blog", "draft", []],
      ]),
    );
    expect(items.filter((i) => i.approval_id)).toHaveLength(2);
    for (const i of items) expect(i.body).toContain("https://brightsmile.example/book");
    const approvals = await q<{ ok: boolean; status: string }>(svc, "select a.payload_hash = public.content_publish_hash(c) as ok, a.status::text from public.approvals a join public.content_items c on c.approval_id = a.id where a.kind = 'content.publish' and c.workspace_id = $1", [ws]);
    expect(approvals).toEqual([{ ok: true, status: "pending" }, { ok: true, status: "pending" }]);
    expect(await q(svc, "select credits, status, error from public.ai_runs where playbook_run_id = $1", [run])).toEqual([1, 2, 3].map(() => ({ credits: 1, status: "succeeded", error: null })));

    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r).toEqual({ undone: 3, kept: 0 });
    expect(await count("select count(*)::integer as n from public.content_items where workspace_id = $1", [ws])).toBe(0);
    expect(await count("select count(*)::integer as n from public.approvals where workspace_id = $1 and kind = 'content.publish' and status = 'pending'", [ws])).toBe(0);
  });


  it("undo counts a post its trigger kept (already posted) as kept, not undone", async () => {
    const run = await plan("plan-steady-helpful-content", { themes: ["Caring for children's teeth"], posts: 2, blogs: 1, weeks: 2, channels: ["linkedin", "x"], link: "https://brightsmile.example/book", weekday: "tue", hour: 10 });
    expect((await start(run)).status).toBe("done");
    const posted = (await one<{ ref: string }>(svc, "select ref from public.playbook_run_items where run_id = $1 and kind = 'content_item' order by id limit 1", [run])).ref;
    await q(svc, "update public.content_items set status = 'published' where id = $1", [posted]);
    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r).toEqual({ undone: 2, kept: 1 });
    expect(await one(svc, "select state, note from public.playbook_run_items where run_id = $1 and ref = $2", [run, posted])).toEqual({ state: "kept", note: "Already posted." });
    expect(await one(svc, "select details from public.audit_log where target_id = $1 and action = 'playbook.undone'", [run])).toEqual({ details: { undone: 2, kept: 1 } });
    await q(svc, "delete from public.content_items where workspace_id = $1", [ws]);
  });
  it("read-complaints-first: the existing analysis (stored for Customer insights) and a report with quotes and fixes", async () => {
    const run = await plan("read-complaints-first", { days: 90, top: 3 });
    const r = await start(run);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toMatch(/^Read 4 pieces of feedback: 2 read as a complaint, across \d+ themes?\.$/);
    const brief = r.state.briefs[0]!;
    expect(brief.kind).toBe("report");
    expect(brief.items[0]!.what).toMatch(/^“waiting time”: 2 complaints/i);
    expect(brief.items[0]!.href).toBe("journeys");
    expect(await count("select count(*)::integer as n from public.feedback where workspace_id = $1 and sentiment is not null and cardinality(themes) > 0", [ws])).toBeGreaterThanOrEqual(2);
    expect(await count("select count(*)::integer as n from public.ai_runs where playbook_run_id = $1", [run])).toBe(0);
  });

  it("reply-to-every-review: copy-ready replies for each review, nothing posted anywhere", async () => {
    const reviews = await q<{ id: string; text: string }>(svc, "select id, text from public.feedback where workspace_id = $1 and source = 'review' order by created_at desc", [ws]);
    const run = await plan("reply-to-every-review", { reviews: reviews.map((x) => ({ ...x, createdAt: daysAgo(1) })), picks: reviews.map((x) => x.id), days: 90, signoff: "Ann at Bright Smile" });
    const r = await start(run);
    expect(r.status).toBe("done");
    const brief = r.state.briefs[0]!;
    expect(brief.kind).toBe("copy");
    expect(brief.items).toHaveLength(3);
    expect(brief.items[0]!.snippet).toMatch(/get in touch with us directly\.\n\nAnn at Bright Smile$/);
    expect(r.state.steps[0]!.summary).toContain("Nothing was posted");
  });

  it("cap-ad-spend-while-testing: the owner's cap from real spend, alerts on; undo puts both back", async () => {
    const account = (await one<{ id: string }>({ userId: editor }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'meta', '123456789', 'Bright ads', 'GBP') returning id", [ws])).id;
    await q(svc, "insert into public.ad_account_daily_spend (ad_account_id, workspace_id, date, currency, spend_minor) values ($1, $2, current_date, 'GBP', 12040)", [account, ws]);
    await q({ userId: owner }, "select public.set_ad_spend_cap($1, 80000, 'GBP')", [ws]);
    await q({ userId: owner }, "select public.set_my_notification_pref('ads', 'email', false)");

    // A Member can't raise the cap (that's spending money): it fails plainly and changes nothing.
    const raise = await start(await plan("cap-ad-spend-while-testing", { cap: 90_000, currency: "GBP" }));
    expect(raise).toMatchObject({ status: "failed", error: expect.stringMatching(/^Only an Owner or Admin can set or raise the monthly ad cap\. Members may lower it\.$/) });
    expect(await one(svc, "select monthly_cap_minor::integer as cap from public.ad_spend_caps where workspace_id = $1", [ws])).toEqual({ cap: 80_000 });

    const run = await plan("cap-ad-spend-while-testing", { cap: 45_000, currency: "GBP", alerts: "on" }, owner);
    const r = await start(run, owner);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null]);
    expect(r.state.steps[0]!.summary).toBe("Set your monthly ad cap to £450.00. It was £800.00. Spent so far this month: £120.40.");
    expect(await one(svc, "select monthly_cap_minor::integer as cap, currency from public.ad_spend_caps where workspace_id = $1", [ws])).toEqual({ cap: 45_000, currency: "GBP" });
    expect(await one(svc, "select public.notification_wanted($1, 'ads.paused', 'email') as email", [owner])).toEqual({ email: true });
    expect(r.state.briefs[0]!.items[0]!.what).toBe("Set an account spending limit of £450.00 or less");

    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: owner }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r).toEqual({ undone: 3, kept: 0 });
    expect(await one(svc, "select monthly_cap_minor::integer as cap from public.ad_spend_caps where workspace_id = $1", [ws])).toEqual({ cap: 80_000 });
    expect(await one(svc, "select public.notification_wanted($1, 'ads.paused', 'email') as email", [owner])).toEqual({ email: false });
  });

  it("test-stronger-offer: a draft variant with only the offer changed, an experiment, both in Approvals; undo removes them", async () => {
    const page = (
      await one<{ id: string }>(
        { userId: editor },
        "insert into public.landing_pages (workspace_id, slug, title, data) values ($1, 'home', 'Home', $2::jsonb) returning id",
        [ws, JSON.stringify({ root: { props: {} }, content: [{ type: "Hero", props: { id: "Hero-1", headline: "Family dentist", subheadline: "Book a check-up", primaryLabel: "Book now", primaryHref: "#" } }] })],
      )
    ).id;
    await q(svc, "insert into public.page_views (page_id, workspace_id, day, views) values ($1, $2, current_date, 900)", [page, ws]);
    const run = await plan("test-stronger-offer", { pages: [{ id: page, slug: "home", title: "Home", status: "draft", views: 900, responses: 0 }], pageId: page, offer: "A free first visit for new patients", current: "Book a check-up" });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null]);
    const variant = await one<{ id: string; slug: string; data: { content: { props: Record<string, string> }[] }; publish_approval_id: string | null }>(svc, "select id, slug, data, publish_approval_id from public.landing_pages where workspace_id = $1 and id <> $2", [ws, page]);
    expect(variant.slug).toBe("home-offer");
    expect(variant.data.content[0]!.props).toMatchObject({ headline: "A free first visit for new patients", subheadline: "Book online and we'll confirm your visit within a working day.", primaryLabel: "Book now" });
    expect(variant.publish_approval_id).not.toBeNull();
    const exp = await one<{ id: string; status: string; variations: { name: string }[]; start_approval_id: string | null }>(svc, "select id, status::text, variations, start_approval_id from public.experiments where workspace_id = $1", [ws]);
    expect(exp.status).toBe("draft");
    expect(exp.variations.map((v) => v.name)).toEqual(["Current page (/p/bright/home)", "Stronger offer (/p/bright/home-offer)"]);
    expect(exp.start_approval_id).not.toBeNull();
    expect(r.state.steps[2]!.summary).toContain("don't split visitors by themselves yet");

    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r).toEqual({ undone: 2, kept: 0 });
    expect(await count("select count(*)::integer as n from public.landing_pages where workspace_id = $1", [ws])).toBe(1);
    expect(await count("select count(*)::integer as n from public.experiments where workspace_id = $1", [ws])).toBe(0);
    expect(await count("select count(*)::integer as n from public.approvals where workspace_id = $1 and kind in ('page.publish', 'experiment.start') and status = 'pending'", [ws])).toBe(0);
  });
});
