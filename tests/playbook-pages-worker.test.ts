// Make it happen on the worker for the landing page and money playbooks, end
// to end against the real migrations (PGlite): new page drafts saved through
// save_playbook_page_draft, publish approvals, quotes from feedback, the
// store's synced numbers, fix briefs, and "Undo this run" putting the old
// draft back. The owner's website is a fake reader; nothing reaches the network.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makePlaybookRun } from "../apps/worker/src/tasks/playbook-run";
import { estimateRun, puckProblems, RECIPES, storedEstimate, type SitePageElements } from "../packages/runs/src";
import { planFacts } from "../packages/runs/src/testing";
import { CTA, FORM, HERO, puck } from "../packages/runs/src/testing-pages";

const quiet = createLog({ level: "error", write: () => {} });
const svc = { role: "service_role" as const };
type Who = { userId?: string; role?: "service_role" };

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let worker: Database;
const read: string[] = [];

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;

const contact: SitePageElements = {
  url: "https://brightsmile.example/contact",
  ok: true,
  title: "Contact",
  h1: "Get in touch",
  forms: [{ submit: "Send", fields: [{ name: "email", label: "Email", type: "email", required: true }, { name: "company", label: "Company", type: "text", required: false }] }],
  actions: [{ text: "Book now", href: "/book" }, { text: "Call us", href: "tel:1" }],
  prices: [],
  quotes: 0,
};

const task = () =>
  makePlaybookRun({
    db: worker,
    serviceDeps: {
      leads: { find: async () => ({ companies: [], place: { name: "x", bbox: [0, 0, 1, 1] } }), attribution: "" },
      enrich: { paidCostCredits: 0, enrich: async () => { throw new Error("not used"); } },
      appUrl: "https://climbos.app",
      pages: {
        readPage: async (url) => {
          read.push(url);
          return url === contact.url ? contact : { url, ok: false, problem: "it didn't answer", title: null, h1: null, forms: [], actions: [], prices: [], quotes: 0 };
        },
      },
    },
  });

async function plan(key: string, params: unknown) {
  const recipe = RECIPES.get(key)!;
  const p = recipe.params.parse(params);
  const estimate = storedEstimate(estimateRun(recipe, p, planFacts()));
  return (await one<{ id: string }>({ userId: editor }, "select public.create_playbook_run($1, null, $2, $3, $4::jsonb, '[]', $5::jsonb) as id", [ws, key, recipe.title, JSON.stringify(p), JSON.stringify(estimate)])).id;
}

type RunRow = { status: string; error: string | null; state: { steps: { summary?: string; error?: string }[]; briefs: { title: string; items: { what: string; where: string; snippet?: string }[] }[] } };

async function start(run: string) {
  const job = (await one<{ j: string }>({ userId: editor }, "select public.start_playbook_run($1) as j", [run])).j;
  await task()({ request_id: job, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 });
  return one<RunRow>(svc, "select status, error, state from public.playbook_runs where id = $1", [run]);
}

async function newPage(slug: string, blocks: { type: string; props: Record<string, unknown> }[]) {
  return (await one<{ id: string }>({ userId: editor }, "insert into public.landing_pages (workspace_id, slug, title, data) values ($1, $2, $3, $4::jsonb) returning id", [ws, slug, `Page ${slug}`, JSON.stringify(puck(blocks))])).id;
}

beforeAll(async () => {
  db = await freshDatabase();
  worker = createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
  owner = await createUser(db, "owner@brightsmile.example");
  editor = await createUser(db, "editor@brightsmile.example");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Bright Smile', 'bright') as id")).id;
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
  await q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 100, 'test', 'start')", [ws]);
});

describe("pages playbooks on the worker", () => {
  it("adds page_draft to the run item kinds and keeps every other module's", async () => {
    const def = (await one<{ d: string }>(svc, "select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'playbook_run_items_kind_check'")).d;
    for (const k of ["page_draft", "journey", "journey_enrollments", "outreach_batch", "fix_brief"]) expect(def).toContain(k);
  });

  it("one-clear-next-step: a new draft, a publish approval and a fix brief; undo puts the old draft back", async () => {
    const page = await newPage("spring", [{ type: "Hero", props: HERO }, { type: "CallToAction", props: CTA }, { type: "LeadForm", props: FORM }]);
    const before = (await one<{ data: unknown }>(svc, "select data from public.landing_pages where id = $1", [page])).data;
    const run = await plan("one-clear-next-step", { pageIds: [page], ctaLabel: "Book a visit", ctaHref: "#contact", siteHref: "/book", siteUrls: [contact.url, "https://brightsmile.example/"] });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Made new drafts of 1 page: Page spring.",
      "Sent 1 page to Approvals.",
      "Read 1 page: 1 form, 2 buttons. Couldn't read 1.",
      "Wrote a fix brief with 3 changes for your website.",
    ]);
    expect(read).toEqual([contact.url, "https://brightsmile.example/"]);

    const p = await one<{ data: { content: { type: string; props: Record<string, unknown> }[] }; status: string; publish_approval_id: string | null; published_data: unknown }>(svc, "select data, status, publish_approval_id, published_data from public.landing_pages where id = $1", [page]);
    expect(puckProblems(p.data)).toEqual([]);
    expect(p.data.content[0]!.props).toMatchObject({ primaryLabel: "Book a visit", secondaryLabel: "" });
    expect(p.data.content[1]!.props).toMatchObject({ buttonLabel: "Book a visit", buttonHref: "#contact" });
    expect(p.status).toBe("draft"); // nothing went live
    const approval = await one<{ kind: string; status: string }>(svc, "select kind, status::text as status from public.approvals where id = $1", [p.publish_approval_id]);
    expect(approval).toEqual({ kind: "page.publish", status: "pending" });
    expect(r.state.briefs[0]!.items.map((i) => i.where)).toEqual([
      "the top of https://brightsmile.example/contact, under the heading “Get in touch”, and after the last section before the footer",
      "https://brightsmile.example/contact",
      "https://brightsmile.example/",
    ]);

    const items = await q<{ kind: string; link: string | null }>(svc, "select kind, link from public.playbook_run_items where run_id = $1 order by id", [run]);
    expect(items).toEqual([{ kind: "page_draft", link: `pages/${page}/edit` }, { kind: "fix_brief", link: null }]);

    // Only the run's own worker step can save drafts.
    await expect(q({ userId: editor }, "select public.save_playbook_page_draft($1, $2, '{\"root\":{},\"content\":[]}'::jsonb)", [run, page])).rejects.toThrow(/Only the running playbook/);

    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r).toEqual({ undone: 2, kept: 0 });
    const back = await one<{ data: unknown; publish_approval_id: string | null }>(svc, "select data, publish_approval_id from public.landing_pages where id = $1", [page]);
    expect(back.data).toEqual(before);
    expect(back.publish_approval_id).toBeNull();
    expect((await one<{ status: string }>(svc, "select status::text as status from public.approvals where id = $1", [p.publish_approval_id])).status).toBe("expired");
  });

  it("undo keeps a draft the owner edited after the run", async () => {
    const page = await newPage("autumn", [{ type: "Hero", props: HERO }]);
    const run = await plan("one-clear-next-step", { pageIds: [page], ctaLabel: "Book a visit", ctaHref: "#contact", publish: "no" });
    const r = await start(run);
    expect(r.status).toBe("done");
    expect(r.state.steps[1]!.summary).toBe("Kept 1 draft unpublished. Publish it from Landing pages.");
    await q({ userId: editor }, "update public.landing_pages set data = jsonb_set(data, '{root,props,title}', '\"Edited\"') where id = $1", [page]);
    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    // The page_draft trigger keeps it (the run's only item); the totals count it as kept.
    expect(undone.r).toEqual({ undone: 0, kept: 1 });
    const item = await one<{ state: string; note: string }>(svc, "select state, note from public.playbook_run_items where run_id = $1 and kind = 'page_draft'", [run]);
    expect(item).toEqual({ state: "kept", note: "Kept: the page was edited after the run. Open it to change it back." });
    expect((await one<{ t: string }>(svc, "select data -> 'root' -> 'props' ->> 'title' as t from public.landing_pages where id = $1", [page])).t).toBe("Edited");
  });

  it("show-testimonials-where-people-decide: quotes come from feedback, only with permission", async () => {
    const page = await newPage("offer", [{ type: "Hero", props: HERO }, { type: "LeadForm", props: FORM }]);
    const fb = (await one<{ id: string }>(svc, "insert into public.feedback (workspace_id, source, author, rating, text) values ($1, 'review', 'Maria Gomez', 5, 'Fixed my tooth in one visit.') returning id", [ws])).id;
    const run = await plan("show-testimonials-where-people-decide", { pageIds: [page], quoteIds: [fb], permission: ["yes"], siteUrls: [contact.url] });
    const r = await start(run);
    expect(r.status).toBe("done");
    const blocks = (await one<{ data: { content: { type: string; props: Record<string, unknown> }[] } }>(svc, "select data from public.landing_pages where id = $1", [page])).data.content;
    expect(blocks.map((b) => b.type)).toEqual(["Hero", "Testimonial", "LeadForm"]);
    expect(blocks[1]!.props).toMatchObject({ quote: "Fixed my tooth in one visit.", name: "Maria G.", role: "Review" });
    expect(r.state.briefs[0]!.items[0]!.snippet).toContain("“Fixed my tooth in one visit.”");
  });
});

describe("money playbooks on the worker", () => {
  it("free-delivery-threshold: uses the store's synced numbers when orders can't be read live, and says so", async () => {
    const conn = (
      await one<{ id: string }>(
        svc,
        `insert into public.connections (workspace_id, provider, account_label, external_id, settings, status)
         values ($1, 'shopify', 'brightmugs.myshopify.com', 'brightmugs.myshopify.com', $2::jsonb, 'connected') returning id`,
        [ws, JSON.stringify({ shop: "brightmugs.myshopify.com", currency: "USD", insights: { aov: 48, boughtTogether: [] }, sync: { at: "2026-11-29T00:00:00Z" } })],
      )
    ).id;
    expect(conn).toBeTruthy();
    for (const [metric, value] of [["orders", 10], ["revenue", 480], ["discounts", 24], ["shipping", 50]] as const)
      await q(svc, "insert into public.daily_facts (workspace_id, date, metric, dimension, value, source) values ($1, current_date - 3, $2, '', $3, 'shopify')", [ws, metric, value]);
    const run = await plan("free-delivery-threshold", { threshold: 60 });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toBe("Couldn't read orders one by one (Reading orders isn't set up on climbOS's background worker yet.), so this uses the last sync: 10 orders in 90 days, $48 average.");
    expect(r.state.steps[1]!.summary).toBe("Free delivery above $60. Wrote the Shopify steps.");
    expect(r.state.briefs[0]!.title).toBe("Free delivery over $60 in Shopify");
    // Nothing in the store changed: the only thing made is the brief.
    expect(await q<{ kind: string }>(svc, "select kind from public.playbook_run_items where run_id = $1", [run])).toEqual([{ kind: "fix_brief" }]);
  });
});
