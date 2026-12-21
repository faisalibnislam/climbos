// An ad-to-page test on one page: every state says what is happening, and the counts are of the right people.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AD_UNFINISHED, NOBODY, PAGE_LOST } from "@climbos/cloud/journeys";
import type { Run, Visit } from "@climbos/engine";

const app = vi.hoisted(() => ({ role: "member", data: {} as Record<string, unknown> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: app.role }) }));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), useData: (fn: string, args: unknown) => ({ data: args === null ? undefined : app.data[fn] }) }));

const { JourneyCard } = await import("./journey-card");
const { Pair, pairName, sideName } = await import("./pair");
type Part = NonNullable<Parameters<typeof JourneyCard>[0]["ad"]>;
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const FINDING = "That is the finding: the ad didn’t earn a click from these people.", CAVEAT = "They don’t predict click-through rate";

const who = Array.from({ length: 5 }, (_, i) => { const v = example.run.visits[i % example.run.visits.length]!; return { ...v, id: `V0${i + 1}`, persona: { ...v.persona, id: `p${i}`, name: `Person ${i + 1}` }, status: { finished: {} }, interview: { ...example.run.visits[0]!.interview!, noticed: i < 4 } } as Visit; });
const check = { id: "messageMatch", area: "landing", weight: 2, title: "Page repeats the search", result: "fail", detail: "The page doesn’t repeat what the ad promises.", examples: [] };
/** Five searchers; the first `clicks` click the ad. The fifth doesn't notice it. */
const adRun = (clicks: number): Run => ({
  ...example.run, status: "finished", audit: { ...example.run.audit!, checks: [check] } as never,
  setup: { ...example.run.setup, personas: who.map((v) => v.persona), subject: { type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: "A\nB\nC", descriptions: "D\nE", seed: "one" } } },
  visits: who.map((v, i) => ({ ...v, steps: ["/", i < clicks ? "/ad/own" : "/result/1"].map((p) => ({ ...v.steps[0]!, url: `https://scene.climbos.invalid${p}`, stoppedAt: undefined })) })),
});
const step = (v: Visit, comment: string, scrolled: number) => ({ ...v.steps[0]!, url: "https://larkfield.example/", scrolled, stoppedAt: undefined, act: { ...v.steps[0]!.act, comment } });
/** The first clicker stays, understands and would act; the second leaves at once. */
const pageRun = (finished = 2): Run => ({
  ...example.run, analysis: { ...example.run.analysis!, understood: ["V01"] }, setup: { ...example.run.setup, personas: who.slice(0, 2).map((v) => v.persona) },
  visits: who.slice(0, 2).map((v, i) => ({ ...v, leaveReason: i ? "confused" : "satisfied", steps: [step(v, i ? "Where am I?" : "Good, a number", i ? 0 : 500)], ...(i < finished ? { interview: { ...v.interview!, intent: i ? "no" : "act_now" } } : { interview: undefined }) }) as Visit),
});
const info = (side: number, status: string, o: Partial<Part["info"]> = {}): Part["info"] => ({ uuid: side ? "page" : "ad", side, status, pause: null, headline: null, done: 0, visitors: 5, ...o });
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([,.])/g, "$1");
const card = (ad: Part | null, page: Part | null) => { const html = renderToStaticMarkup(<JourneyCard ad={ad} page={page} />); return { html, said: text(html), state: /data-state="(\w+)"/.exec(html)?.[1] }; };
const ended = (clicks: number): Part => ({ info: info(0, "finished", { done: 5 }), run: adRun(clicks) });
const bare = (side: number, status: string, o: Partial<Part["info"]> = {}): Part => ({ info: info(side, status, o), run: null });

describe("before the page is tested", () => {
  test("waits for the ad test, with the ad test's own progress", () => {
    const { said, html, state } = card(bare(0, "running", { done: 2 }), bare(1, "queued"));
    expect(state).toBe("waiting");
    expect(said).toContain("The landing page test starts when the ad test has finished.");
    expect(said).toContain("2 of 5 searchers done");
    expect(html).toContain('aria-label="Progress of The ad test"');
    expect(said).not.toContain("Clicked the ad");
  });
  test.each([["limit", "is paused at its spending limit"], ["owner", "is paused."], ["credit", "is paused because the team is out of credit"], ["month", "climbOS has reached its limit"]])("a paused ad test says why the page waits: %s", (pause, words) => {
    const { said, state } = card(bare(0, "paused", { done: 2, pause }), bare(1, "queued"));
    expect(state).toBe("waiting");
    expect(said).toContain(words);
    expect(said).toContain("The landing page waits until it continues.");
  });
  test.each(["failed", "interrupted"])("an ad test that ended %s leaves the page untested, before and after its side ends", (status) => {
    for (const page of [bare(1, "queued"), bare(1, "failed", { headline: AD_UNFINISHED })]) {
      const { said, html, state } = card(bare(0, status), page);
      expect(state).toBe("unfinished");
      expect(said).toContain(AD_UNFINISHED);
      expect(html).not.toContain('role="meter"');
    }
  });
  test("a paused page won't start by itself, whether the ad test still runs or has finished", () => {
    const early = card(bare(0, "running", { done: 2 }), bare(1, "paused", { pause: "owner" }));
    expect(early.state).toBe("waiting");
    expect(early.said).toContain("The landing page test is paused, so it won’t start until someone resumes it.");
    expect(early.said).not.toContain("starts when");
    expect(card(bare(0, "paused", { pause: "limit" }), bare(1, "paused", { pause: "owner" })).said).toContain("The ad test is paused at its spending limit.");
    const none = { ...pageRun(0), visits: pageRun(0).visits.map((v) => ({ ...v, status: { waiting: {} }, steps: [] }) as unknown as Visit) };
    const late = card(ended(2), { info: info(1, "paused", { pause: "owner" }), run: none });
    expect(late.said).toContain("The landing page test is paused, so it won’t start until someone resumes it.");
    expect(late.said).not.toContain("wait where they are");
    // Someone is on the page, or has been.
    const begun = { ...none, visits: none.visits.map((v, i) => (i ? v : ({ ...v, status: { browsing: {} } } as unknown as Visit))) };
    expect(card(ended(2), { info: info(1, "paused", { pause: "owner" }), run: begun }).said).toContain("wait where they are");
    expect(card(ended(2), bare(1, "paused", { pause: "limit", done: 1 })).said).toContain("wait where they are");
  });
  test("a page in line again after people finished doesn't say it hasn't started", () => {
    const { said } = card(ended(2), bare(1, "queued", { done: 1, visitors: 2 }));
    expect(said).toContain("Waiting for a free spot with 1 of 2 visitors done");
    expect(said).not.toContain("Waiting to start");
  });
  test("a page stopped while the ad test still runs isn't promised any more", () => {
    const { said, state } = card(bare(0, "running", { done: 1 }), bare(1, "failed"));
    expect(state).toBe("stopped");
    expect(said).toContain("nobody goes on to the page");
    expect(said).not.toContain("starts when");
  });
});

describe("nobody clicked", () => {
  test("is the finding, never an error, whether or not the page's side has ended yet", () => {
    for (const page of [{ info: info(1, "failed", { headline: NOBODY }), run: pageRun(0) }, bare(1, "queued")]) {
      const { said, html, state } = card(ended(0), page);
      expect(state).toBe("nobody");
      expect(said).toContain(`${NOBODY} ${FINDING}`);
      expect(said).toMatch(/Searchers 5 Noticed the ad 4 of 5 Clicked the ad 0 of 5/);
      expect(said).toContain("1 of 5 searchers didn’t notice the ad.");
      expect(said).toContain(CAVEAT);
      expect(html).not.toMatch(/role="alert"|bg-red-soft text-red"?>.*didn’t finish|role="meter"/);
      expect(said).not.toMatch(/Would act now|didn’t finish/);
    }
  });
});

describe("on the page", () => {
  test("shows the page's own progress and only the ad's numbers while it plays", () => {
    const { said, html, state } = card(ended(2), { info: info(1, "running", { done: 1, visitors: 2 }), run: pageRun(1) });
    expect(state).toBe("playing");
    expect(said).toContain("1 of 2 visitors done");
    expect(html).toContain('aria-label="Progress of The landing page test"');
    expect(said).toContain("Clicked the ad 2 of 5");
    expect(said).not.toMatch(/Would act now|Didn’t finish/);
  });
  test("waiting for a spot and paused have their own words", () => {
    const queued = card(ended(1), bare(1, "queued")).said;
    expect(queued).toContain("The landing page test is waiting for a free spot. 1 person clicked the ad and goes on to the page.");
    // It was planned for all five until it starts.
    expect(queued).not.toContain("visitors");
    expect(card(ended(2), bare(1, "paused", { pause: "limit", done: 1, visitors: 2 })).said).toContain("The landing page test is paused at its spending limit.");
  });
  test("done: a path of counts, each out of the right people, then who clicked, the promise and both reports", () => {
    const { said, html, state } = card(ended(2), { info: info(1, "finished", { done: 2, visitors: 2 }), run: pageRun() });
    expect(state).toBe("done");
    expect(said).toMatch(/Searchers 5 Noticed the ad 4 of 5 Clicked the ad 2 of 5 Stayed past the first screen 1 of 2 Understood the page 1 of 2 Would act now 1 of 2/);
    expect(said).toContain("Person 1 First words on the page: “Good, a number”");
    expect(said).toContain("Person 2 First words on the page: “Where am I?”");
    expect(said).not.toContain("Person 3");
    expect(said).toContain("Page repeats the search The page doesn’t repeat what the ad promises. Problem");
    expect(html).toContain('href="/app/tests/ad"');
    expect(html).toContain('href="/app/tests/page"');
    expect(said).toContain(CAVEAT);
    expect(said).not.toMatch(/graded|grade|%|undefined/i);
  });
  test("a page that broke off says so, with the stored reason or without one, and counts who did finish", () => {
    const part = (headline: string | null): Part => ({ info: info(1, "interrupted", { headline, done: 1, visitors: 2 }), run: { ...pageRun(1), analysis: undefined } });
    const { said, state } = card(ended(2), part(null));
    expect(state).toBe("stopped");
    expect(said).toContain("The landing page test stopped before it had a report.");
    expect(said).toMatch(/Stayed past the first screen 1 of 1 Understood the page — Would act now 1 of 1/);
    expect(said).toContain("1 of the 2 people who clicked didn’t finish the visit to the page.");
    expect(said).toContain("Didn’t finish a visit to the page");
    expect(card(ended(2), part(PAGE_LOST)).said).toContain(PAGE_LOST);
  });
  test("an ad test finished only after the page had ended explains itself", () =>
    expect(card(ended(2), { info: info(1, "failed", { headline: AD_UNFINISHED }), run: pageRun(0) }).said).toContain("The page wasn’t tested, because the ad test hadn’t finished when its turn came."));
  test("counts nothing until both tests are read", () => {
    const { said } = card(ended(2), bare(1, "finished"));
    expect(said).toContain("Counting who clicked the ad");
    expect(said).not.toMatch(/Didn’t finish|Searchers 5/);
  });
});

test("one side deleted says which, and keeps the other's report", () => {
  const page = card(ended(2), null), ad = card(null, { info: info(1, "finished"), run: pageRun() });
  expect([page.state, ad.state]).toEqual(["alone", "alone"]);
  expect(page.said).toContain("The landing page test was deleted, so only the ad test is left.");
  expect(page.said).toContain("Clicked the ad 2 of 5");
  expect(ad.said).toContain("The ad test was deleted, so only the landing page test is left.");
  expect(ad.html).toContain('href="/app/tests/page"');
  expect(card(null, bare(1, "queued")).said).toContain("nobody can come from the ad");
  expect(card(null, null).html).toBe("");
});

describe("the pair's page", () => {
  const row = (side: number, status: string, o: object = {}) => ({ ...info(side, status), pair: "x", relation: "adToPage", subject: side ? null : "searchAd", host: "larkfield.example", date: 1, mine: false, ...o });
  const stored = (r: object, run: Run) => ({ ...r, body: JSON.stringify(run), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
  const show = () => renderToStaticMarkup(<Pair id="x" />);
  beforeEach(() => { app.role = "member"; app.data = {}; });

  test("names the pair and its sides", () => {
    const ad = { host: "larkfield.example", relation: "adToPage" as const, subject: "searchAd" }, page = { ...ad, subject: null };
    expect(pairName(ad, page)).toBe("larkfield.example, ad to page");
    expect([sideName(ad, 0), sideName(page, 1)]).toEqual(["The ad", "The landing page"]);
    const rival = { host: "a.example", relation: "competitor" as const, subject: null };
    expect(pairName(rival, { host: "b.example" })).toBe("a.example and b.example");
  });
  test("nobody clicked: the finding, with an export, no notice and no comparison", () => {
    const rows = [row(0, "finished"), row(1, "failed", { headline: NOBODY })];
    app.data = { "runs.list": rows, "runs.pair": [stored(rows[0]!, adRun(0)), stored(rows[1]!, pageRun(0))] };
    const html = show(), said = text(html);
    expect(said).toContain("larkfield.example, ad to page");
    expect(said).toContain(FINDING);
    expect(said).toContain("Export");
    expect(html).not.toContain('role="alert"');
    expect(said).not.toMatch(/One side didn’t finish|Only one side|Grades side by side|Too close to call|graded higher/);
  });
  test("a finished journey shows its counts, and a viewer sees the same with nothing to start", () => {
    const rows = [row(0, "finished"), row(1, "finished")];
    app.data = { "runs.list": rows, "runs.pair": [stored(rows[0]!, adRun(2)), stored(rows[1]!, pageRun())] };
    const member = text(show());
    expect(member).toContain("Would act now 1 of 2");
    app.role = "viewer";
    expect(text(show())).toBe(member);
    expect(member).not.toMatch(/Test again|Resume|Continue|Start /);
  });
  test("an old journey, no longer in the list, is read directly, and one whose ad was deleted still opens", () => {
    const rows = [row(0, "finished"), row(1, "finished")];
    app.data = { "runs.list": [], "runs.pair": [stored(rows[0]!, adRun(2)), stored(rows[1]!, pageRun())] };
    expect(text(show())).toContain("Would act now 1 of 2");
    app.data = { "runs.list": [rows[1]], "runs.pair": [stored(rows[1]!, pageRun())] };
    const html = show();
    expect(text(html)).toContain("The ad test was deleted");
    expect(text(html)).not.toContain("Export");
  });
  test("while the ad test runs there is nothing to export", () => {
    app.data = { "runs.list": [row(0, "running", { done: 1 }), row(1, "queued")] };
    expect(text(show())).toContain("The landing page test starts when the ad test has finished.");
    expect(text(show())).not.toContain("Export");
  });
});
