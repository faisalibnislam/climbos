// Fix and test again for a search ad: from a finding about its words to a comparison of the original and two options, met by the same searchers.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { preferredSide } from "@climbos/cloud/agreement";
import { scorecard, signals, versionsVerdict, type Finding, type Run, type Visit } from "@climbos/engine";

const app = vi.hoisted(() => ({ role: "member", data: {} as Record<string, unknown> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: app.role }) }));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), useData: (fn: string, args: unknown) => ({ data: args === null ? undefined : app.data[fn] }), call: vi.fn(), refresh: vi.fn() }));

const { FixAgainButton } = await import("./fix-again"), { FixAgainFooter } = await import("./fix-again-sheet");
const { AdOptionsView, startableAd, startAds, writtenAds } = await import("./fix-again-ad");
const { call } = await import("@/lib/call");
const { Pair, pairName, nameTab, sideName, tabTitle } = await import("./pair"), { Follow } = await import("./problems");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");

const done = example.run.visits.filter((v) => "finished" in v.status && v.interview);
const who = Array.from({ length: 10 }, (_, i) => ({ ...done[i % done.length]!, id: `V${String(i + 1).padStart(2, "0")}`, persona: { ...done[i % done.length]!.persona, id: `p${i}`, name: `Person ${i}` } }));
const run = (type: string, people: number, did: number, o: { noticed?: number } = {}): Run => ({
  ...example.run, status: "finished",
  setup: { ...example.run.setup, personas: who.slice(0, people).map((v) => v.persona), ...(type === "website" ? {} : { subject: { type: type as "searchAd", title: "emergency plumber", files: [], fields: { headlines: "Fast repairs\nOpen today\nCall us", descriptions: "We fix pipes.\nSee prices.", seed: "one" } } }) },
  visits: who.slice(0, people).map((v, i): Visit => ({ ...v, interview: { ...v.interview!, noticed: i < (o.noticed ?? people) }, steps: (i < did ? ["/", type === "searchAd" ? "/ad/own" : "/email"] : ["/"]).map((p, n) => ({ ...v.steps[0]!, index: n, url: `https://scene.climbos.invalid${p}`, stoppedAt: undefined })) })),
});
const finding = (part?: Finding["part"]): Finding => ({ ...example.run.analysis!.findings[0]!, ...(part ? { part } : {}) });
const button = (r: Run, f: Finding) => renderToStaticMarkup(<FixAgainButton run={r} uuid="r1" finding={f} />);
beforeEach(() => { app.role = "member"; app.data = {}; vi.mocked(call).mockReset(); });

test("the button is on a headline or description finding of a finished search ad, for members", () => {
  expect(button(run("searchAd", 5, 2), finding("headline"))).toContain("Fix and test again");
  expect(button(run("searchAd", 5, 2), finding("description"))).toContain("Fix and test again");
  expect(button(run("searchAd", 5, 2), finding("address"))).toBe("");
  expect(button(run("searchAd", 5, 2), finding())).toBe("");
  app.role = "viewer";
  expect(button(run("searchAd", 5, 2), finding("headline"))).toBe("");
});

test("a search ad's finding has no Retest, which the server refuses; a website's has", () => {
  const follow = (r: Run) => renderToStaticMarkup(<Follow run={r} id="r1" finding={finding("headline")} />);
  expect(follow(run("website", 5, 2))).toContain("Retest this");
  expect(follow(run("searchAd", 5, 2))).toBe("");
});

const lines = (o: { headlines: string[]; descriptions: string[] }) => ({ headlines: o.headlines.join("\n"), descriptions: o.descriptions.join("\n") });
const original = { headlines: ["Fast repairs", "Open today", "Call us"], descriptions: ["We fix pipes.", "See prices."] };
const got = {
  original, options: [{ headlines: ["Plumber Tonight", "Fixed Prices", "Book Online"], descriptions: ["Book a plumber.", "Fixed prices."], why: "Leads with the search." }, { headlines: ["Emergency Plumber", "Open All Night", "Prices Online"], descriptions: ["We come out at night.", "See our prices."], why: "Says when you come." }],
  set: "s1", kept: false, more: 0.126, people: 5, estimate: 1.2, limit: { each: 1.7, total: 5.1, low: false },
};
const drafts = got.options.map(lines);
type View = Parameters<typeof AdOptionsView>[0];
const view = (over: Partial<View> = {}) => {
  const p: View = { part: "headline", got, drafts, edit: () => {}, busy: false, writeMore: () => {}, ...over };
  return renderToStaticMarkup(<><AdOptionsView {...p} /><FixAgainFooter ready={startableAd(p.got, p.drafts, p.part)} busy={false} failed={false} onCancel={() => {}} onRetry={() => {}} /></>);
};
const start = (html: string) => (/<button[^>]*\sdisabled=""[^>]*>Start<\/button>/.test(html) ? "disabled" : html.includes(">Start</button>") ? "enabled" : "");

describe("the dialog", () => {
  test("a progress bar until the options come", () => {
    const html = view({ got: null, drafts: [] });
    expect(html).toContain('role="status"');
    expect(text(html)).toContain("Writing two sets of headlines");
    expect(text(html)).not.toContain("Option A");
    expect(start(html)).toBe("disabled");
  });
  test("then the original, read-only, and two options to edit, with why, the cost and each side's limit", () => {
    const html = view(), said = text(html);
    expect(said).toMatch(/Original.*Fast repairs.*Option A.*Option B/);
    expect(html.match(/<textarea/g)).toHaveLength(4);
    expect(html).toContain('aria-label="Option A headlines"');
    expect(said).toContain("Leads with the search.");
    expect(said).toContain("Says when you come.");
    expect(said).toContain("The same 5 searchers see all three, among the same other results. About 120 credits.");
    expect(said).toContain("Each can use up to 170 credits, 510 credits in all.");
    expect(said).toContain("Check that every line is true of your business.");
    expect(said).not.toMatch(/predict|more clicks|will click/i);
    expect(start(html)).toBe("enabled");
  });
  test("Start waits for a headline over 30 characters, too few lines or an unchanged option, and says why", () => {
    const with_ = (headlines: string) => view({ drafts: [{ ...drafts[0]!, headlines }, drafts[1]!] });
    for (const [bad, why] of [[`${"x".repeat(31)}\nTwo\nThree`, "Keep each headline to 30 characters."], ["One\nTwo", "Each version needs 3 to 15 headlines."], [original.headlines.join("\n"), "Change the headlines in each option."], ["One\u202e\nTwo\nThree", "Take out the hidden character"]] as const) {
      expect(start(with_(bad))).toBe("disabled");
      expect(text(with_(bad))).toContain(why);
    }
    expect(start(view({ drafts: [drafts[0]!, drafts[0]!] }))).toBe("disabled");
    expect(start(with_(`1. ${"x".repeat(30)}\r\n\r\n- Two\nThree`))).toBe("enabled");
  });
  test("a description finding asks for changed descriptions", () => expect(text(view({ part: "description", drafts: [{ ...drafts[0]!, descriptions: original.descriptions.join("\n") }, drafts[1]!] }))).toContain("Change the descriptions in each option."));
  test("a new results page is said before Start, with the most it can cost", () => {
    const said = text(view({ got: { ...got, page: 0.05, note: "climbOS couldn’t read the earlier test’s results page, so every version shows the same new one." } }));
    expect(said).toContain("every version shows the same new one. Writing it costs up to 5 credits, which is in the amounts above.");
    expect(text(view())).not.toContain("Writing it costs");
  });
  test("a limit too small to split keeps Start off", () => {
    const html = view({ got: { ...got, limit: { each: 0.05, total: 0.15, low: true } } });
    expect(text(html)).toContain("Each version needs at least 10 credits");
    expect(start(html)).toBe("disabled");
  });
  test("two more are offered, with their cost, only once these were written before", () => {
    expect(text(view())).not.toContain("Write two more");
    const said = text(view({ got: { ...got, kept: true } }));
    expect(said).toContain("Write two more");
    expect(said).toContain("Takes up to 13 credits and replaces these two.");
    expect(view({ got: { ...got, kept: true }, busy: true })).toMatch(/<button[^>]*\sdisabled=""[^>]*>(?:(?!<\/button>).)*Write two more/);
  });
  test("starting sends clean lines, forgets the kept options and goes to the comparison; a failed start keeps them", async () => {
    const w = { team: "t", uuid: "r1", finding: "F1", drafts: [{ headlines: "1. One\r\n\r\n2. Two\nThree", descriptions: "- D\nE" }], chat: null }, went: string[] = [];
    writtenAds.set("t", "r1", "F1", { got, drafts });
    vi.mocked(call).mockRejectedValueOnce(new Error("no"));
    await expect(startAds(w, (to) => went.push(to))).rejects.toThrow();
    expect(writtenAds.get("t", "r1", "F1")).toEqual({ got, drafts });
    vi.mocked(call).mockResolvedValueOnce({ uuid: "n1", pair: "p1" } as never);
    await startAds(w, (to) => went.push(to));
    expect(vi.mocked(call)).toHaveBeenLastCalledWith("tests.compareAds", { team: "t", uuid: "r1", finding: "F1", credit: false, options: [{ headlines: ["One", "Two", "Three"], descriptions: ["D", "E"] }] });
    expect(writtenAds.get("t", "r1", "F1")).toBeUndefined();
    expect(went).toEqual(["/app/compare/p1"]);
  });
});

describe("the comparison page", () => {
  const row = (side: number, o: object = {}) => ({ uuid: `u${side}`, side, status: "finished", pause: null, headline: null, done: 5, visitors: 5, pair: "x", relation: "versions", subject: "searchAd", title: "emergency plumber", host: "larkfield.example", date: 1, mine: false, charged: 0, cost: null, counted: true, ...o });
  const stored = (r: object, x: Run) => ({ ...r, body: JSON.stringify(x), visits: x.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
  const show = (runs: Run[], rows = runs.map((_, n) => row(n))) => { app.data = { "runs.list": rows, "runs.pair": runs.map((x, n) => stored(rows[n]!, x)) }; return renderToStaticMarkup(<Pair id="x" />); };
  test("three search ad runs: who clicked which, the verdict by clicks and the caveat", () => {
    const said = text(show([run("searchAd", 10, 2), run("searchAd", 10, 7), run("searchAd", 10, 3)]));
    expect(said).toContain("larkfield.example, headlines");
    expect(said).toContain("The same searchers on all 3");
    expect(said).toContain("Option A got the most clicks in this test");
    expect(said).toContain("What searchers did on the results page");
    expect(said).toContain("Person 1");
    expect(said).toContain("They don’t predict click-through rate, cost per click or conversions.");
  });
  test("a side with no grade is still compared, and nothing is said to be deleted", () => {
    for (const runs of [[run("searchAd", 10, 6), run("searchAd", 10, 1, { noticed: 1 })], [run("searchAd", 10, 6), run("searchAd", 10, 1, { noticed: 1 }), run("searchAd", 10, 2)]]) {
      const said = text(show(runs));
      expect(said).toContain("Option A has no grade: too few searchers noticed the ad.");
      expect(said).toContain("Clicked the ad: Original 6 of 10, Option A 1 of 10");
      expect(said).toContain("Export");
      expect(said).not.toMatch(/deleted|Only one side/);
    }
  });
  test("a report that can't be compared isn't called deleted, and one that was is", () => {
    const { analysis: _, ...bare } = run("searchAd", 5, 2);
    expect(text(show([run("searchAd", 5, 2), bare as Run]))).toContain("These reports can’t be compared");
    expect(text(show([run("searchAd", 5, 2)]))).toContain("The other report was deleted");
  });
  test("with the original deleted the options keep their names", () => {
    const said = text(show([run("searchAd", 10, 9), run("searchAd", 10, 2)], [row(1), row(2)]));
    expect(said).toContain("Option A got more clicks in this test");
    expect(said).not.toMatch(/original/i);
  });
  test("an email from before its counts were kept keeps its verdict by grade", () => {
    const runs = [run("newsletter", 10, 2), run("newsletter", 10, 9)];
    expect(text(show(runs, [0, 1].map((n) => row(n, { subject: "newsletter" }))))).toContain("Option A was opened by more readers in this test");
    expect(text(show(runs, [0, 1].map((n) => row(n, { subject: "newsletter", counted: n === 0 }))))).toContain("Too close to call");
  });
  test("names: headlines for the comparison, searchers while it runs, and the browser tab of a journey", () => {
    const s = { host: "larkfield.example", relation: "versions" as const, subject: "searchAd" };
    expect(pairName(s, s, 3)).toBe("larkfield.example, headlines");
    expect([0, 1, 2].map((n) => sideName(s, n))).toEqual(["Original", "Option A", "Option B"]);
    app.data = { "runs.list": [row(0, { status: "running", done: 2 }), row(1, { status: "queued" })] };
    expect(text(renderToStaticMarkup(<Pair id="x" />))).toContain("2 of 5 searchers done");
    expect(tabTitle({ ...s, relation: "adToPage" })).toBe("larkfield.example, ad to page · climbOS");
    expect(tabTitle(s)).toBeNull();
    expect(tabTitle(undefined)).toBeNull();
  });
  test("the tab gets its earlier title back when the journey closes, unless the next page has named it", () => {
    const tab = { title: "climbOS" };
    vi.stubGlobal("document", tab);
    let back = nameTab("larkfield.example, ad to page · climbOS");
    expect(tab.title).toBe("larkfield.example, ad to page · climbOS");
    back();
    expect(tab.title).toBe("climbOS");
    back = nameTab("larkfield.example, ad to page · climbOS");
    tab.title = "Projects · climbOS";
    back();
    expect(tab.title).toBe("Projects · climbOS");
    vi.unstubAllGlobals();
  });
});

// The page and the score of real results each have the rule, so the same cases go through both.
test("the page names the side that the score of real results compares with", () => {
  const cases: [string, Run[]][] = [
    ["searchAd", [run("searchAd", 10, 2), run("searchAd", 10, 7), run("searchAd", 10, 3)]], ["searchAd", [run("searchAd", 10, 4), run("searchAd", 5, 3)]], ["searchAd", [run("searchAd", 9, 3), run("searchAd", 6, 2)]],
    ["searchAd", [run("searchAd", 10, 5), run("searchAd", 10, 0, { noticed: 0 })]], ["searchAd", [run("searchAd", 10, 0), run("searchAd", 10, 0)]], ["searchAd", [run("searchAd", 5, 2), run("searchAd", 0, 0)]],
    ["newsletter", [run("newsletter", 10, 8), run("newsletter", 10, 3)]], ["coldEmail", [run("coldEmail", 10, 1), run("coldEmail", 10, 2)]], ["website", [run("website", 10, 0), run("website", 3, 0)]],
  ];
  for (const [type, runs] of cases) for (const counted of [true, false]) {
    if (!counted && type === "searchAd") continue; // every search ad test keeps its counts
    const sides = runs.map((r, side) => { const score = scorecard(r)?.overall; return { side, ...(type === "website" ? {} : { subject: type }), ...(score === undefined ? {} : { score }), ...(counted ? { signals: signals(r) } : {}) }; });
    expect(versionsVerdict(runs, counted).side, `${type} ${counted}`).toBe(preferredSide(sides));
  }
});
