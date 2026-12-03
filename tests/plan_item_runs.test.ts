// Make it happen on growth plan items (supabase/migrations/20261224100000_plan_item_runs.sql, docs/ux-audit-1.5.md
// finding 3): the recommendation row a plan item gets, who may make it, planning and starting its run, plan items
// never replacing each other or an Ask climbOS recommendation, and the Growth plan's Ask climbOS list staying clean.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { planItemPlaybook } from "../packages/runs/src/plan-items";

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
let db: PGlite;
let owner: string;
let member: string;
let stranger: string;
let ws: string;
let audit: string;

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;

const EVIDENCE = (code: string, page: string) => JSON.stringify([{ kind: "issue", ref: code, detail: `${code} on 1 page`, pages: [page] }]);

async function item(key: string, opts: { title?: string; steps?: unknown; confidence?: string; effort?: string } = {}) {
  return (
    await one<{ id: string }>(
      svc,
      `insert into public.plan_items (workspace_id, audit_id, key, module, title, why, steps, evidence, effort, impact, confidence, rank)
       values ($1, $2, $3, 'seo', $4, 'Search engines read headings.', $5::jsonb, $6::jsonb, $7, '{"metric":"visits from search","low":1,"high":3,"unit":"%"}', $8,
         (select coalesce(max(rank), 0) + 1 from public.plan_items where audit_id = $2)) returning id`,
      [ws, audit, key, opts.title ?? "Fix your page headings", JSON.stringify(opts.steps ?? ["Add one main heading."]), EVIDENCE("missing-h1", "https://clinic.example/a"), opts.effort ?? "low", opts.confidence ?? "high"],
    )
  ).id;
}

const recFor = (who: string, id: string, key = planItemPlaybook("seo-headings").playbook) =>
  one<{ id: string }>({ userId: who }, "select public.plan_item_recommendation($1, $2) as id", [id, key]).then((r) => r.id);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@clinic.example");
  member = await createUser(db, "member@clinic.example");
  stranger = await createUser(db, "stranger@other.example");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Clinic', 'clinic') as id")).id;
  await joinTeam(db, member, "member");
  audit = (await one<{ id: string }>(svc, "insert into public.site_audits (workspace_id, url, status, finished_at) values ($1, 'https://clinic.example', 'done', now()) returning id", [ws])).id;
});

describe("the recommendation row for a plan item", () => {
  it("is made once by anyone on the team, with the item's title, steps, evidence and the mapped playbook", async () => {
    const id = await item("seo-headings", { steps: ["One", "Two", "Three", "Four", "Five", "Six", "Seven"], confidence: "low", effort: "high" });
    const rec = await recFor(member, id);
    expect(await recFor(owner, id)).toBe(rec);
    const row = await one<Record<string, unknown>>(svc, "select * from public.advisor_recommendations where id = $1", [rec]);
    expect(row).toMatchObject({ question_id: null, plan_item_id: id, module: "plan", playbook_key: "fix-what-the-site-check-found", title: "Fix your page headings", impact: "low", effort: "large", status: "new", position: 1 });
    expect(row.steps).toEqual(["One", "Two", "Three", "Four", "Five", "Six"]);
    expect(row.evidence).toEqual([{ label: "Website check", detail: "missing-h1 on 1 page" }]);
    expect((await one<{ status: string }>(svc, "select status::text from public.plan_items where id = $1", [id])).status).toBe("accepted");
  });

  it("follows the mapping when it changes, and gives an item without steps one", async () => {
    const id = await item("seo-page-speed-ish", { steps: [] });
    const rec = await recFor(member, id, "fix-what-the-site-check-found");
    expect(await recFor(member, id, "fix-slowest-mobile-page")).toBe(rec);
    const row = await one<{ playbook_key: string; steps: string[] }>(svc, "select playbook_key, steps from public.advisor_recommendations where id = $1", [rec]);
    expect(row).toEqual({ playbook_key: "fix-slowest-mobile-page", steps: ["Follow the steps in your growth plan."] });
  });

  it("refuses strangers, other workspaces' items and keys that aren't playbook keys", async () => {
    const id = await item("seo-image-alt");
    await expect(recFor(stranger, id)).rejects.toThrow(/Plan item not found/);
    await expect(recFor(member, id, "Not a key")).rejects.toThrow(/playbook/);
    await expect(recFor(member, "00000000-0000-4000-8000-000000000009")).rejects.toThrow(/Plan item not found/);
    // Nobody writes the row directly; a row needs a question or a plan item.
    await expect(q({ userId: owner }, "insert into public.advisor_recommendations (workspace_id, position, title, why, steps, impact, effort, module) values ($1, 1, 'abc', 'abc', '[\"x\"]', 'high', 'small', 'plan')", [ws])).rejects.toThrow(/permission denied/);
    await expect(q(svc, "insert into public.advisor_recommendations (workspace_id, position, title, why, steps, impact, effort, module) values ($1, 1, 'abc', 'abc', '[\"x\"]', 'high', 'small', 'plan')", [ws])).rejects.toThrow(/advisor_recommendations_source_check/);
  });

  it("goes when its plan item goes (a new check replaces the plan)", async () => {
    const id = await item("seo-redirects");
    const rec = await recFor(member, id);
    await q(svc, "delete from public.plan_items where id = $1", [id]);
    expect(await q(svc, "select id from public.advisor_recommendations where id = $1", [rec])).toHaveLength(0);
  });
});

describe("planning and starting a plan item's run", () => {
  it("a Member plans and starts it; a second item on the same playbook replaces nothing", async () => {
    const a = await recFor(member, await item("seo-headings-2"));
    const b = await recFor(member, await item("seo-image-alt-2"));
    const run = (
      await one<{ id: string }>({ userId: member }, "select public.create_playbook_run($1, $2, 'fix-what-the-site-check-found', 'Fix your page headings', $3::jsonb, '[]', $4::jsonb) as id", [
        ws,
        a,
        JSON.stringify({ codes: ["missing-h1"] }),
        JSON.stringify({ credits: 0, ai_credits: 0, seconds: 2 }),
      ])
    ).id;
    await q({ userId: member }, "select public.set_advisor_status($1, 'planned')", [b]);
    const rows = await q<{ id: string; status: string; replaced_by: string | null }>(svc, "select id, status, replaced_by from public.advisor_recommendations where id = any($1)", [[a, b]]);
    expect(rows.every((r) => r.status === "planned" && r.replaced_by === null)).toBe(true);
    expect((await one<{ recommendation_id: string }>(svc, "select recommendation_id from public.playbook_runs where id = $1", [run])).recommendation_id).toBe(a);

    await q({ userId: member }, "select public.start_playbook_run($1)", [run]);
    const r = await one<{ status: string; job_request_id: string | null }>(svc, "select status, job_request_id from public.playbook_runs where id = $1", [run]);
    expect(r.status).toBe("queued");
    expect(r.job_request_id).toBeTruthy();
    expect((await one<{ kind: string }>(svc, "select kind from public.job_requests where id = $1", [r.job_request_id])).kind).toBe("playbook_run");
  });

  it("doesn't let a plan item take an Ask climbOS recommendation's place", async () => {
    const qid = (await one<{ id: string }>(svc, "insert into public.advisor_questions (workspace_id, question) values ($1, 'Why is my site slow?') returning id", [ws])).id;
    const ask = (
      await one<{ id: string }>(
        svc,
        "insert into public.advisor_recommendations (workspace_id, question_id, position, title, why, steps, impact, effort, module, playbook_key, status) values ($1, $2, 1, 'Fix the slowest page', 'Slow.', '[\"Open Growth plan.\"]', 'high', 'small', 'plan', 'fix-slowest-mobile-page', 'planned') returning id",
        [ws, qid],
      )
    ).id;
    const planned = await recFor(member, await item("cro-page-speed"), "fix-slowest-mobile-page");
    await q({ userId: member }, "select public.set_advisor_status($1, 'planned')", [planned]);
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [ask])).status).toBe("planned");
    // The Growth plan's "From Ask climbOS" list reads only rows with a question.
    const listed = await q<{ id: string }>({ userId: member }, "select id from public.advisor_recommendations where workspace_id = $1 and plan_item_id is null and status = 'planned'", [ws]);
    expect(listed.map((r) => r.id)).toEqual([ask]);
  });
});
