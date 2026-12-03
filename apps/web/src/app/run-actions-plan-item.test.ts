// Make it happen on a growth plan item in the Mac app (run-actions.desktop.ts makeItHappen with `item`, lib/runs
// planItemRecommendation; docs/ux-audit-1.5.md finding 3): the item gets its recommendation row with the mapped
// playbook, the run is planned from the item's own problems under its own name, an open run is reopened instead of
// a second one, and a missing item says so.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { planFacts } from "../../../../packages/runs/src/testing";

const rpc = vi.hoisted(() => vi.fn());
const tables = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const calls = vi.hoisted(() => ({ list: [] as [string, string, unknown[]][] }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT ${path}`);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc,
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit", "is", "not"]) {
        b[m] = (...args: unknown[]) => {
          calls.list.push([table, m, args]);
          return b;
        };
      }
      b.maybeSingle = async () => ({ data: tables.current[table] ?? null, error: null });
      return b;
    },
  }),
}));
vi.mock("@/lib/workspaces", () => ({ workspaceBySlug: async (slug: string) => ({ id: "ws-1", name: "Clinic", slug, role: "editor" }) }));
vi.mock("@/desktop/data/engine", () => ({ engineApi: vi.fn() }));
vi.mock("@/lib/ai.desktop", () => ({ aiStatusFromEngine: vi.fn(async () => ({ available: true, access: { kind: "included" }, usedToday: 0, cap: 100, balance: 0 })) }));
vi.mock("@/lib/runs", async (orig) => {
  const actual = await orig<typeof import("@/lib/runs")>();
  return {
    ...actual,
    loadPlanFacts: async () =>
      planFacts({ planItem: { id: ITEM, key: "seo-headings", title: "Fix your page headings", codes: ["missing-h1"], pages: [], steps: ["Add one main heading."] } }),
  };
});

const ITEM = "11111111-1111-4111-8111-111111111111";
const REC = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";

import { makeItHappen } from "./run-actions.desktop";
import { planItemRecommendation } from "@/lib/runs";

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

const REC_ROW = { id: REC, title: "Fix your page headings", why: "Search engines read headings.", steps: ["Add one main heading."], module: "plan", playbook_key: "fix-what-the-site-check-found", status: "new", question_id: null, plan_item_id: ITEM };

beforeEach(() => {
  rpc.mockReset();
  calls.list = [];
  tables.current = { plan_items: { id: ITEM, key: "seo-headings" }, advisor_recommendations: REC_ROW, playbook_runs: null };
  rpc.mockImplementation(async (name: string) => ({ data: name === "plan_item_recommendation" ? REC : RUN, error: null }));
});

describe("planItemRecommendation", () => {
  it("asks for the item's row with the playbook the mapping picks", async () => {
    tables.current.plan_items = { id: ITEM, key: "cro-layout-shift" };
    const supabase = await (await import("@/lib/supabase/server")).createClient();
    const r = await planItemRecommendation(supabase as never, "ws-1", ITEM);
    expect(r).toEqual({ rec: REC_ROW });
    expect(rpc).toHaveBeenCalledWith("plan_item_recommendation", { item: ITEM, key_in: "fix-slowest-mobile-page" });
  });

  it("says so when the item is gone, and passes on who may do it", async () => {
    tables.current.plan_items = null;
    const supabase = await (await import("@/lib/supabase/server")).createClient();
    expect(await planItemRecommendation(supabase as never, "ws-1", ITEM)).toEqual({ error: "That plan item isn't here any more. Check your website again for a fresh plan." });
    tables.current.plan_items = { id: ITEM, key: "seo-headings" };
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Only people on the team can run playbooks." } });
    expect(await planItemRecommendation(supabase as never, "ws-1", ITEM)).toEqual({ error: "Only people on the team can run playbooks." });
  });
});

describe("makeItHappen on a plan item", () => {
  it("plans the fix-brief run from the item, under the item's name, and opens the run screen", async () => {
    await expect(makeItHappen(undefined, form({ slug: "clinic", item: ITEM }))).rejects.toThrow(`REDIRECT /app/clinic/runs/${RUN}`);
    expect(rpc).toHaveBeenNthCalledWith(1, "plan_item_recommendation", { item: ITEM, key_in: "fix-what-the-site-check-found" });
    const [name, args] = rpc.mock.calls[1]!;
    expect(name).toBe("create_playbook_run");
    expect(args).toMatchObject({ ws: "ws-1", rec: REC, key_in: "fix-what-the-site-check-found", title_in: "Fix your page headings", checklist_in: false, guessed_in: [] });
    expect(args.params_in).toMatchObject({ codes: ["missing-h1"], title: "Fix your page headings", tasks: [] });
    expect(args.estimate_in).toMatchObject({ credits: 0, ai_credits: 0 });
  });

  it("reopens the item's open run instead of planning a second one", async () => {
    tables.current.playbook_runs = { id: RUN };
    await expect(makeItHappen(undefined, form({ slug: "clinic", item: ITEM }))).rejects.toThrow(`REDIRECT /app/clinic/runs/${RUN}`);
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["plan_item_recommendation"]);
  });

  it("says so when the plan item is gone", async () => {
    tables.current.plan_items = null;
    expect(await makeItHappen(undefined, form({ slug: "clinic", item: ITEM }))).toEqual({ error: "That plan item isn't here any more. Check your website again for a fresh plan." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("still plans an Ask climbOS recommendation by its id", async () => {
    tables.current.advisor_recommendations = { ...REC_ROW, plan_item_id: null, question_id: "q-1", playbook_key: "fix-slowest-mobile-page", title: "Fix the slowest page" };
    await expect(makeItHappen(undefined, form({ slug: "clinic", rec: REC }))).rejects.toThrow("REDIRECT");
    expect(rpc.mock.calls[0]![0]).toBe("create_playbook_run");
    expect(rpc.mock.calls[0]![1]).toMatchObject({ key_in: "fix-slowest-mobile-page", title_in: "Fix the slowest page on phones" });
  });
});
