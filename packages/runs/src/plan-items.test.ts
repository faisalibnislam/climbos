// Make it happen on growth plan items (plan-items.ts, docs/ux-audit-1.5.md finding 3): the mapping from every plan
// item kind to a recipe that runs, the facts an item gives the planner, the preview a person sees before Start
// (steps, inputs and the cost against today's AI limit and the team budget), and the run itself on the fake world.
import { describe, expect, it } from "vitest";
import { ISSUE_GROUPS, SPEED_CODES } from "../../plan/src/groups";
import { PLAYBOOKS } from "../../plan/src/advisor";
import { costPreview } from "./display";
import { executeRun, stepsOf } from "./engine";
import { describeRun, planRun } from "./plan";
import { BRIEF_PLAYBOOK, PLAN_ITEM_PLAYBOOKS, planItemFacts, planItemPlaybook, planItemPromise } from "./plan-items";
import { hasRecipe, recipeFor } from "./recipes";
import { fakeWorld, planFacts, RUN } from "./testing";
import { sampleAudit, SITE } from "./testing-site";
import type { PlanContext } from "./types";

// Every key the plan builder makes (packages/plan/src/groups.ts and build.ts), plus an unknown problem.
const PLAN_KEYS = [...ISSUE_GROUPS.map((g) => g.key), "cro-page-speed", "cro-layout-shift", "local-google-business-profile", "cro-product-pages", "issue-something-new"];

describe("the plan item mapping", () => {
  it("maps each plan item kind to the playbook that does it", () => {
    const table = Object.fromEntries(PLAN_KEYS.map((k) => [k, planItemPlaybook(k).playbook]));
    expect(table).toEqual({
      "seo-broken-pages": "fix-broken-links-and-contact-details",
      "seo-titles-descriptions": "rewrite-titles-for-searchers",
      "seo-indexing": BRIEF_PLAYBOOK,
      "content-thin-duplicate": BRIEF_PLAYBOOK,
      "seo-internal-links": BRIEF_PLAYBOOK,
      "seo-headings": BRIEF_PLAYBOOK,
      "seo-image-alt": BRIEF_PLAYBOOK,
      "seo-redirects": BRIEF_PLAYBOOK,
      "cro-page-speed": "fix-slowest-mobile-page",
      "cro-layout-shift": "fix-slowest-mobile-page",
      "local-google-business-profile": "local-search-basics",
      "cro-product-pages": BRIEF_PLAYBOOK,
      "issue-something-new": BRIEF_PLAYBOOK,
    });
    expect(planItemPlaybook("seo-headings").kind).toBe("brief");
    expect(planItemPlaybook("cro-page-speed").kind).toBe("recipe");
  });

  it("never leaves a plan item with a dead button: every playbook it maps to is a real playbook with a full recipe", () => {
    const playbooks = new Set([...Object.values(PLAN_ITEM_PLAYBOOKS), BRIEF_PLAYBOOK, ...PLAN_KEYS.map((k) => planItemPlaybook(k).playbook)]);
    for (const p of playbooks) {
      expect(PLAYBOOKS.some((x) => x.key === p), p).toBe(true);
      expect(hasRecipe(p), p).toBe(true);
      expect(recipeFor(p)?.checklist, p).toBeFalsy();
    }
    // Any key at all, even one the plan makes later, gets the fix brief.
    expect(planItemPlaybook("anything-else").playbook).toBe(BRIEF_PLAYBOOK);
  });

  it("covers every problem code the plan groups know", () => {
    const codes = [...ISSUE_GROUPS.flatMap((g) => g.codes), ...SPEED_CODES];
    expect(codes.length).toBeGreaterThan(20);
  });

  it("says in one line what each button does", () => {
    for (const k of PLAN_KEYS) {
      const line = planItemPromise(k);
      expect(line, k).toMatch(/^climbOS [a-z]/);
      expect(line.length, k).toBeLessThanOrEqual(110);
    }
    expect(planItemPromise("seo-headings")).toBe("climbOS writes the exact change for each page, ready for your web person.");
  });
});

describe("planItemFacts", () => {
  const evidence = [
    { kind: "issue", ref: "missing-h1", detail: "x", pages: [`${SITE}/a`, `${SITE}/b`] },
    { kind: "issue", ref: "multiple-h1", detail: "x", pages: [`${SITE}/b`] },
    { kind: "issue", ref: "missing-h1", detail: "x" },
    { kind: "pagespeed", ref: "cls", detail: "x" },
    { kind: "profile", ref: "locations", detail: "x" },
  ];

  it("reads the problem codes once each, in order, and the item's steps", () => {
    const f = planItemFacts({ id: "i1", key: "seo-headings", title: "Fix headings", steps: ["One", 2, "", "Two"], evidence });
    expect(f).toEqual({ id: "i1", key: "seo-headings", title: "Fix headings", codes: ["missing-h1", "multiple-h1"], pages: [], steps: ["One", "Two"] });
  });

  it("keeps the pages only for product pages, where the evidence names just those pages", () => {
    expect(planItemFacts({ id: "i2", key: "cro-product-pages", title: "Improve your product pages", evidence }).pages).toEqual([`${SITE}/a`, `${SITE}/b`]);
  });

  it("copes with missing or broken evidence", () => {
    expect(planItemFacts({ id: "i3", key: "local-google-business-profile", title: "Claim your profile", evidence: null, steps: "nope" })).toEqual({ id: "i3", key: "local-google-business-profile", title: "Claim your profile", codes: [], pages: [], steps: [] });
  });
});

const NOW = new Date("2026-11-30T12:00:00Z");
const noData = {} as PlanContext["data"];

describe("the preview before Start", () => {
  const recipe = recipeFor(BRIEF_PLAYBOOK)!;
  const audit = { url: SITE, finishedAt: "2026-11-28T10:00:00.000Z", pagesCrawled: 6, issues: [{ code: "missing-h1", count: 14, pages: 14 }, { code: "multiple-h1", count: 2, pages: 2 }], mobile: null };
  const facts = planFacts({ audit, planItem: { id: "i1", key: "seo-headings", title: "Fix your page headings", codes: ["missing-h1", "multiple-h1"], pages: [], steps: ["Add one main heading."] } });

  it("plans from the item: its problems, its name, the real numbers and no cost", async () => {
    const planned = await planRun(recipe, { facts, data: noData, now: NOW });
    expect(planned.params).toMatchObject({ title: "Fix your page headings", codes: ["missing-h1", "multiple-h1"], pages: [], tasks: [], maxAgeDays: 7, fresh: "no" });
    expect(planned.estimate.steps.map((s) => s.text)).toEqual([
      "Use your website audit from 28 Nov (6 pages, 0 broken links)",
      "Write a fix brief for your web person: 2 problems on up to 12 pages, each with the exact change",
    ]);
    expect(planned.estimate.credits).toBe(0);
    expect(planned.estimate.approval).toBeFalsy();
  });

  it("lets the person drop problems, and lists the item's problems as the choices", () => {
    const d = describeRun(recipe, { title: "Fix your page headings", codes: ["multiple-h1"] }, [], { facts });
    const codes = d.inputs.find((i) => i.key === "codes")!;
    expect(codes.options).toEqual([
      { value: "multiple-h1", label: "Pages with several main headings" },
      { value: "missing-h1", label: "Pages without a main heading" },
    ]);
    expect(d.inputs.map((i) => i.key)).toEqual(["maxAgeDays", "codes"]);
    expect(stepsOf(recipe, d.params)[1]!.params).toMatchObject({ codes: ["multiple-h1"] });
  });

  it("an item without problem codes briefs its own steps", async () => {
    const own = planFacts({ planItem: { id: "i2", key: "x-new", title: "Do the thing", codes: [], pages: [], steps: ["Add a booking button"] } });
    const planned = await planRun(recipe, { facts: own, data: noData, now: NOW });
    expect(planned.params).toMatchObject({ codes: [], tasks: ["Add a booking button"] });
    expect(planned.inputs.map((i) => i.key)).toEqual(["maxAgeDays"]);
  });

  it("offers a weekly repeat that checks the website again", () => {
    expect(recipe.repeatable).toBe(true);
    expect(recipe.weekly!(recipe.params.parse({}))).toMatchObject({ fresh: "yes" });
  });
});

describe("the cost against the team's limits", () => {
  it("shows AI use against what today's limit has left", () => {
    expect(costPreview({ credits: 10, aiCredits: 10 }, { ownKey: false, usedToday: 30, cap: 100 })).toEqual({
      rows: [
        { label: "AI use", value: "Up to 10 of 70 left today" },
        { label: "Today's AI limit", value: "30 of 100 used" },
      ],
      short: false,
      note: null,
    });
  });

  it("is short when the plan needs more AI than today has left, and says what to do", () => {
    const c = costPreview({ credits: 20, aiCredits: 20 }, { ownKey: false, usedToday: 95, cap: 100 });
    expect(c.short).toBe(true);
    expect(c.note).toBe("This plan needs more AI than today's limit has left. Make it smaller, or an Owner or Admin can raise the limit.");
  });

  it("shows paid lookups against the team budget, and nothing on the workspace's own key", () => {
    const c = costPreview({ credits: 25, aiCredits: 5 }, { ownKey: true, usedToday: 0, cap: 100 });
    expect(c.rows).toEqual([
      { label: "AI use", value: "On your own AI key" },
      { label: "Paid lookups", value: "Up to 20, from the team budget" },
    ]);
    expect(c.short).toBe(false);
    expect(c.note).toMatch(/team budget/);
    expect(costPreview({ credits: 0, aiCredits: 0 }, { ownKey: false, usedToday: 0, cap: 100 }).rows[0]).toEqual({ label: "AI use", value: "None" });
  });
});

describe("the run", () => {
  it("writes the brief from the latest check: exact changes page by page, the run recorded for Undo", async () => {
    const f = fakeWorld();
    const issues = [
      { code: "missing-h1", severity: "warning", title: "No main heading", pages: [`${SITE}/services/teeth-whitening`], count: 1 },
      { code: "noindex", severity: "critical", title: "Hidden", pages: [`${SITE}/about`], count: 1 },
    ];
    f.world.site.audits = [sampleAudit({ issues, finishedAt: NOW.toISOString() })];
    const r = await executeRun(recipeFor(BRIEF_PLAYBOOK)!, { title: "Fix your page headings", codes: ["missing-h1", "noindex", "duplicate-title"] }, RUN, null, { services: f.services, store: f.store, now: () => NOW });
    expect(r.status).toBe("done");
    if (r.status !== "done") return;
    expect(r.state.steps[1]!.summary).toBe("Wrote a fix brief with 2 changes on 2 pages. 1 problem from the plan is no longer found.");
    expect(r.state.briefs[0]!.items.map((i) => [i.where, i.snippet])).toEqual([
      ["/services/teeth-whitening", "<h1>Teeth whitening</h1>"],
      ["/about", '<meta name="robots" content="index, follow">'],
    ]);
    expect(f.store.items).toEqual([expect.objectContaining({ kind: "fix_brief", label: "Fix your page headings" })]);
  });
});
