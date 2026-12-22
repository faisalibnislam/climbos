// An ad-to-page test read by a program or exported: ready when the page's test is over, with or without visitors.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AD_UNFINISHED, NOBODY, PAGE_LOST } from "@climbos/cloud/journeys";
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
  test("a page that broke off says so in the export, with the reason and who did finish", async () => {
    const half = { ...page, analysis: undefined, visits: page.visits.map((v, i) => (i ? { ...v, interview: undefined } : v)) } as Run;
    cloud.rows = [row(0, "finished", ad(2)), row(1, "interrupted", half, { headline: PAGE_LOST, done: 1 })];
    const { html } = await exportPair({ token: "t", team: null }, "ad");
    expect(html).toContain(`The landing page test stopped before it had a report. ${PAGE_LOST} 1 of the 2 people who clicked didn’t finish the visit to the page.`);
    cloud.rows = [row(0, "finished", ad(2)), row(1, "finished", page)];
    expect((await exportPair({ token: "t", team: null }, "ad")).html).not.toContain("stopped before");
  });
  test("isn't ready while either test goes on, when the ad test didn't finish, or when a side is gone", async () => {
    for (const [a, b] of [["running", "queued"], ["finished", "queued"], ["finished", "running"]]) {
      cloud.rows = [row(0, a!, ad(2)), row(1, b!, page)];
      await expect(exportPair({ token: "t", team: null }, "ad")).rejects.toThrow("The numbers are ready when");
    }
    for (const status of ["interrupted", "failed"]) {
      cloud.rows = [row(0, status, ad(2)), row(1, "failed", page, { headline: AD_UNFINISHED })];
      await expect(compare(who, "ad")).rejects.toThrow(AD_UNFINISHED);
    }
    cloud.rows = [row(0, "finished", ad(2))];
    await expect(compare(who, "ad")).rejects.toThrow("One of the two tests was deleted");
  });
  test("a list of tests names the sides", async () => {
    cloud.rows = [row(0, "finished", ad(2)), row(1, "finished", page), row(1, "finished", page, { relation: "competitor" })];
    expect((await list(who, {})).map((t) => t.comparison && t.comparison.side)).toEqual(["ad", "landing_page", "other"]);
    cloud.rows = [0, 1, 2].map((n) => row(n, "finished", page, { relation: "campaign" }));
    expect((await list(who, {})).map((t) => t.comparison && t.comparison.side)).toEqual(["ad", "page", "emails"]);
  });
});

describe("two versions of a post", () => {
  test("the API says what differs between them", async () => {
    const post = (text: string) => { const r = ad(1); return { ...r, setup: { ...r.setup, subject: { type: "socialAd" as const, title: "Boots", text, files: [], fields: { headline: "Wool-lined winter boots" } } } }; };
    cloud.rows = ["Dry feet all winter", "Boots that last"].map((words, n) => row(n, "finished", post(words), { relation: "versions", subject: "socialAd", title: "Boots", counted: true }));
    expect(await compare(who, "ad")).toMatchObject({ sides: ["Version A", "Version B"], what_differs: [{ side: "Version A", shows: "Dry feet all winter" }, { side: "Version B", shows: "Boots that last" }] });
  });
});

describe("three versions of a post", () => {
  test("the counts, the grades' gap and the one that stood out all come from the same people and every side", async () => {
    // Four people. The fourth never finished C, so they count on no side. A and B alone would be too close to call.
    const side = (taps: number, finished = 4): Run => { const r = ad(1); return { ...r, setup: { ...r.setup, subject: { type: "socialAd", title: "Boots", text: `Words ${taps}`, files: [], fields: {} } },
      visits: r.visits.slice(0, 4).map((v, i) => ({ ...v, ...(i < finished ? {} : { status: { failed: { _0: "x" } }, interview: undefined }), steps: ["/", ...(i < taps ? ["/ad/own"] : [])].map((p, index) => ({ ...v.steps[0]!, index, url: `https://scene.climbos.invalid${p}` })) })) } as Run; };
    cloud.rows = [side(0), side(0), side(3, 3)].map((r, n) => row(n, "finished", r, { relation: "versions", subject: "socialAd", title: "Boots", counted: true }));
    const r = (await compare(who, "ad")) as unknown as Record<string, unknown> & { counts: object[] };
    expect(r).toMatchObject({ sides: ["Version A", "Version B", "Version C"], stood_out: "Version C", too_close_to_call: false, visitors_who_finished_all: 3 });
    expect(r.counts.at(-1)).toEqual({ what: "Tapped through", first: 0, second: 0, third: 3, of: [3, 3, 3] });
    expect(Object.keys(r.problems as object)).toEqual(["first", "second", "third"]);
  });
});

describe("two sets of headlines", () => {
  const sides = (o: object = {}) => [0, 1].map((n) => row(n, "finished", ad(n ? 4 : 0), { relation: "versions", subject: "searchAd", title: "emergency plumber", counted: true, ...o }));
  test("the API says which got more clicks, and by what they were compared", async () => {
    cloud.rows = sides();
    expect(await compare(who, "ad")).toMatchObject({ sides: ["Original", "Option A"], compared_by: "clicks", stood_out: "Option A", too_close_to_call: false });
  });
  test("a side too few noticed is compared all the same, in the API and the export", async () => {
    const missed = ad(0);
    cloud.rows = [row(0, "finished", { ...missed, visits: missed.visits.map((v) => ({ ...v, interview: { ...v.interview!, noticed: false } })) }, { relation: "versions", subject: "searchAd", title: "emergency plumber" }), sides()[1]!];
    expect(await compare(who, "ad")).toMatchObject({ scores: [], stood_out: "Option A", no_grade: [{ side: "Original", why: "No grade: too few searchers noticed the ad." }] });
    const { html } = await exportPair({ token: "t", team: null }, "ad");
    expect(html).toContain("Option A got more clicks in this test");
    expect(html).toContain("Original has no grade: too few searchers noticed the ad.");
  });
  test("an older pair of newsletters without kept counts is answered as its page shows it: by the grades", async () => {
    const news = (opened: number): Run => ({ ...example.run, setup: { ...example.run.setup, personas: visits.map((v) => v.persona), subject: { type: "newsletter", title: "News", files: [], fields: {} } },
      visits: visits.map((v, i) => ({ ...v, id: `V0${i + 1}`, steps: ["/", ...(i < opened ? ["/email"] : [])].map((p) => ({ ...v.steps[0]!, url: `https://scene.climbos.invalid${p}` })) })) });
    const pairs = (counted: boolean) => [0, 1].map((n) => row(n, "finished", news(n ? 4 : 0), { relation: "versions", subject: "newsletter", title: "News", counted }));
    cloud.rows = pairs(true);
    expect(await compare(who, "ad")).toMatchObject({ compared_by: "opens", too_close_to_call: false });
    cloud.rows = pairs(false);
    const r = await compare(who, "ad");
    // The same people gave the same answers, so by the grades neither side is ahead.
    expect(r).toMatchObject({ too_close_to_call: true });
    expect(r).not.toHaveProperty("compared_by");
  });
  test("each count says out of how many: an ad's own only out of those who noticed it", async () => {
    const missed = ad(1);
    cloud.rows = [row(0, "finished", { ...missed, visits: missed.visits.map((v, i) => (i ? { ...v, interview: { ...v.interview!, noticed: i > 1 } } : v)) }, { relation: "versions", subject: "searchAd", title: "emergency plumber" }), sides()[1]!];
    const r = (await compare(who, "ad")) as unknown as { counts: { what: string; of: number[] | null }[] };
    expect(r.counts.map((c) => c.of)).toEqual([[3, 4], null, [3, 4], null]);
  });
  test("a website comparison has none of these fields", async () => {
    cloud.rows = [row(0, "finished", page, { relation: "competitor", subject: null }), row(1, "finished", page, { relation: "competitor", subject: null })];
    const r = await compare(who, "ad");
    for (const k of ["compared_by", "stood_out", "no_grade"]) expect(r).not.toHaveProperty(k);
  });
});
