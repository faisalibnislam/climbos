// Starting a search ad test on the server: what is cleaned and refused, the landing page read once, the results page written once,
// and what a refused or doubled start costs: nothing. Nothing here reaches the cloud, Claude, DNS or the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stoodInNote, type Brain, type Run } from "@climbos/engine";
import { fitResults } from "@climbos/scenes";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test",
}));
const paid = vi.hoisted(() => ({ calls: 0, models: [] as string[], answer: null as unknown }));
vi.mock("./people", async (original) => ({
  ...(await original<typeof import("./people")>()),
  gateway: (): Brain => ({
    send: async (r, signal) => {
      paid.calls++; paid.models.push(r.model);
      if (paid.answer instanceof Error) throw paid.answer;
      if (paid.answer === "never") return await new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
      return { content: [{ type: "text", text: JSON.stringify(paid.answer) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
    },
  }),
}));
const { DOLLAR } = await import("@climbos/cloud/money");
const { audiencesOf, prepare, prepareAudiences, retest, startAudiences, startTest, subjectOf } = await import("./tests");
const { WAIT_SECONDS } = await import("./ad-start"), { textCost } = await import("@/lib/costs");
const { cloud, CloudError } = await import("./cloud");

type Input = Parameters<typeof prepare>[1];
const NO_ADS = "This Mac can’t play search ad tests yet. Update climbOS, or run the test on climbOS servers.";
const ONE_GROUP = "An ad-to-page test uses one group of people.";
const MODEL = "claude-haiku-5-5";
const who = { token: "t", team: null };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const good = () => ({
  ads: [1, 2, 3].map((n) => ({ business: `Pipewell ${n}`, host: `pipewell${n}.example`, headline: `Local Plumbers | Call Now ${n}`, description: "Leaks and blocked drains, seven days a week." })),
  organic: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ site: `Tapnotes ${n}`, host: `tapnotes${n}.example`, title: `What a call-out costs ${n}`, snippet: "Most call-outs are charged by the hour." })),
  related: ["plumber near me", "burst pipe", "plumber cost", "boiler repair", "blocked drain", "leaking tap"],
});
const lines = (n: number, name = "Plumber") => Array.from({ length: n }, (_, i) => `${name} ${i + 1}`).join("\n");
const FIELDS = { headlines: "Plumber Within the Hour\nFixed Prices\nOpen All Night", descriptions: "We come out day and night.\nNo call-out fee.", finalUrl: "larkfield.example/emergency", business: "Larkfield Plumbing" };
const ad = (fields: Record<string, string | undefined> = {}, more: Record<string, unknown> = {}): Input => ({
  url: "larkfield.example", subject: { type: "searchAd", title: "emergency plumber", fields: Object.fromEntries(Object.entries({ ...FIELDS, ...fields }).filter(([, v]) => v !== undefined)) as Record<string, string> }, ...more,
});
/** What the internet answers. */
const web = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const html = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });
const calls: { name: string; args: Record<string, unknown> }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
/** The team's stored tests, and what the backend says before a start. */
let stored: Record<string, { type: string; title: string; fields: Record<string, string> }> = {};
let ready: () => boolean = () => true;
/** The backend's locks and kept pages, by team and start, and what its next creates do before they answer. */
const locks = new Set<string>(), pages = new Map<string, string>(), creates: (() => void)[] = [];
const STARTING = "This test is already starting. Look for it in your tests, or try again in two minutes.";
const lost = (code = "offline") => () => { throw new CloudError(code, "climbOS couldn’t be reached. Try again in a minute."); };
const refused = () => { throw new CloudError("credit", "This team has no credit left. Ask climbOS for more."); };
const untouched = () => { expect(web).not.toHaveBeenCalled(); expect(paid.calls).toBe(0); };

beforeEach(() => {
  calls.length = 0; stored = {}; locks.clear(); pages.clear(); creates.length = 0; ready = () => true; Object.assign(paid, { calls: 0, models: [], answer: good() });
  lookup.mockReset(); lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  web.mockReset(); web.mockImplementation(async () => html("<html><head><title>Emergency  plumber &amp; heating</title></head><body><h1>Day or night</h1><script>no()</script></body></html>"));
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => await web(String(url), init));
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1" };
    const at = `${args.team}:${args.once}`;
    if (name === "runs.ready") {
      if (!ready()) return { go: false, page: null };
      if (locks.has(at)) throw new CloudError("slow_down", STARTING);
      locks.add(at);
      return { go: true, page: pages.get(at) ?? null };
    }
    if (name === "runs.keepPage") { pages.set(at, String(args.page)); return null; }
    if (name === "runs.release") { locks.delete(at); return null; }
    if (name === "runs.create") { creates.shift()?.(); return { uuid: args.uuid, status: "queued", date: 0, updatedAt: 0, limit: args.limit, charged: 0, score: null }; }
    if (name === "studies.create") { creates.shift()?.(); return { study: args.uuid, runs: (args.tests as { uuid: string }[]).map((t) => t.uuid) }; }
    if (name === "runs.get") {
      const subject = stored[String(args.uuid)];
      if (!subject) throw new CloudError("not_found", "That test doesn’t exist.");
      return { body: JSON.stringify({ setup: { subject } }), visits: [] };
    }
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a search ad test", () => {
  test("prepares with a seed, the brand, the landing page's words and a written results page", async () => {
    const { setup, host } = await prepare(who, ad(), start), f = setup.subject!.fields;
    expect(host).toBe("larkfield.example");
    expect(setup.subject).toMatchObject({ type: "searchAd", title: "emergency plumber", files: [], fields: { brand: "larkfield.example", business: "Larkfield Plumbing", finalUrl: "https://larkfield.example/emergency", landing: "ok", landingTitle: "Emergency plumber & heating", landingText: "Day or night" } });
    expect(f.seed).toMatch(/^[0-9a-f]{8}$/);
    expect(fitResults(JSON.parse(f.results!), { host: "larkfield.example", business: "Larkfield Plumbing" }, "emergency plumber")).not.toBeNull();
    expect(paid).toMatchObject({ calls: 1, models: [MODEL] });
    expect(setup.mode).toBe("motivation");
  });

  test("cleans pasted lists, and names the business after the website when there is none", async () => {
    const { setup } = await prepare(who, ad({ headlines: "1. Plumber Within the Hour\r\n\r\n2. Fixed  Prices\r\n  3) Open All Night \r\n", descriptions: "- One.\r\n- Two.", sitelinks: "\n Prices \n", business: " ", path1: " repairs " }), start);
    expect(setup.subject!.fields).toMatchObject({ headlines: "Plumber Within the Hour\nFixed Prices\nOpen All Night", descriptions: "One.\nTwo.", sitelinks: "Prices", business: "larkfield.example", path1: "repairs" });
    expect(setup.subject!.fields).not.toHaveProperty("path2");
  });

  test("Google's codes are filled in before anything counts or shows them, and the report can say so", async () => {
    const f = (await prepare(who, ad({ headlines: `{KeyWord:Emergency Plumber}\nFixed Prices\n{=IF(device=mobile,${"Call now ".repeat(12)}):Open All Night}`, sitelinks: "From {CUSTOMIZER.price}" }, { fills: { all: { "{CUSTOMIZER.price}": "£49" } } }), start)).setup;
    expect(f.subject!.fields).toMatchObject({ headlines: "Emergency Plumber\nFixed Prices\nOpen All Night", sitelinks: "From £49" });
    expect(stoodInNote({ setup: f })).toContain("“Emergency Plumber” for {KeyWord:Emergency Plumber}");
    expect(f).not.toHaveProperty("fills");
    expect((await prepare(who, ad(), start)).setup.subject!.fields).not.toHaveProperty("stoodIn");
  });

  test.each<[string, Input, string]>([
    ["a code only Google fills in", ad({ headlines: "From {CUSTOMIZER.price}\nTwo\nThree" }), "Only Google knows what stands for {CUSTOMIZER.price}. Say what people see there, or take it out of the ad."],
    ["no search term", { ...ad(), subject: { ...ad().subject!, title: " " } }, "Type the search term."],
    ["no title at all", { ...ad(), subject: { ...ad().subject!, title: undefined } }, "Type the search term."],
    ["1 headline", ad({ headlines: "One" }), "Add at least 3 headlines, one per line."],
    ["16 headlines", ad({ headlines: lines(16) }), "An ad can have at most 15 headlines."],
    ["1 description", ad({ descriptions: "One." }), "Add at least 2 descriptions, one per line."],
    ["5 descriptions", ad({ descriptions: lines(5) }), "An ad can have at most 4 descriptions."],
    ["9 sitelinks", ad({ sitelinks: lines(9) }), "An ad can have at most 8 sitelinks."],
    ["a 95-character headline", ad({ headlines: `One\nTwo\n${"x".repeat(95)}` }), "Headline 3 is over 90 characters. Google allows 30."],
    ["a 181-character description", ad({ descriptions: `${"x".repeat(181)}\nTwo` }), "Description 1 is over 180 characters. Google allows 90."],
    ["no address", ad({ finalUrl: undefined }), "Type the address the ad opens."],
    ["not an address", ad({ finalUrl: "not an address" }), "Type the address the ad opens."],
    ["another host", ad({ finalUrl: "https://other.example/" }), "The ad’s address must be on larkfield.example or one of its subdomains."],
    ["a host that only ends the same", ad({ finalUrl: "https://notlarkfield.example/" }), "The ad’s address must be on larkfield.example or one of its subdomains."],
    ["results sent by hand", ad({ results: "{}" }), "A search ad test can’t use results. Use headlines, descriptions, sitelinks, finalUrl, path1, path2, business, seed or resultsOf."],
    ["a seed that isn't one", ad({ seed: "red" }), "seed: use 8 hex digits, such as 0a1b2c3d."],
    ["a link", { ...ad(), subject: { ...ad().subject!, link: "https://larkfield.example/x.pdf" } }, "A search ad is its headlines and descriptions. Leave out text, files and links."],
    ["a private address from the cloud", { ...ad({ finalUrl: "http://10.0.0.5/" }), url: "http://10.0.0.5/" }, "That address is only reachable from your own computer or network. climbOS can only test websites that are open to the internet."],
    ["a second group that can't be made", ad({}, { confirm: true, count: 50 }), "Confirming findings needs 3 more people from this group who aren’t in the test already. Choose fewer visitors or a bigger group."],
    ["a group that doesn't exist", ad({}, { set: "nobody" }), "That group of visitors doesn’t exist."],
    ["a comparison", ad({}, { other: { url: "other.example", relation: "versions" } }), "Only a website can be compared with another."],
  ])("refuses %s before anything is fetched or paid for", async (_, input, said) => {
    expect(await failure(startTest({ ...who, source: "web" }, input, start))).toBe(said);
    untouched();
    expect(called("runs.ready")).toEqual([]);
  });

  test("takes a subdomain and www", async () => {
    expect((await prepare(who, ad({ finalUrl: "https://book.larkfield.example/now" }), start)).setup.subject!.fields.finalUrl).toBe("https://book.larkfield.example/now");
    expect((await prepare(who, { ...ad({ finalUrl: "https://larkfield.example" }), url: "www.larkfield.example" }, start)).setup.subject!.fields.brand).toBe("larkfield.example");
  });
});

describe("a landing page that doesn't cooperate", () => {
  test.each<[string, () => Response]>([
    ["a redirect inside", () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })],
    ["a server error", () => html("Oops", { status: 500 })],
    ["5 MB", () => html("x".repeat(5 * 1024 * 1024))],
    ["a PDF", () => new Response("%PDF", { headers: { "content-type": "application/pdf" } })],
    ["a 404", () => html("Gone", { status: 404 })],
  ])("%s is noted and the test still prepares", async (_, answer) => {
    web.mockImplementation(async () => answer());
    const f = (await prepare(who, ad(), start)).setup.subject!.fields;
    expect(f.landing).toBe("failed");
    expect(f).not.toHaveProperty("landingText");
    expect(f.results).toBeTruthy();
    expect(web).toHaveBeenCalledTimes(1);
  });

  test.each([401, 403, 429])("a %i answer may only be for unknown readers, so the page counts as not opened", async (status) => {
    web.mockImplementation(async () => html("No", { status }));
    const f = (await prepare(who, ad(), start)).setup.subject!.fields;
    expect(Object.keys(f).filter((k) => k.startsWith("landing"))).toEqual([]);
    const { adChecks } = await import("@climbos/engine");
    expect(adChecks({ type: "searchAd", title: "emergency plumber", files: [], fields: f }).find((c) => c.id === "landingOpens")).toMatchObject({ result: "notChecked" });
  });

  test("a host whose name leads inside is never connected to", async () => {
    lookup.mockResolvedValue([{ address: "10.0.0.8", family: 4 }]);
    expect((await prepare(who, ad(), start)).setup.subject!.fields.landing).toBe("failed");
    expect(web).not.toHaveBeenCalled();
  });

  test("a page and a writer that never answer end together, within 30 seconds", async () => {
    vi.useFakeTimers();
    web.mockImplementation((_, init) => new Promise((_yes, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason))));
    paid.answer = "never";
    expect(WAIT_SECONDS).toBeLessThanOrEqual(30);
    let done = false;
    const work = subjectOf({ ...who, team: "team1" as never }, ad(), { model: MODEL }).then((s) => { done = true; return s; });
    await vi.advanceTimersByTimeAsync(WAIT_SECONDS * 1000);
    expect(done).toBe(true);
    const f = (await work)!.fields;
    expect(f.landing).toBe("failed");
    expect(f).not.toHaveProperty("results");
  });

  test("a Mac test of localhost has no landing fields", async () => {
    const f = (await prepare({ ...who, place: "mac", macAds: true }, { ...ad({ finalUrl: "http://localhost:3000/" }), url: "http://localhost:3000/" }, start)).setup.subject!.fields;
    expect(Object.keys(f).filter((k) => k.startsWith("landing"))).toEqual([]);
    expect(web).not.toHaveBeenCalled();
  });
});

describe("the results page", () => {
  test("a writer that fails leaves it out, and the test still prepares", async () => {
    paid.answer = new Error("no credit");
    const f = (await prepare(who, ad(), start)).setup.subject!.fields;
    expect(f).not.toHaveProperty("results");
    expect(f.landing).toBe("ok");
  });

  test("resultsOf copies an earlier test's page and seed for the same search, without a call", async () => {
    stored.before = { type: "searchAd", title: "Emergency Plumber", fields: { results: JSON.stringify(good()), seed: "0a1b2c3d" } };
    const f = (await prepare(who, ad({ resultsOf: "before" }), start)).setup.subject!.fields;
    expect(f).toMatchObject({ results: JSON.stringify(good()), seed: "0a1b2c3d" });
    expect(f).not.toHaveProperty("resultsOf");
    expect(paid.calls).toBe(0);
    expect((await prepare(who, ad({ resultsOf: "before", seed: "11111111" }), start)).setup.subject!.fields.seed).toBe("11111111");
  });

  test("an earlier test on the built-in page keeps the new one on it too", async () => {
    stored.before = { type: "searchAd", title: "emergency plumber", fields: { seed: "0a1b2c3d" } };
    const f = (await prepare(who, ad({ resultsOf: "before" }), start)).setup.subject!.fields;
    expect(f).not.toHaveProperty("results");
    expect(f.seed).toBe("0a1b2c3d");
    expect(paid.calls).toBe(0);
  });

  test("another term, another kind or another team's test copies nothing", async () => {
    const other = { ...good(), related: ["from the earlier test"] };
    stored.term = { type: "searchAd", title: "boiler repair", fields: { results: JSON.stringify(other) } };
    stored.kind = { type: "newsletter", title: "emergency plumber", fields: { results: JSON.stringify(other) } };
    for (const resultsOf of ["term", "kind", "elsewhere"]) expect((await prepare(who, ad({ resultsOf }), start)).setup.subject!.fields.results).not.toContain("earlier test");
    expect(paid.calls).toBe(3);
  });

  test("its cost comes off the spending limit, and a limit too small for it uses the built-in page", async () => {
    const { limit, setup } = await prepare(who, ad({}, { spendLimit: 5 }), start);
    expect(limit + textCost(MODEL, 6000, 4000) * DOLLAR).toBeLessThanOrEqual(5 * DOLLAR);
    expect(limit).toBeGreaterThan(4.9 * DOLLAR);
    expect(Math.round(setup.spendLimit * DOLLAR)).toBe(limit);
    paid.calls = 0;
    const small = await prepare(who, ad({}, { spendLimit: 0.1 }), start);
    expect(small.limit).toBe(0.1 * DOLLAR);
    expect(small.setup.subject!.fields).not.toHaveProperty("results");
    expect(paid.calls).toBe(0);
  });
});

describe("a page that is reused", () => {
  test("costs nothing, so the whole limit is the test's", async () => {
    stored.before = { type: "searchAd", title: "emergency plumber", fields: { results: JSON.stringify(good()), seed: "0a1b2c3d" } };
    const one = await prepare(who, ad({ resultsOf: "before" }, { spendLimit: 5 }), start);
    expect(one).toMatchObject({ limit: 5 * DOLLAR, setup: { spendLimit: 5 } });
    const parts = await prepareAudiences(who, ad({ resultsOf: "before" }, { spendLimit: 5 }), start, ["built-in", "us-professionals"]);
    expect(parts.map((p) => [p.limit, p.setup.spendLimit])).toEqual([[2.5 * DOLLAR, 2.5], [2.5 * DOLLAR, 2.5]]);
    expect(paid.calls).toBe(0);
  });

  test("an earlier test that can't be read is said in the answer, when a new page is paid for", async () => {
    const said = "climbOS couldn’t reuse the earlier test’s results page, so this test shows a different one.", web1 = { ...who, source: "web" as const };
    expect(await startTest(web1, ad({ resultsOf: "gone" }), start)).toMatchObject({ status: "queued", note: said });
    expect(await startAudiences(web1, ad({ resultsOf: "gone", business: "Both" }), start, ["built-in", "us-professionals"])).toMatchObject({ note: said });
    stored.before = { type: "searchAd", title: "emergency plumber", fields: { results: JSON.stringify(good()) } };
    expect(await startTest(web1, ad({ resultsOf: "before" }), start)).not.toHaveProperty("note");
    expect(await startTest(web1, ad(), start)).not.toHaveProperty("note");
    const api = await import("./api");
    vi.mocked(cloud).mockImplementationOnce((async () => start) as never);
    expect(await api.start({ token: "t", source: "api" }, ad({ resultsOf: "gone", business: "New" }) as never)).toMatchObject({ note: said });
  });
});

describe("a start that fails late", () => {
  const web1 = { ...who, source: "web" as const }, SETS = ["built-in", "us-professionals"];
  const both: [string, string, () => Promise<unknown>][] = [["one test", "runs.create", () => startTest(web1, ad(), start)], ["audiences", "studies.create", () => startAudiences(web1, ad(), start, SETS)]];
  const pageIn = (name: string) => called(name).map((c) => (JSON.parse(name === "runs.create" ? String(c.args.body) : (c.args.tests as { body: string }[])[0]!.body) as Run).setup.subject!.fields.results);

  test.each(both)("%s: a refusal frees the start and keeps the page, so an identical try starts at once with one call in all", async (_, name, go) => {
    creates.push(refused);
    expect(await failure(go())).toBe("This team has no credit left. Ask climbOS for more.");
    expect(called(name)).toHaveLength(1);
    await go();
    expect(paid.calls).toBe(1);
    const [first, again] = pageIn(name);
    expect(first).toBeTruthy(); expect(again).toBe(first);
    // Saved before the create that failed.
    const order = calls.map((c) => c.name);
    expect(order.indexOf("runs.keepPage")).toBeLessThan(order.indexOf(name));
  });

  test.each(both)("%s: a lost answer is asked for once more, with the same ids", async (_, name, go) => {
    for (const code of ["offline", "server"]) {
      calls.length = 0; locks.clear(); creates.push(lost(code));
      await go();
      const [a, b] = called(name);
      expect(b!.args).toEqual(a!.args);
      expect(called(name)).toHaveLength(2);
      expect(called("runs.release")).toEqual([]);
    }
  });

  test.each(both)("%s: two lost answers keep the lock and the page", async (_, name, go) => {
    creates.push(lost(), lost("server"));
    expect(await failure(go())).toMatch(/couldn’t be reached/);
    expect(called(name)).toHaveLength(2);
    expect(called("runs.release")).toEqual([]);
    expect(await failure(go())).toBe(STARTING);
    expect(pages.size).toBe(1);
  });

  test("audiences that were made by the lost try answer with their ids", async () => {
    creates.push(lost(), () => { throw new CloudError("taken", "Use a new id."); });
    const r = await startAudiences(web1, ad(), start, SETS), sent = called("studies.create")[0]!.args;
    expect(r).toEqual({ study: sent.uuid, runs: (sent.tests as { uuid: string }[]).map((t) => t.uuid) });
    // The first try has no earlier one to have made them.
    locks.clear(); creates.push(() => { throw new CloudError("taken", "Use a new id."); });
    expect(await failure(startAudiences(web1, ad(), start, SETS))).toBe("Use a new id.");
  });

  test("a failure before create was sent frees the start, whatever it is", async () => {
    const usual = vi.mocked(cloud).getMockImplementation()!;
    vi.mocked(cloud).mockImplementation((async (name: string, args: never) => { if (name === "models.ofTeam") lost()(); return await usual(name as never, args); }) as never);
    expect(await failure(startTest(web1, ad(), start))).toMatch(/couldn’t be reached/);
    expect(called("runs.release")).toHaveLength(1);
    expect(locks.size).toBe(0);
  });

  test("a start names its try, so giving its place back can't free a later one", async () => {
    creates.push(refused);
    await failure(startTest(web1, ad(), start));
    await startTest(web1, ad(), start);
    const [a, b] = called("runs.ready").map((c) => c.args), freed = called("runs.release")[0]!.args;
    expect(a!.mark).toMatch(/^[0-9a-f-]{36}$/);
    expect(b!.once).toBe(a!.once);
    expect(b!.mark).not.toBe(a!.mark);
    expect(freed).toMatchObject({ once: a!.once, mark: a!.mark });
  });

  test("a refused second start never frees the first one's lock", async () => {
    await startTest(web1, ad(), start);
    expect(await failure(startTest(web1, ad(), start))).toBe(STARTING);
    expect(called("runs.release")).toEqual([]);
  });

  test("a kept page for another search, under the same key, isn't used", async () => {
    const keyed = { ...web1, key: "k" };
    creates.push(refused);
    await failure(startTest(keyed, ad(), start));
    const other = ad();
    await startTest(keyed, { ...other, subject: { ...other.subject!, title: "boiler repair" } }, start);
    expect(paid.calls).toBe(2);
  });

  test("a page that can't be kept doesn't stop the start", async () => {
    const usual = vi.mocked(cloud).getMockImplementation()!;
    vi.mocked(cloud).mockImplementation((async (name: string, args: never) => { if (name === "runs.keepPage") lost()(); return await usual(name as never, args); }) as never);
    await startTest(web1, ad(), start);
    expect(pageIn("runs.create")[0]).toBeTruthy();
  });

  test("and one that takes too long to keep doesn't hold it up", async () => {
    vi.useFakeTimers();
    const usual = vi.mocked(cloud).getMockImplementation()!;
    vi.mocked(cloud).mockImplementation((async (name: string, args: never) => (name === "runs.keepPage" ? await new Promise(() => {}) : await usual(name as never, args))) as never);
    const made = startTest(web1, ad(), start);
    await vi.advanceTimersByTimeAsync(3000);
    await made;
    expect(pageIn("runs.create")[0]).toBeTruthy();
  });

  test("a refused start waits for a slow save before it gives its place back, so trying again doesn't pay twice", async () => {
    vi.useFakeTimers();
    const usual = vi.mocked(cloud).getMockImplementation()!;
    vi.mocked(cloud).mockImplementation((async (name: string, args: never) => { if (name === "runs.keepPage") await new Promise((done) => setTimeout(done, 5000)); return await usual(name as never, args); }) as never);
    creates.push(refused);
    let over = false;
    const first = failure(startTest(web1, ad(), start)).finally(() => { over = true; });
    await vi.advanceTimersByTimeAsync(3500);
    expect(called("runs.create")).toHaveLength(1);
    expect([over, called("runs.release")]).toEqual([false, []]);
    // Tried again while the page is still being saved: told to wait, and nothing is written.
    expect(await failure(startTest(web1, ad(), start))).toBe(STARTING);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toMatch(/no credit left/);
    await startTest(web1, ad(), start);
    expect(paid.calls).toBe(1);
  });

  test("a website start still sends create once and frees nothing", async () => {
    creates.push(lost());
    expect(await failure(startTest(web1, { url: "larkfield.example" }, start))).toMatch(/couldn’t be reached/);
    expect(called("runs.create")).toHaveLength(1);
    expect(called("runs.release")).toEqual([]);
  });
});

describe("who pays, and how often", () => {
  const web1 = { ...who, source: "web" as const };
  test("the backend is asked before the page is fetched or written", async () => {
    ready = () => { untouched(); return true; };
    await startTest(web1, ad(), start);
    expect(called("runs.ready")[0]!.args).toMatchObject({ host: "larkfield.example", tests: 1, place: "cloud" });
    expect(paid.calls).toBe(1);
  });

  test("a viewer, a team without credit or a second identical start is refused for free", async () => {
    ready = () => { throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it."); };
    expect(await failure(startTest(web1, ad(), start))).toBe("Viewers can’t start tests. Ask a member to do it.");
    expect(await failure(startAudiences(web1, ad(), start, ["built-in", "us-professionals"]))).toBe("Viewers can’t start tests. Ask a member to do it.");
    untouched();
    expect(called("runs.create")).toEqual([]);
    expect(called("studies.create")).toEqual([]);
  });

  test("the same start has the same mark, and another ad or key another", async () => {
    await startTest(web1, ad(), start); locks.clear(); await startTest(web1, ad(), start); await startTest(web1, ad({ business: "Other" }), start);
    await startTest({ ...web1, key: "k" }, ad(), start); locks.clear(); await startTest({ ...web1, key: "k" }, ad({ business: "Other" }), start);
    const [a, b, c, d, e] = called("runs.ready").map((x) => x.args.once);
    expect(b).toBe(a); expect(c).not.toBe(a); expect(d).not.toBe(a); expect(e).toBe(d);
  });

  test("a key whose test exists pays nothing and is answered by create", async () => {
    ready = () => false;
    await startTest({ ...web1, key: "k" }, ad(), start);
    untouched();
    expect(called("runs.create")[0]!.args).toMatchObject({ key: "k" });
  });

  test("audiences share one results page and one limit", async () => {
    const sets = ["built-in", "us-professionals"], parts = await prepareAudiences(who, ad({}, { spendLimit: 5 }), start, sets);
    expect(paid.calls).toBe(1);
    expect(parts[0]!.setup.subject).toEqual(parts[1]!.setup.subject);
    expect(parts.reduce((n, p) => n + p.limit, 0) + textCost(MODEL, 6000, 4000) * DOLLAR).toBeLessThanOrEqual(5 * DOLLAR);
    paid.calls = 0; web.mockClear();
    expect(await failure(prepareAudiences(who, ad({ headlines: "One" }), start, sets))).toBe("Add at least 3 headlines, one per line.");
    expect(await failure(prepareAudiences(who, ad(), start, ["built-in", "nobody"]))).toBe("That group of visitors doesn’t exist.");
    untouched();
  });
});

describe("on a Mac or with a chat app", () => {
  test("plays only where the Mac app said it plays ads", async () => {
    for (const w of [{ place: "mac" as const }, { place: "mac" as const, macPages: true, macEmails: true }, { place: "mac" as const, chat: "Claude Desktop", macEmails: true }]) expect(await failure(prepare({ ...who, ...w }, ad(), start))).toBe(NO_ADS);
    untouched();
    expect((await prepare({ ...who, place: "mac", macAds: true }, ad(), start)).setup.subject!.type).toBe("searchAd");
  });

  test("a chat app's test pays for nothing and uses the built-in page", async () => {
    const { setup, limit } = await prepare({ ...who, place: "mac", chat: "Claude Desktop", macAds: true }, ad({}, { spendLimit: 5 }), start);
    expect(setup.subject!.fields).not.toHaveProperty("results");
    expect(limit).toBe(5 * DOLLAR);
    expect(paid.calls).toBe(0);
  });

  test("a finding isn't tested by itself again, on a Mac or on climbOS servers: it points to Fix and test again", async () => {
    const raw = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: { setup: Record<string, unknown>; analysis: { findings: { id: string }[] }; visits: { id: string }[] } };
    const made = { ...raw.run, setup: { ...raw.run.setup, signedIn: false, subject: { type: "searchAd", title: "plumber", files: [], fields: FIELDS } } }, created: Record<string, unknown>[] = [];
    vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "runs.get") return { status: "finished", host: "larkfield.example", place: "mac", limit: 5 * DOLLAR, folder: null, body: JSON.stringify({ ...made, visits: [] }), visits: made.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      if (name === "runs.create") { created.push(args); return {}; }
      throw new Error(`Not reached in tests: ${name}`);
    }) as never);
    const w = { token: "t", team: "team1" as never, source: "web" as const }, finding = made.analysis.findings[0]!.id;
    for (const by of [{}, { macAds: true }, { credit: true }, { chat: "Claude Desktop", macAds: true }]) expect(await failure(retest(w, "r1", finding, by))).toBe("A search ad’s findings are checked with Fix and test again, or a new test.");
    expect(created).toEqual([]);
  });
});

describe("an ad-to-page test", () => {
  const web1 = { ...who, source: "web" as const };
  test("starts a pair: the ad, and a website test of the page it opens", async () => {
    await startTest(web1, ad({ finalUrl: "https://book.larkfield.example/now" }, { landing: true, spendLimit: 5 }), start);
    const made = called("runs.create")[0]!.args as { uuid: string; host: string; body: string; limit: number; other: { uuid: string; host: string; body: string; relation: string }; more?: unknown; place: string };
    const one = JSON.parse(made.body) as Run, two = JSON.parse(made.other.body) as Run;
    expect(made).toMatchObject({ host: "larkfield.example", place: "cloud", other: { relation: "adToPage", host: "book.larkfield.example" } });
    expect(made.more).toBeUndefined();
    expect(one.setup.subject!.type).toBe("searchAd");
    expect(two.setup).not.toHaveProperty("subject");
    expect(two.setup).toMatchObject({ url: "https://book.larkfield.example/now", mode: "motivation", task: "", spendLimit: one.setup.spendLimit });
    expect(two.setup.personas).toEqual(one.setup.personas);
    expect(made.other.uuid).not.toBe(made.uuid);
    // Both sides and the results page fit in the limit asked for.
    expect(made.limit * 2 + textCost(MODEL, 6000, 4000) * DOLLAR).toBeLessThanOrEqual(5 * DOLLAR);
    expect(Math.round(two.setup.spendLimit * DOLLAR)).toBe(made.limit);
    expect(called("runs.ready")[0]!.args.tests).toBe(2);
  });

  test.each<[string, Record<string, unknown>, Input, string]>([
    ["a Mac", { place: "mac", macAds: true }, ad({}, { landing: true }), "An ad-to-page test runs on climbOS servers. Test the ad here, then the page."],
    ["a chat app", { place: "mac", chat: "Claude Desktop", macAds: true }, ad({}, { landing: true }), "An ad-to-page test runs on climbOS servers. Test the ad here, then the page."],
    ["a second group", {}, ad({}, { landing: true, confirm: true }), ONE_GROUP],
    ["several audiences", {}, ad({}, { landing: true, sets: ["built-in", "us-professionals"] }), ONE_GROUP],
    ["a sign-in", { signedIn: true }, ad({}, { landing: true }), "An ad-to-page test can’t sign in to the website."],
    ["a website", {}, { url: "larkfield.example", landing: true }, "Only an ad test can go on to its landing page."],
    ["a page", {}, { url: "larkfield.example", landing: true, subject: { type: "page", title: "Menu", text: "Soup" } }, "Only an ad test can go on to its landing page."],
    ["a limit too low for two", {}, ad({}, { landing: true, spendLimit: 0.19 }), "A limit of 19 credits is too low for an ad and its landing page. Each needs at least 10 credits."],
  ])("refuses %s for free", async (_, w, input, said) => {
    expect(await failure(startTest({ ...web1, ...w }, input, start))).toBe(said);
    untouched();
    expect(called("runs.create")).toEqual([]);
  });

  test("the audience start refuses it too", () => {
    expect(() => audiencesOf(ad({}, { landing: true, sets: ["built-in", "us-professionals"] }))).toThrow(ONE_GROUP);
  });
});

describe("everything else starts as before", () => {
  test("a website, a page and an email never ask first, never pay and keep their whole limit", async () => {
    const all = [{ url: "larkfield.example" }, { url: "larkfield.example", subject: { type: "page", title: "Menu", text: "Soup" } }, { url: "larkfield.example", subject: { type: "newsletter", title: "Picks", text: "Hello", fields: { fromAddress: "a@larkfield.example" } } }] as Input[];
    for (const input of all) await startTest({ ...who, source: "web" }, { ...input, spendLimit: 5 }, start);
    expect(called("runs.ready")).toEqual([]);
    expect(called("runs.create").map((c) => c.args.limit)).toEqual([5 * DOLLAR, 5 * DOLLAR, 5 * DOLLAR]);
    untouched();
  });
});

describe("an ad-to-page test without a limit of its own", () => {
  test.each([[4, 8], [400, 500]])("gets twice the usual $%d, shared by the ad and its page: $%d", async (usual, most) => {
    await startTest({ ...who, source: "web" }, ad({}, { landing: true, spendLimit: undefined }), { ...start, defaults: { ...start.defaults, spendLimit: usual * DOLLAR } });
    const { limit } = called("runs.create")[0]!.args as { limit: number };
    expect(limit * 2).toBeLessThanOrEqual(most * DOLLAR);
    expect(limit * 2).toBeGreaterThan((most - 2) * DOLLAR);
  });
});

describe("the assistant speaks of search ads", () => {
  test("with the landing page too, the card says so and names the limit both share", async () => {
    const { startInputOf, summary } = await import("./assistant"), asked = { website: "larkfield.example", mode: "motivation", visitors: 4, landing_page: true, subject: { type: "searchAd", title: "emergency plumber" } };
    expect(startInputOf(asked).landing).toBe(true);
    expect(startInputOf({ ...asked, landing_page: false }).landing).toBeUndefined();
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { defaults: { visitorCount: 5, spendLimit: 20 * DOLLAR }, use: start.use } : name === "runs.sets" ? [] : null)) as never);
    const say = (more: object) => summary({ token: "t", team: "team1" } as never, "start_test", { ...asked, ...more }), about = (s: string) => Number(/About ([\d,]+) credit/.exec(s)![1]!.replace(",", ""));
    const card = await say({});
    expect(card).toContain("Those who click go on to the landing page");
    expect(card).toContain("it stops at 4,000 credits for both tests together.");
    expect(about(card)).toBeGreaterThan(about(await say({ landing_page: false })));
    expect(await say({ credits_limit: 1260 })).toContain("it stops at 1,260 credits for both tests together.");
  });
  test("start_test passes an ad's fields on and counts its searchers", async () => {
    const { startInputOf, startWho, summary } = await import("./assistant");
    const input = startInputOf({ website: "larkfield.example", mode: "motivation", subject: { type: "searchAd", title: "emergency plumber", headlines: FIELDS.headlines, descriptions: FIELDS.descriptions, final_url: FIELDS.finalUrl, business: FIELDS.business } });
    expect((await prepare(who, input, start)).setup.subject).toMatchObject({ type: "searchAd", title: "emergency plumber", fields: { headlines: FIELDS.headlines } });
    expect(startWho({ token: "t", team: "team1", chat: "Claude Desktop", macAds: true } as never)).toMatchObject({ macAds: true });
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { defaults: { visitorCount: 5, spendLimit: 20 * DOLLAR }, use: start.use } : name === "runs.sets" ? [] : null)) as never);
    expect(await summary({ token: "t", team: "team1" } as never, "start_test", { website: "larkfield.example", mode: "motivation", visitors: 4, subject: { type: "searchAd", title: "emergency plumber" } })).toMatch(/^Test the search ad “emergency plumber” for larkfield\.example: 4 searchers/);
  });
});
