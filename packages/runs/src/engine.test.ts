// The run state machine, the engine's resume/pause/fail behaviour, credits
// and the generic input handling.
import { describe, expect, it } from "vitest";
import { estimateRun, executeRun, refundFor } from "./engine";
import { readInputValues, missingInputs } from "./inputs";
import { RECIPES } from "./recipes";
import { canMove, move, readState, TRANSITIONS } from "./state";
import { creditsText, durationText, runDisplay } from "./display";
import { fakeWorld, planFacts, RUN } from "./testing";
import type { InputSpec, RunStatus } from "./types";

describe("run state machine", () => {
  it("allows only the planned moves", () => {
    expect(canMove("draft", "queued")).toBe(true);
    expect(canMove("running", "needs_input")).toBe(true);
    expect(canMove("needs_input", "queued")).toBe(true);
    expect(canMove("done", "undone")).toBe(true);
    expect(canMove("failed", "queued")).toBe(true);
    expect(canMove("done", "running")).toBe(false);
    expect(canMove("undone", "draft")).toBe(false);
    expect(() => move("cancelled", "running")).toThrow("A run can't go from cancelled to running.");
    for (const [from, tos] of Object.entries(TRANSITIONS)) for (const to of tos) expect(to).not.toBe(from);
  });

  it("reads stored state defensively", () => {
    const s = readState({ cursor: 99, steps: [{ id: "b", status: "done" }], outputs: null }, ["a", "b"]);
    expect(s.cursor).toBe(2);
    expect(s.steps).toEqual([{ id: "a", status: "pending" }, { id: "b", status: "done" }]);
    expect(s.outputs).toEqual({});
  });

  it("shows plan items' states", () => {
    const label = (status: RunStatus, extra = {}) => runDisplay({ status, ...extra }).label;
    expect(label("draft")).toBe("Planning");
    expect(label("draft", { missing: 2 })).toBe("Needs your input");
    expect(label("running", { percent: 42.4 })).toBe("Running 42%");
    expect(label("needs_input")).toBe("Needs your input");
    expect(label("done", { pendingApprovals: 1 })).toBe("Waiting for approval");
    expect(label("done")).toBe("Done");
    expect(durationText(30)).toBe("under a minute");
    expect(durationText(400)).toBe("about 7 minutes");
    expect(creditsText(20, false)).toBe("Up to 20 credits");
    expect(creditsText(20, true)).toBe("No credits (your own AI key)");
  });
});

describe("engine", () => {
  const recipe = RECIPES.get("build-nearby-business-list")!;
  const params = recipe.params.parse({ kinds: ["dentist"], places: ["Austin"], total: 10, keep: 3, enrich: 2, pipeline: 1, listName: "Dentists" });

  it("reserves AI credits, which are free on the workspace's own key", () => {
    const outreach = RECIPES.get("personal-outreach-to-best-fit")!;
    const p = outreach.params.parse({ count: 5, prospects: [1, 2, 3, 4, 5].map((i) => ({ companyId: `00000000-0000-4000-8000-00000000000${i}`, name: `C${i}` })), include: Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`00000000-0000-4000-8000-00000000000${i}`, "yes"])) });
    expect(estimateRun(outreach, p, planFacts())).toMatchObject({ credits: 5, aiCredits: 5, reserve: 5, approval: true });
    expect(estimateRun(outreach, p, planFacts({ ownAiKey: true })).reserve).toBe(0);
    expect(estimateRun(recipe, params, planFacts()).reserve).toBe(0);
  });

  it("refunds what wasn't used", () => {
    expect(refundFor(20, 12)).toBe(8);
    expect(refundFor(20, 25)).toBe(0);
    expect(refundFor(0, 0)).toBe(0);
  });

  it("saves after every step and reports overall progress", async () => {
    const { services, store } = fakeWorld();
    const seen: number[] = [];
    const r = await executeRun(recipe, params, RUN, null, { services, store, progress: (_s, _d, pct) => void (pct !== undefined && seen.push(pct)) });
    expect(r.status).toBe("done");
    expect(store.states.map((s) => s.cursor)).toEqual([1, 2, 3, 4]);
    expect(seen.at(-1)).toBe(100);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });

  it("stops between steps when the worker shuts down, and carries on later", async () => {
    const { world, services, store } = fakeWorld();
    const ctl = new AbortController();
    let calls = 0;
    const orig = services.leads.addCompanies;
    services.leads.addCompanies = async (rows) => {
      calls++;
      ctl.abort();
      return orig(rows);
    };
    const first = await executeRun(recipe, params, RUN, null, { services, store, signal: ctl.signal });
    expect(first).toMatchObject({ status: "stopped" });
    expect(first.state.cursor).toBe(2);
    const second = await executeRun(recipe, params, RUN, first.state, { services, store });
    expect(second.status).toBe("done");
    expect(calls).toBe(1);
    expect(world.log).toHaveLength(1);
  });

  it("fails on the step that broke, keeps what ran, and retries from there", async () => {
    const { services, store } = fakeWorld();
    const enrich = services.leads.enrich;
    services.leads.enrich = async () => {
      throw new Error("The website reader is down.");
    };
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r).toMatchObject({ status: "failed", error: "The website reader is down." });
    expect(r.state.steps.map((s) => s.status)).toEqual(["done", "done", "failed", "pending"]);
    services.leads.enrich = enrich;
    const again = await executeRun(recipe, params, RUN, r.state, { services, store });
    expect(again.status).toBe("done");
    expect(again.state.steps[2]!.error).toBeUndefined();
  });

  it("re-validates stored params, so a tampered run can't exceed the limits", async () => {
    const { world, services, store } = fakeWorld();
    world.search = (c) => Array.from({ length: 300 }, (_, i) => ({ name: `Biz ${i}`, domain: `biz${i}.example`, website: null, phone: null, email: null, address: null, city: "Austin", postcode: null, country: "US", lat: null, lon: null, category: c, source: { kind: "manual" } }));
    const r = await executeRun(recipe, { ...params, total: 100000, keep: 100000, enrich: 0, pipeline: 0 }, RUN, null, { services, store });
    expect(r.status).toBe("done");
    expect(world.companies.size).toBe(60);
  });
});

describe("generic inputs", () => {
  const form = (entries: [string, string][]) => ({
    get: (k: string) => entries.find(([n]) => n === k)?.[1] ?? null,
    getAll: (k: string) => entries.filter(([n]) => n === k).map(([, v]) => v),
  });
  const specs: InputSpec[] = [
    { key: "kinds", kind: "multi", label: "Kinds", allowAdd: true, required: true },
    { key: "total", kind: "number", label: "Total" },
    { key: "budget", kind: "budget", label: "Daily budget", currency: "USD", required: true },
    { key: "name", kind: "text", label: "Name" },
    { key: "deals", kind: "rows", label: "Deals", rows: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
    { key: "mailbox", kind: "connection", label: "Mailbox", providers: ["gmail", "outlook"], required: true },
    { key: "partners", kind: "multi", label: "Partners", phase: "run", required: true },
  ];

  it("reads every kind from the form", () => {
    const patch = readInputValues(specs, form([["in:kinds", "dentist"], ["add:kinds", "law firm, accountant"], ["in:total", "1,200"], ["in:budget", "$25.50"], ["in:name", "List"], ["row:deals:a", "lost"]]));
    expect(patch).toEqual({ kinds: ["dentist", "law firm", "accountant"], total: 1200, budget: 2550, name: "List", deals: { a: "lost" }, partners: [] });
  });

  it("lists what's missing before Start, connections included, run-phase questions excluded", () => {
    expect(missingInputs(specs, { kinds: [], budget: 100 }, { connections: {} }).map((s) => s.key)).toEqual(["kinds", "mailbox"]);
    expect(missingInputs(specs, { kinds: ["x"], budget: 100 }, { connections: { outlook: "connected" } })).toEqual([]);
    expect(missingInputs(specs, { kinds: ["x"] }, { connections: { gmail: "error" } }).map((s) => s.key)).toEqual(["budget", "mailbox"]);
  });
});
