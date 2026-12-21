// An ad-to-page test read by a program or exported: ready when the page's test is over, with or without visitors.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { NOBODY } from "@climbos/cloud/journeys";
import type { Run } from "@climbos/engine";

const cloud = vi.hoisted(() => ({ rows: [] as object[] }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async (fn: string) => (fn === "runs.pair" ? cloud.rows : fn === "runs.list" ? cloud.rows : null) }));
const { compare, list } = await import("./api"), { exportPair } = await import("./report");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const who = { token: "t", source: "api" as const };

const visits = example.run.visits.filter((v) => v.interview && "finished" in v.status).slice(0, 4);
const ad = (clicks: number): Run => ({
  ...example.run, setup: { ...example.run.setup, personas: visits.map((v) => v.persona), subject: { type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: "A\nB\nC", seed: "one" } } },
  visits: visits.map((v, i) => ({ ...v, id: `V0${i + 1}`, steps: ["/", i < clicks ? "/ad/own" : "/result/1"].map((p) => ({ ...v.steps[0]!, url: `https://scene.climbos.invalid${p}` })) })),
});
const page: Run = { ...example.run, setup: { ...example.run.setup, personas: visits.slice(0, 2).map((v) => v.persona) }, visits: visits.slice(0, 2).map((v, i) => ({ ...v, id: `V0${i + 1}` })) };
const row = (side: number, status: string, run: Run, o: object = {}) => ({ uuid: side ? "page" : "ad", pair: "ad", side, relation: "adToPage", status, host: "larkfield.example", headline: null, done: 0, visitors: 4, date: 1, updatedAt: 1, charged: 0, limit: 0, score: null, body: JSON.stringify(run), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })), ...o });
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 }))); });

describe("an ad and its landing page", () => {
  test("the API gives the journey's numbers, not a comparison", async () => {
    cloud.rows = [row(0, "finished", ad(2)), row(1, "finished", page)];
    const r = await compare(who, "ad");
    expect(r).toMatchObject({ what: "adToPage", sides: ["The ad", "The landing page"], state: "done", steps: [{ what: "Searchers", people: 4, of: 4 }, { people: 4, of: 4 }, { what: "Clicked the ad", people: 2, of: 4 }, { of: 2 }, { of: 2 }, { of: 2 }] });
    expect(r).not.toHaveProperty("scores");
    expect((r as { people_who_clicked: object[] }).people_who_clicked).toHaveLength(2);
  });
  test("nobody clicked: both the API and the export give the finding", async () => {
    cloud.rows = [row(0, "finished", ad(0)), row(1, "failed", { ...page, visits: [] }, { headline: NOBODY })];
    expect(await compare(who, "ad")).toMatchObject({ state: "nobody", says: `${NOBODY} That is the finding: the ad didn’t earn a click from these people.`, people_who_clicked: [] });
    const { html, host } = await exportPair({ token: "t", team: null }, "ad");
    expect(host).toBe("larkfield.example");
    expect(html).toContain("<title>climbOS: larkfield.example, ad to page</title>");
    expect(html).toContain("That is the finding");
    expect(html).not.toMatch(/graded higher|Too close to call/);
  });
  test("isn't ready while either test goes on, when the ad test didn't finish, or when a side is gone", async () => {
    for (const [a, b] of [["running", "queued"], ["finished", "queued"], ["finished", "running"], ["interrupted", "failed"]]) {
      cloud.rows = [row(0, a!, ad(2)), row(1, b!, page)];
      await expect(exportPair({ token: "t", team: null }, "ad")).rejects.toThrow("The numbers are ready when");
    }
    cloud.rows = [row(0, "finished", ad(2))];
    await expect(compare(who, "ad")).rejects.toThrow("One of the two tests was deleted");
  });
  test("a list of tests names the sides", async () => {
    cloud.rows = [row(0, "finished", ad(2)), row(1, "finished", page), row(1, "finished", page, { relation: "competitor" })];
    expect((await list(who, {})).map((t) => t.comparison && t.comparison.side)).toEqual(["ad", "landing_page", "other"]);
  });
});
