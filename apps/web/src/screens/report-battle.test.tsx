// @vitest-environment happy-dom
// A battle's report, its live screen and its shared link, as the app shows them: who was chosen first, no grade and no hill, and nobody named on a link that hides names.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pair, six } from "../../../../packages/engine/test/battle-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async () => { const { useSyncExternalStore } = await import("react"); const now = (l: () => void) => { addEventListener("moved", l); return () => removeEventListener("moved", l); }; return { useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams(useSyncExternalStore(now, () => location.search)) }; });
const at = vi.hoisted(() => ({ view: null as unknown, asked: [] as string[] }));
vi.mock("@/server/cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, env: () => "https://runner.test", site: () => "https://climbos.test", cloud: async (name: string, a: { name?: string }) => { if (name === "shares.view") return at.view; if (name === "shares.image") { at.asked.push(a.name!); return null; } throw new Error(name); } }));
const { clear, click, draw, find } = await import("./dom.fixture"), { server, Team } = await import("./audit.fixture");
const { Report } = await import("./report"), { ExportSheet } = await import("./report-sharing"), { LiveDetail, stageOf } = await import("./live"), { liveNews } = await import("./live-hill"), { GET } = await import("@/app/r/[share]/[[...image]]/route"), { summaryOf } = await import("@/server/tests"), { kindOf } = await import("@/lib/test-name"), { picturesShown } = await import("@/server/share-images");
type Run = import("@climbos/engine").Run; type Stored = import("./test").Stored;
for (const how of ["pushState", "replaceState"] as const) { const real = history[how].bind(history); history[how] = (...a) => { real(...a); dispatchEvent(new Event("moved")); }; }

const info = { uuid: "me", host: "larkmoor.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: null, title: null, battle: true, audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e12, updatedAt: Date.now(), done: 10, visitors: 10, charged: 4_800_000, limit: 20_000_000, cost: null } as unknown as Stored;
// The parts of a report that load once they are looked at. They are here already, so a busy computer doesn’t decide whether a test sees them.
await Promise.all([import("./after"), import("./compare-extra"), import("./groups-extra"), import("./report-problems"), import("./report-sharing"), import("./report-technical-extra"), import("./step-page"), import("./visitor-player"), import("./visitors-extra")]);
const report = async (r: Run, search = "") => { history.replaceState(null, "", `/app/tests/me${search}`); await draw(<Team><Report run={r} info={info} testAgain={() => {}} testFully={() => {}} /></Team>); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const shown = () => { const page = document.body.cloneNode(true) as HTMLElement; page.querySelectorAll("style").forEach((s) => s.remove()); return page.textContent.replace(/\s+/g, " "); };
beforeEach(() => { server.asked = []; server.answer = () => null; localStorage.clear(); at.asked.length = 0; });
afterEach(clear);

describe("the report in the app", () => {
  test("opens with the verdict and then who they chose, without a grade, a hill or fixes said twice", async () => {
    await report(six());
    const said = shown();
    expect(said).toContain("Buyers like your tins, and leave because nothing says when they arrive"); expect(said).toContain("Competitor battle"); expect(said).toContain("No grade: buyers chose between websites.");
    expect(document.querySelector("#who-they-chose")).not.toBeNull(); expect(document.querySelector("#where-people-stopped")).toBeNull();
    for (const no of ["Fix these first", "visitors", "In short", "What this test costs", "undefined"]) expect([no, said.includes(no)]).toEqual([no, false]);
    expect([...document.querySelectorAll("nav button")].map((t) => t.textContent).slice(0, 4)).toEqual(["Summary", "Problems 3", "People 10"]);
    expect(document.querySelector("#why-not-you")).not.toBeNull();
  });
  test("a stop on a buyer's way opens what they saw there, with the website's name and the choice", async () => {
    await report(six());
    await act(async () => { (document.querySelector('a[href="#V01-5"]') as HTMLElement).click(); });
    expect(location.search).toBe("?tab=visitors&visitor=V01&step=4");
    const said = shown();
    for (const s of ["On Larkmoor Tea", "Chose", "Quillbeck", "Came close", "Larkmoor Tea"]) expect([s, said.includes(s)]).toEqual([s, true]);
    expect(said).not.toMatch(/Clarity \d|scene\.climbos/);
  });
  test("Findings says that nobody opened it, and doesn't praise a website nobody saw", async () => {
    const none = pair(); for (const v of none.visits) { v.steps = v.steps.slice(0, 1); v.chose = { site: null, why: "No." }; } delete none.analysis!.battle; none.analysis!.findings = [];
    await report(none, "?tab=findings"); expect(shown()).toContain("Nobody opened your website"); expect(shown()).not.toContain("without trouble");
    const fine = pair(); fine.analysis!.findings = []; await report(fine, "?tab=findings"); expect(shown()).toContain("Buyers got around without trouble.");
  });
  test("a problem opens under Findings", async () => {
    await report(six()); await act(async () => { (document.querySelector('a[href="#F1"]') as HTMLElement).click(); });
    expect(location.search).toBe("?tab=findings"); expect(shown()).toContain("Nothing says when it arrives or what delivery costs");
  });
});

describe("the share dialog", () => {
  test("its real results start with what real people chose, never with a conversion rate or an ad account", async () => {
    server.answer = (fn) => (fn === "outcomes.forRun" ? { subject: "website", side: 0, sides: 0, signals: { people: 6, acted: 4 }, grade: null, outcomes: [], canRemoveAny: false } : null);
    // A team of its own, since the app shows at once what it knew of a test before.
    history.replaceState(null, "", "/app/tests/me"); await draw(<Team team="t9"><Report run={six()} info={info} testAgain={() => {}} testFully={() => {}} /></Team>); await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    expect(shown()).toContain("such as how many real people chose it"); expect(find("combobox", "What happened")!.textContent).toContain("Chosen by real people"); expect(shown()).not.toMatch(/Conversion rate|Google Ads/);
  });
  test("offers only the parts a battle has, on the link and in an export, and all of them are every part", async () => {
    server.answer = (fn: string) => (fn === "shares.of" ? { share: "s".repeat(24), host: null, parts: null, hidesNames: false } : null);
    const four = "Overview and charts and 3 more", offered = async (label: string) => { await click("combobox", label); return [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent); }, PARTS = ["Overview and charts", "Findings and what works", "Buyers and their steps", "Questions and unsure findings"];
    await report(six()); await click("button", "Share");
    expect(find("combobox", "What the link shows")!.textContent).toContain(four);
    expect(await offered("What the link shows")).toEqual(PARTS);
    await click("option", "Questions and unsure findings");
    expect(server.asked).toContainEqual(expect.objectContaining({ fn: "shares.setParts", args: expect.objectContaining({ parts: ["overview", "findings", "visitors"] }) }));
    await click("option", "Questions and unsure findings");
    expect(server.asked).toContainEqual(expect.objectContaining({ fn: "shares.setParts", args: expect.objectContaining({ parts: [] }) }));
    await clear(); await draw(<Team><ExportSheet uuid="me" file="Larkmoor" battle onClose={() => {}} /></Team>);
    expect(find("combobox", "Parts")!.textContent).toContain(four); expect(shown()).toContain("Every part");
  });
  test("offers to hide the competitors' names, and saves it at once", async () => {
    server.answer = (fn: string) => (fn === "shares.of" ? { share: "s".repeat(24), host: null, parts: null, hidesNames: false } : null);
    await report(six()); await click("button", "Share");
    expect(shown()).toContain("Hide competitors’ names"); expect(find("switch", "Hide competitors’ names")!.getAttribute("aria-checked")).toBe("false");
    await click("switch", "Hide competitors’ names");
    expect(server.asked).toContainEqual(expect.objectContaining({ fn: "shares.setNames", args: expect.objectContaining({ uuid: "me", hide: true }) }));
  });
});

describe("a shared link", () => {
  const share = "x".repeat(24), get = async (image?: string) => await GET(new Request(`https://climbos.test/r/${share}`), { params: Promise.resolve({ share, ...(image ? { image: [image] } : {}) }) });
  const view = (hidesNames: boolean, r = six()) => { const { visits, ...body } = r; at.view = { body: JSON.stringify(body), visits: visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })), study: null, words: null, brand: null, parts: null, fromAd: false, hidesNames }; };
  test("keeps the names, which are public, until the team hides them", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    view(false); expect(await (await get()).text()).toContain("Quillbeck");
    view(true); const html = await (await get()).text();
    expect(html).not.toMatch(/quillbeck|umberfield|coppervane|tin ?kettle|oldacre/i); expect(html).toContain("Competitor A"); expect(html).toContain("Larkmoor Tea");
    vi.unstubAllGlobals();
  });
  test("then serves no picture of a competitor or of the list to anyone who guesses its name", async () => {
    view(true);
    // V01's second step is on Quillbeck, the first on the list and the fifth on the team's own.
    for (const name of ["V01-1.jpg", "V01-2.jpg", "V01-5.jpg"]) expect((await get(name)).status).toBe(404);
    expect(at.asked).toEqual(["V01-5.jpg"]);
    expect(picturesShown(six(), null)).toBeNull(); expect(picturesShown(six(), null, true)!.has("V01-2.jpg")).toBe(false);
  });
});

describe("the live screen", () => {
  const going = (): Run => { const r = six(), v = r.visits[0]!; return { ...r, status: "running", analysis: undefined, visits: r.visits.map((x, n) => (n === 0 ? { ...v, status: { browsing: {} }, interview: undefined, steps: v.steps.slice(0, 5) } : n === 1 ? { ...r.visits[2]!, id: "V02", status: { browsing: {} }, interview: undefined, steps: r.visits[2]!.steps.slice(0, 3).concat({ ...r.visits[2]!.steps[2]!, index: 3, site: undefined, url: "https://scene.climbos.invalid/" }) } : { ...x, status: { waiting: {} }, steps: [], interview: undefined })) }; };
  const live = async (r: Run) => { await draw(<Team><LiveDetail run={r} info={{ ...info, status: "running" }} /></Team>); return shown(); };
  test("says whose site each buyer is on, and when they went back to the list", async () => {
    const said = await live(going());
    expect(said).toContain("On Larkmoor Tea"); expect(said).toContain("On the list"); expect(said).toContain("Went back to the list");
    for (const s of ["Opening the websites", "Choosing", "Websites opened", "Buyers"]) expect([s, said.includes(s)]).toEqual([s, true]);
    expect(said).not.toMatch(/undefined|visitors|Reasons to visit|Your list$/);
  });
  test("speaks of buyers and never of reasons to visit", () => {
    const r = going(), all = { ...r, visits: r.visits.map((v) => ({ ...v, status: { waiting: {} }, steps: [] })) } as Run, halt = { ending: false, held: false, paused: null, away: null };
    expect(liveNews(all, { status: "running" }, halt)).toEqual({ title: "Getting everyone ready", text: "Each buyer gets the list in an order of their own." });
    expect(liveNews(r, { status: "running" }, halt).title).toBe("Two are still comparing");
    expect(stageOf(r.setup, "Visitors are browsing")).toBe("Buyers are comparing");
  });
});

test("a list calls it by its name, and a program gets the counts", () => {
  expect(kindOf({ battle: true, kind: "full" } as never)).toBe("Competitor battle");
  const said = summaryOf(pair());
  expect(said).toMatchObject({ wanted: "A present for a colleague who retires on Friday. Budget: under $40. Needed by: Friday.", no_grade: "No grade: buyers chose between websites.", buyers_chose: [{ business: "Quillbeck", yours: false, chosen_by: 2, opened_by: 3 }, { business: "Larkmoor Tea", yours: true, chosen_by: 1 }, { business: "Nothing", opened_by: null, chosen_by: 1 }], not_visited: [] });
  // One that closed halfway keeps its choices, and isn't among those nobody could visit.
  const shut = pair();
  shut.audit!.notVisited = [{ site: "a", why: "It refuses automated visits.", after: 3 }];
  expect(summaryOf(shut)).toMatchObject({ buyers_chose: [{ business: "Quillbeck", chosen_by: 2, closed: "It closed after the first 3 buyers. It refuses automated visits." }, {}, {}], not_visited: [] });
});
