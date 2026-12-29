// The landing page test of an ad-to-page pair, opened on its own: while it waits, and when it ended without a report.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AD_DELETED, AD_UNFINISHED, NOBODY, NOBODY_CAME, NOBODY_SIGNED, PAGE_LOST } from "@climbos/cloud/journeys";
import { BUSY_PAUSE, LISTEN_PAUSE, type Run } from "@climbos/engine";
import type { Stored } from "./test";

const app = vi.hoisted(() => ({ role: "member" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: app.role, me: { staff: false } }) }));
const { Live, Unfinished } = await import("./test");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** `done` people have finished, the rest haven't begun. */
const page = (done: number, o: Partial<Run> = {}): Run => ({ ...example.run, analysis: undefined, visits: example.run.visits.filter((v) => v.interview).slice(0, 3).map((v, i) => (i < done ? v : { ...v, status: { waiting: {} }, steps: [], interview: undefined })), ...o }) as Run;
const info = (status: string, o: object = {}) => ({ uuid: "page", host: "larkfield.example", status, pause: null, stage: null, place: "cloud", pair: "ad", side: 1, relation: "adToPage", subject: null, date: 0, updatedAt: 0, done: 0, visitors: 3, charged: 0, limit: 5_000_000, cost: null, held: false, mine: true, detail: false, ...o }) as unknown as Stored;
const live = (run: Run, i: Stored) => renderToStaticMarkup(<Live run={run} info={i} again={() => {}} />);
const ended = (run: Run, i: Stored) => renderToStaticMarkup(<Unfinished run={run} info={i} again={() => {}} testAgain={() => {}} />);
const names = page(0).visits.map((v) => v.persona.name);
beforeEach(() => { app.role = "member"; });

describe("while it waits", () => {
  test("in line: says what it waits for, links to the journey, and lists nobody who may never come", () => {
    for (const detail of [false, true]) {
      const html = live(page(0), info("queued", { detail })), said = text(html);
      expect(said).toContain("This test starts when the ad test has finished and a spot is free.");
      expect(html).toContain('href="/app/compare/ad"');
      expect(said).toContain("The people who click the ad appear here.");
      for (const n of names) expect(said).not.toContain(n);
    }
  });
  test("in line again after people finished: no promise that it starts, and they stay listed", () => {
    const html = live(page(1), info("queued", { done: 1 })), said = text(html);
    expect(said).toContain("This test goes on when the ad test has finished and a spot is free.");
    expect(said).not.toContain("This test starts");
    expect(html).toContain('href="/app/compare/ad"');
    expect(said).toContain(names[0]);
  });
  test("handed to a runner but not cut down to the clickers yet, it lists nobody", () => {
    expect(text(live(page(0), info("running", { visitors: 1 })))).not.toContain(names[2]);
    expect(text(live(page(0), info("running")))).toContain(names[2]);
  });
  test("paused before anyone came, nobody waits where they are", () => {
    const said = text(live(page(0), info("paused", { pause: "owner" })));
    expect(said).toContain("Nobody is on the page yet.");
    expect(said).not.toContain("wait where they are");
    expect(text(live(page(1), info("paused", { pause: "owner", done: 1 })))).toContain("Visitors wait where they are.");
  });
  test("paused because Claude is busy, it says so and not that somebody paused it", () => {
    const busy = text(live(page(1), info("paused", { pause: "owner", stage: BUSY_PAUSE, done: 1 })));
    expect(busy).toContain("The AI service is busy");
    expect(busy).toContain("Visitors wait where they are.");
    expect(text(live(page(1), info("paused", { pause: "owner", stage: "Visitors are browsing", done: 1 })))).not.toContain("busy");
  });
  test("waiting until climbOS can listen, it says that it goes on by itself", () => {
    const waits = text(live(page(1), info("paused", { pause: "owner", stage: LISTEN_PAUSE, done: 1 }))); expect(waits).toContain("Waiting to listen"); expect(waits).toContain("It goes on by itself."); expect(waits).not.toContain("busy");
  });
  test("another test in line keeps its words and has no link", () => {
    const html = live(page(0), info("queued", { pair: null, relation: null, side: 0 }));
    expect(text(html)).toContain("Waiting for a free spot.");
    expect(text(html)).toContain(names[0]);
    expect(html).not.toContain("/app/compare/");
  });
});

describe("the parts of a campaign", () => {
  const part = (side: number, status: string, o: object = {}) => info(status, { relation: "campaign", side, ...o });
  test("each says what it waits for, lists nobody who may never come, and links to the whole campaign", () => {
    for (const [side, waits, empty] of [[1, "This test starts when the ad test has finished and a spot is free.", "The people who click the ad appear here."], [2, "This test starts when the page test has finished and a spot is free.", "The people who sign up on the page appear here."]] as const) {
      const html = live(page(0), part(side, "queued")), said = text(html);
      expect(said).toContain(waits);
      expect(said).toContain(empty);
      expect(said).toContain("Whole campaign");
      expect(html).toContain('href="/app/compare/ad"');
      for (const n of names) expect(said).not.toContain(n);
    }
    expect(text(live(page(0), part(2, "paused", { pause: "owner" })))).toContain("Nobody has the emails yet.");
    expect(text(live(page(0), part(0, "queued")))).toContain("Waiting for a free spot.");
  });
  test("emails nobody got because nobody clicked are the finding too", () => {
    const said = text(ended(page(0, { failure: NOBODY_CAME }), part(2, "failed", { headline: NOBODY_CAME })));
    expect(said).toContain("Nobody clicked the ad So nobody got these emails. With so few people, no clicks is normal");
    expect(said).not.toMatch(/didn’t finish|Test again|reached this page/);
  });
  test("emails that nobody got are the finding, not a failure", () => {
    const html = ended(page(0, { failure: NOBODY_SIGNED }), part(2, "failed", { headline: NOBODY_SIGNED })), said = text(html);
    expect(said).toContain("Nobody signed up on the page So nobody got these emails. With so few people on the page, no sign-ups is normal");
    expect(said).not.toMatch(/didn’t finish|Test again/);
    expect(said).toContain("Whole campaign");
  });
});

describe("ended without a report", () => {
  test("nobody clicked: the finding, not a failure", () => {
    const html = ended(page(0, { failure: NOBODY }), info("failed", { headline: NOBODY })), said = text(html);
    expect(said).toContain("Nobody clicked the ad So nobody reached this page. With so few people, no clicks is normal");
    expect(said).not.toMatch(/didn’t finish|Test again/);
    expect(html).toContain('href="/app/compare/ad"');
  });
  test.each([[AD_UNFINISHED, "failed", 0], [PAGE_LOST, "failed", 0], [PAGE_LOST, "interrupted", 1], [AD_DELETED, "interrupted", 1]] as const)("%s (%s)", (why, status, done) => {
    const html = ended(page(done, { failure: why }), info(status, { headline: why, done })), said = text(html);
    expect(said).toContain("This test didn’t finish");
    expect(said).toContain(why);
    expect(said.includes("1 of 3 visitors finished.")).toBe(done === 1);
    expect(said.includes("Write report from 1 finished")).toBe(done === 1);
    expect(said).toContain("Test again");
    expect(html).toContain('href="/app/compare/ad"');
  });
  test("a viewer can start nothing, on this or any other unfinished test", () => {
    app.role = "viewer";
    for (const o of [{}, { pair: null, relation: null, side: 0 }]) for (const failure of [undefined, NOBODY, AD_UNFINISHED, PAGE_LOST, AD_DELETED])
      for (const [status, done] of [["failed", 0], ["interrupted", 1]] as const) expect(text(ended(page(done, { failure }), info(status, { ...o, done })))).not.toMatch(/Test again|Write report/);
  });
});

describe("a website that kept climbOS out", () => {
  const run = (failure: string, setup: object = {}) => ({ failure, setup: { url: "https://shop.example/", ...setup } }) as never;
  test.each(["It showed a check for robots instead of the page. Let climbOS through in your firewall or bot settings, then start again.", "The website didn’t open. The server refused the visit (error 403). It may block automated browsers.", "The website didn’t open. The server refused the visit (error 429). It may block automated browsers."])("may be saved as a copy: %s", async (why) => {
    const { keptOut } = await import("./test");
    expect(keptOut(run(why))).toBe(true);
    // Never one that isn't the team's own, nor what is no website, nor a copy itself.
    for (const setup of [{ polite: true }, { subject: {} }, { battle: {} }, { copy: {} }, { signedIn: true }]) expect(keptOut(run(why, setup))).toBe(false);
  });
  test("not after any other end", async () => { const { keptOut } = await import("./test"); for (const why of ["The server answered with error 500.", "It was stopped."]) expect(keptOut(run(why))).toBe(false); });
});
