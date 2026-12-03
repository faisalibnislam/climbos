// Make it happen on the worker, end to end against the real migrations
// (PGlite): the playbook_run task with the database-backed services, a fake
// map search, fake website enrichment and a mock AI model. Nothing here
// reaches the network or a mailbox.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { makePlaybookRun, makePlaybookSchedules } from "../apps/worker/src/tasks/playbook-run";
import type { CompanyEnrichment } from "../apps/worker/src/tasks/enrich-company";
import { estimateRun, RECIPES, storedEstimate } from "../packages/runs/src";
import { planFacts } from "../packages/runs/src/testing";
import type { Company } from "../packages/leads/src";

const quiet = createLog({ level: "error", write: () => {} });
const KEY = randomBytes(32);
const svc = { role: "service_role" as const };
type Who = { userId?: string; role?: "service_role" };

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let worker: Database;
const drafted: string[] = [];

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;

const place = (category: string, city: string, i: number): Company => {
  const slug = `${category}${city}${i}`.toLowerCase().replace(/[^a-z0-9]/g, "");
  return { name: `${category} ${city} ${i}`, website: `https://${slug}.example`, domain: `${slug}.example`, phone: "+1 512 555 0100", email: null, address: `${i} Main St`, city, postcode: null, country: "US", lat: null, lon: null, category, source: { kind: "openstreetmap", id: `node/${slug}`, url: "https://www.openstreetmap.org/" } };
};

const enrichment = (domain: string): CompanyEnrichment =>
  ({
    facts: { url: `https://${domain}/`, title: domain, description: null, emails: [], phones: [], socials: [], people: [], tech: [{ name: "WordPress", category: "CMS" }], contactPage: null, address: null },
    pattern: null,
    companyEmail: null,
    people: [
      {
        name: "Ana Lee", firstName: "Ana", lastName: "Lee", role: "Owner", seniority: "owner", linkedin: null, foundOn: `https://${domain}/team`,
        email: { address: `ana@${domain}`, status: "valid", source: "reacher", confidence: 0.95 }, phone: null, log: [], costCredits: 0,
      },
    ],
    log: [],
    costCredits: 0,
  }) as unknown as CompanyEnrichment;

/** Writes the email from the data it was given, mentioning the company by name. */
const model = new MockLanguageModelV4({
  provider: "mock",
  modelId: "mock-drafts",
  doGenerate: async (options) => {
    const text = JSON.stringify(options.prompt);
    const name = /\\"name\\": \\"([^\\]+)\\"/.exec(text)?.[1] ?? "your team";
    const link = /(https:\/\/climbos\.app\/l\/[a-z0-9-]+)/.exec(text)?.[1];
    drafted.push(name);
    const body = `Hi Ana,\n\nI noticed ${name} runs on WordPress and serves people across Austin. We build booking pages for businesses like yours.${link ? ` Share ${link} with anyone who needs us.` : ""}\n\nWould a short call next week be useful?`;
    return {
      content: [{ type: "text", text: JSON.stringify({ subject: `An idea for ${name}`, body }) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 120, text: 120, reasoning: 0 } },
      warnings: [],
    };
  },
});

const task = () =>
  makePlaybookRun({
    db: worker,
    serviceDeps: {
      leads: { find: async ({ category, place: p }) => ({ companies: [1, 2, 3].map((i) => place(category, p, i)), place: { name: p, bbox: [0, 0, 1, 1] } }), attribution: "© OpenStreetMap" },
      enrich: { paidCostCredits: 0, enrich: async (c) => enrichment(c.domain ?? "example.com") },
      appUrl: "https://climbos.app",
      enrichGapMs: 0,
    },
    ai: { env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model },
  });

async function plan(key: string, params: unknown, rec: string | null = null) {
  const recipe = RECIPES.get(key)!;
  const p = recipe.params.parse(params);
  const estimate = storedEstimate(estimateRun(recipe, p, planFacts()));
  return (await one<{ id: string }>({ userId: editor }, "select public.create_playbook_run($1, $2, $3, $4, $5::jsonb, '[]', $6::jsonb) as id", [ws, rec, key, recipe.title, JSON.stringify(p), JSON.stringify(estimate)])).id;
}

async function work(job: string) {
  await task()({ request_id: job, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 });
}
async function start(run: string) {
  await work((await one<{ j: string }>({ userId: editor }, "select public.start_playbook_run($1) as j", [run])).j);
  return one<Record<string, unknown> & { status: string; state: { steps: { summary?: string; error?: string }[]; waiting?: { key: string; options: { value: string }[]; value: string[] } } }>(svc, "select * from public.playbook_runs where id = $1", [run]);
}

beforeAll(async () => {
  db = await freshDatabase();
  worker = createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
  owner = await createUser(db, "owner@agency.example");
  editor = await createUser(db, "editor@agency.example");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Bright Smile', 'bright') as id")).id;
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
  await q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 100, 'test', 'start')", [ws]);
  await q(svc, "update public.business_profiles set sender_name = 'Ann at Bright Smile', postal_address = '1 Congress Ave, Austin TX', website_url = 'https://brightsmile.example', customers = 'dental clinics' where workspace_id = $1", [ws]);
  await q({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', 'ann@brightsmile.example', '{}', $2)", [ws, seal("refresh-token", KEY)]);
  await q(svc, "insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
});

describe("playbook runs on the worker", () => {
  it("build-nearby-business-list: finds, saves a list, enriches, scores and adds cards, recording everything", async () => {
    const run = await plan("build-nearby-business-list", { kinds: ["dentist"], places: ["Austin", "Dallas"], total: 6, keep: 5, enrich: 4, pipeline: 2, listName: "Dentist prospects" });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Found 6 businesses in 2 searches.",
      "Saved 5 companies as “Dentist prospects” (5 new to your leads).",
      "Enriched 4 companies.",
      "Added 2 companies to the pipeline.",
    ]);
    expect(Number((await one<{ n: number }>(svc, "select count(*)::integer as n from public.companies where workspace_id = $1", [ws])).n)).toBe(5);
    expect(Number((await one<{ n: number }>(svc, "select count(*)::integer as n from public.contacts where workspace_id = $1", [ws])).n)).toBe(4);
    expect(Number((await one<{ n: number }>(svc, "select count(*)::integer as n from public.deals where workspace_id = $1 and source = 'make_it_happen'", [ws])).n)).toBe(2);
    expect(Number((await one<{ n: number }>(svc, "select count(*)::integer as n from public.companies where workspace_id = $1 and fit_score is not null", [ws])).n)).toBe(4);
    const items = await q<{ kind: string }>(svc, "select kind from public.playbook_run_items where run_id = $1", [run]);
    expect(items.filter((i) => i.kind === "company")).toHaveLength(5);
    expect(items.filter((i) => i.kind === "list")).toHaveLength(1);
    expect(items.filter((i) => i.kind === "deal")).toHaveLength(2);
    expect(await one(svc, "select status from public.job_requests where id = $1", [r.job_request_id])).toEqual({ status: "done" });
    expect((await one<{ p: { percent?: number } }>(svc, "select progress as p from public.job_requests where id = $1", [r.job_request_id])).p.percent).toBe(100);
  });

  it("weekly repeats skip companies already in leads and reuse the list", async () => {
    const first = (await one<{ id: string }>(svc, "select id from public.playbook_runs where workspace_id = $1 and playbook_key = 'build-nearby-business-list' order by created_at limit 1", [ws])).id;
    await q({ userId: editor }, "select public.schedule_playbook_run($1, $2::jsonb)", [first, JSON.stringify({ ...RECIPES.get("build-nearby-business-list")!.weekly!(RECIPES.get("build-nearby-business-list")!.params.parse({ kinds: ["dentist"], places: ["Austin", "Dallas"], total: 6, keep: 5, enrich: 0, pipeline: 0, listName: "Dentist prospects" })) })]);
    await q(svc, "update public.playbook_schedules set next_run_at = now() - interval '1 minute' where source_run_id = $1", [first]);
    await makePlaybookSchedules({ db: worker })({}, { log: quiet, attempts: 1, maxAttempts: 1 });
    const repeat = await one<{ id: string; job_request_id: string }>(svc, "select id, job_request_id from public.playbook_runs where workspace_id = $1 and schedule_id is not null and id <> $2", [ws, first]);
    await work(repeat.job_request_id);
    const r = await one<{ status: string; state: { steps: { summary: string }[] } }>(svc, "select status, state from public.playbook_runs where id = $1", [repeat.id]);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toBe("Found 1 business not already in your leads in 2 searches.");
    expect(Number((await one<{ n: number }>(svc, "select count(*)::integer as n from public.lead_lists where workspace_id = $1 and name = 'Dentist prospects'", [ws])).n)).toBe(1);
  });

  it("personal-outreach-to-best-fit: drafts a personal email per prospect with AI within the reservation, in one approval, leaving the credit ledger alone", async () => {
    const companies = await q<{ id: string; name: string }>(svc, "select c.id, c.name from public.companies c where c.workspace_id = $1 and exists (select 1 from public.contacts p where p.company_id = c.id) order by c.name limit 3", [ws]);
    const before = Number((await one<{ b: number }>(svc, "select sum(delta)::integer as b from public.credit_ledger where workspace_id = $1", [ws])).b);
    const run = await plan("personal-outreach-to-best-fit", {
      count: 3,
      prospects: companies.map((c) => ({ companyId: c.id, name: c.name, enriched: true, contactsWithEmail: 1 })),
      include: Object.fromEntries(companies.map((c) => [c.id, "yes"])),
      angle: "We build booking pages that fill empty chairs",
    });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps[2]!.summary).toBe("Drafted 3 personal emails; they wait in Approvals.");
    const batch = await one<{ id: string; status: string; approval_id: string }>(svc, "select id, status::text, approval_id from public.outreach_batches where workspace_id = $1 and name = 'Personal outreach'", [ws]);
    expect(batch.status).toBe("pending");
    const items = await q<{ message: { subject: string; body: string } }>(svc, "select message from public.outreach_items where batch_id = $1", [batch.id]);
    expect(items).toHaveLength(3);
    for (const i of items) expect(i.message.subject).toMatch(/^An idea for /);
    expect(await one(svc, "select payload_hash = public.outreach_batch_hash($2) as ok, status::text from public.approvals where id = $1", [batch.approval_id, batch.id])).toEqual({ ok: true, status: "pending" });
    const ai = await q<{ credits: number; status: string }>(svc, "select credits, status from public.ai_runs where playbook_run_id = $1", [run]);
    expect(ai).toEqual([1, 2, 3].map(() => ({ credits: 1, status: "succeeded" })));
    expect(await one(svc, "select reserved_credits, used_credits, refunded_credits from public.playbook_runs where id = $1", [run])).toEqual({ reserved_credits: 3, used_credits: 3, refunded_credits: 0 });
    expect(Number((await one<{ b: number }>(svc, "select sum(delta)::integer as b from public.credit_ledger where workspace_id = $1", [ws])).b)).toBe(before);
  });

  it("partner-referrals: pauses for the owner to pick, then partners, referral codes and intros; undo removes them", async () => {
    const run = await plan("partner-referrals", { partnerKinds: ["accountant"], places: ["Austin"], maxPartners: 2, destination: "https://brightsmile.example/book", angle: "We share the same clients" });
    const paused = await start(run);
    expect(paused.status).toBe("needs_input");
    expect(paused.state.waiting!.key).toBe("partners");
    expect(paused.state.waiting!.value).toHaveLength(2);
    const pick = paused.state.waiting!.options.slice(0, 2).map((o) => o.value);
    const job = (await one<{ j: string }>({ userId: owner }, "select public.answer_playbook_run($1, 'partners', $2::jsonb) as j", [run, JSON.stringify(pick)])).j;
    await work(job);
    const r = await one<{ status: string; state: { steps: { summary?: string; error?: string }[] } }>(svc, "select status, state from public.playbook_runs where id = $1", [run]);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null, null]);
    expect(r.status).toBe("done");
    const links = await q<{ code: string; destination: string }>(svc, "select code, destination from public.tracked_links where workspace_id = $1", [ws]);
    expect(links).toHaveLength(2);
    expect(links[0]!.destination).toBe("https://brightsmile.example/book");
    const bodies = await q<{ body: string }>(svc, "select i.message ->> 'body' as body from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id where b.name = 'Partner intros'", []);
    expect(bodies).toHaveLength(2);
    for (const b of bodies) expect(b.body).toMatch(/https:\/\/climbos\.app\/l\/ref-[0-9a-f]{6}/);

    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r.kept).toBe(0);
    expect(await q(svc, "select 1 from public.tracked_links where workspace_id = $1", [ws])).toHaveLength(0);
    expect(await q(svc, "select 1 from public.partners where workspace_id = $1", [ws])).toHaveLength(0);
    expect(await q(svc, "select 1 from public.outreach_batches where name = 'Partner intros'")).toHaveLength(0);
  });

  it("import-existing-contacts: imports the uploaded file, tags from its column and adds warm contacts to the pipeline", async () => {
    const rows = [
      { full_name: "Pat Past", email: "pat@pastco.example", company: "Past Co", company_domain: "pastco.example" },
      { full_name: "Wes Warm", email: "wes@warmco.example", company: "Warm Co", company_domain: "warmco.example" },
    ];
    const batch = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_import_batches (workspace_id, kind, data, rows_total, filename) values ($1, 'people', $2::jsonb, 2, 'crm.csv') returning id", [ws, JSON.stringify(rows)])).id;
    const run = await plan("import-existing-contacts", {
      file: { batchId: batch, filename: "crm.csv", rows: 2, columns: ["Name", "Email", "Status"] },
      column: "Status",
      mode: "column",
      tags: { "pat@pastco.example": "p", "wes@warmco.example": "w" },
      enrichMissing: 5,
      pipelineWarm: 5,
    });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null, null]);
    expect(r.state.steps[0]!.summary).toBe("Imported 2 people.");
    const lists = await q<{ name: string; n: number }>(svc, "select l.name, count(m.*)::integer as n from public.lead_lists l join public.lead_list_members m on m.list_id = l.id where l.workspace_id = $1 and l.name in ('Past customers', 'Warm contacts') group by l.name order by l.name", [ws]);
    expect(lists).toEqual([{ name: "Past customers", n: 1 }, { name: "Warm contacts", n: 1 }]);
    expect(await q(svc, "select d.title from public.deals d where d.workspace_id = $1 and d.title = 'Warm Co'", [ws])).toHaveLength(1);
    // The file is gone once imported; a second run of the same upload fails plainly.
    expect(await q(svc, "select 1 from public.lead_import_batches where id = $1", [batch])).toHaveLength(0);
  });

  it("clear-stalled-deals and check-in-before-renewal: follow-ups and check-ins in approvals, old deals to Lost, undo moves them back", async () => {
    const co = await one<{ id: string; name: string }>(svc, "select c.id, c.name from public.companies c where c.workspace_id = $1 and exists (select 1 from public.contacts p where p.company_id = c.id) order by c.name desc limit 1", [ws]);
    const contact = (await one<{ id: string }>(svc, "select id from public.contacts where company_id = $1 limit 1", [co.id])).id;
    const stalled = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title, company_id, contact_id, stage, updated_at) values ($1, 'Website rebuild', $2, $3, 'qualified', now() - interval '60 days') returning id", [ws, co.id, contact])).id;
    const old = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title, stage, updated_at) values ($1, 'Ancient', 'lead', now() - interval '300 days') returning id", [ws])).id;
    const deals = [
      { id: stalled, title: "Website rebuild", stage: "qualified", companyId: co.id, companyName: co.name, contactId: contact, email: "x@y.example", idleDays: 60 },
      { id: old, title: "Ancient", stage: "lead", idleDays: 300 },
    ];
    const run = await plan("clear-stalled-deals", { idleDays: 30, deals, decisions: { [stalled]: "follow_up", [old]: "lost" } });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null]);
    expect(r.state.steps.map((s) => s.summary)).toEqual(["Drafted 1 follow-up email; they wait in Approvals.", "Moved 1 deal to Lost."]);
    expect((await one<{ s: string }>(svc, "select stage::text as s from public.deals where id = $1", [old])).s).toBe("lost");
    await q({ userId: editor }, "select public.undo_playbook_run($1)", [run]);
    expect((await one<{ s: string }>(svc, "select stage::text as s from public.deals where id = $1", [old])).s).toBe("lead");

    await q(svc, "update public.deals set stage = 'won' where id = $1", [stalled]);
    const renew = await plan("check-in-before-renewal", { clients: [{ ...deals[0], stage: "won" }], dates: { [stalled]: "2027-06-01" }, daysBefore: 30 });
    const c = await start(renew);
    expect(c.status).toBe("done");
    const item = await one<{ send_after: string; message: { subject: string } }>(svc, "select i.send_after, i.message from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id where b.name = 'Renewal check-ins'", []);
    expect(new Date(item.send_after).toISOString()).toBe("2027-05-02T09:00:00.000Z");
  });

  it("a run whose mailbox is gone fails before making anything, and gives its credits back", async () => {
    await q(svc, "update public.connections set status = 'error' where workspace_id = $1 and provider = 'gmail'", [ws]);
    const company = (await one<{ id: string; name: string }>(svc, "select id, name from public.companies where workspace_id = $1 limit 1", [ws]));
    const run = await plan("personal-outreach-to-best-fit", { count: 1, prospects: [{ companyId: company.id, name: company.name, enriched: true, contactsWithEmail: 1 }], include: { [company.id]: "yes" } });
    const r = await start(run);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("Reconnect your Gmail mailbox, then try again.");
    expect(await one(svc, "select reserved_credits, refunded_credits from public.playbook_runs where id = $1", [run])).toEqual({ reserved_credits: 1, refunded_credits: 1 });
    await q(svc, "update public.connections set status = 'connected' where workspace_id = $1 and provider = 'gmail'", [ws]);
  });
});
