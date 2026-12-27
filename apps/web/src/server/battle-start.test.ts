// Starting a Competitor battle: the server checks the websites, the people and the texts again, whoever sends them. Nothing here reaches the internet, the cloud or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { likelyVisit, NAME_IT, type Setup } from "@climbos/engine";
import { NO_CHAT } from "@/lib/battle-form";
import { costsOf } from "@/lib/costs";
import { roomFor, siteCost } from "@/lib/more-cost";

vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ lookup: async (host: string) => [{ address: host === "inside.example" ? "10.0.0.1" : "93.184.216.34", family: 4 }] }));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
const { DOLLAR } = await import("@climbos/cloud/money"), { prepare, startTest, startAudiences, audiencesOf } = await import("./tests"), { cloud } = await import("./cloud"), { siteNamed } = await import("./battle-start"), { custom } = await import("./actions");

type Input = Parameters<typeof prepare>[1];
const MODEL = "claude-opus-5-6", use = { people: MODEL, visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL, questions: MODEL, translate: MODEL } as never, who = { token: "t", team: "team1" as never }, mac = { ...who, place: "mac" as const, macScreenReader: true, macBattles: true };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use, models: false, pays: "credit", role: "member" } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const BATTLE = { name: "Larkmoor", others: [{ url: "quillbeck.example", name: "Quillbeck" }, { url: "umberfield.example/shop" }], goal: "A present for a colleague", budget: "under $40" };
const asked = (battle: object = {}, more: object = {}): Input => ({ url: "larkmoor.example", battle: { ...BATTLE, ...battle }, ...more }) as Input;
const setup = async (input: Input, by = who) => (await prepare(by, input, start)).setup as Setup;
let pages: Record<string, () => Response>, opened: string[], made: Record<string, unknown>[];
const html = (head: string) => () => new Response(`<!doctype html><html><head>${head}</head><body>Hello</body></html>`, { headers: { "content-type": "text/html" } });
beforeEach(() => {
  pages = {}; opened = []; made = [];
  vi.stubGlobal("fetch", async (url: string | URL) => { const at = String(url); opened.push(at); return pages[at]?.() ?? (at.endsWith("/robots.txt") ? new Response("", { status: 404 }) : html("<title>x</title>")()); });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "runs.sets") return [{ id: "two", name: "Two people", people: JSON.stringify((await import("@climbos/engine")).personas.slice(0, 2)), hidden: false }];
    if (name === "teams.get") return start;
    if (name === "runs.create") { made.push(args); return { uuid: args.uuid, status: "queued" }; }
    throw new Error(`${name} isn't asked`);
  }) as never);
});

describe("a battle", () => {
  test("is one website test with the websites, the wish and ten buyers, whatever the team's usual number is", async () => {
    await startTest({ ...who, source: "web" }, asked(), start);
    const { body, ...sent } = made[0]!, s = (JSON.parse(body as string) as { setup: Setup }).setup;
    expect(sent).toMatchObject({ host: "larkmoor.example", visitors: 10, kind: "full", place: "cloud" }); expect(sent.other).toBeUndefined();
    expect(s.battle).toEqual({ sites: [{ id: "own", name: "Larkmoor", url: "https://larkmoor.example", own: true }, { id: "c1", name: "Quillbeck", url: "https://quillbeck.example", own: false }, { id: "c2", name: "", url: "https://umberfield.example/shop", own: false }], goal: "A present for a colleague", budget: "under $40" });
    expect([s.url, s.mode, s.task, s.signedIn, s.subject, s.confirm, s.personas.length]).toEqual(["https://larkmoor.example", "blind", "", false, undefined, undefined, 10]);
  });
  test("raises the usual limit where a battle is likely to take more, and keeps one somebody typed", async () => {
    const likely = siteCost(costsOf(use), 10, likelyVisit({ battle: { sites: [1, 2, 3] } }));
    expect((await setup(asked())).spendLimit).toBe(Math.max(20, roomFor(likely)));
    expect((await setup(asked({}, { count: 25 }))).spendLimit).toBeGreaterThan(20);
    expect((await setup(asked({}, { spendLimit: 7 }))).spendLimit).toBe(7);
  });
  test("has 3 to 25 buyers from one group", async () => {
    for (const n of [2, 26]) expect(await failure(prepare(who, asked({}, { count: n }), start))).toBe("A battle has 3 to 25 buyers.");
    for (const n of [3, 25]) expect((await setup(asked({}, { count: n }))).personas).toHaveLength(n);
    expect(await failure(prepare(who, asked({}, { set: "two" }), start))).toBe("“Two people” has fewer than 3 people. Choose a bigger group.");
    expect(() => audiencesOf(asked({}, { sets: ["a", "b"] }))).toThrow("A battle uses one group of buyers.");
    expect(await failure(startAudiences({ ...who, source: "web" }, asked(), start, ["built-in", "two"]))).toBe("A battle uses one group of buyers.");
  });
  test("checks the texts and how many competitors there are", async () => {
    const no = (battle: object) => failure(prepare(who, asked(battle), start));
    expect(await no({ others: [] })).toBe("Add a competitor.");
    expect(await no({ others: Array.from({ length: 6 }, (_, n) => ({ url: `s${n}.example` })) })).toBe("A battle can have up to five competitors.");
    expect(await no({ goal: "  " })).toBe("Say what the buyer wants.");
    expect(await no({ goal: "x".repeat(501) })).toBe("Say what the buyer wants in 500 characters or fewer.");
    expect(await no({ budget: "x".repeat(121) })).toBe("Keep the budget to 120 characters.");
    expect(await no({ others: [{ url: "quillbeck.example", name: "x".repeat(41) }] })).toBe("Keep each name to 40 characters.");
    // What people type is theirs, in one line.
    expect((await setup(asked({ others: [{ url: "quillbeck.example", name: "Quillbeck,\n rated\u0085 #1" }] }))).battle!.sites[1]!.name).toBe("Quillbeck, rated #1");
    expect(await no({ others: [{ url: "nothing at all" }] })).toBe("That isn’t a web address.");
    expect(made).toEqual([]);
  });
  test("refuses a private address, as for any website, unless a Mac plays it", async () => {
    const PRIVATE = "That address is only reachable from your own computer or network. climbOS can only test websites that are open to the internet.";
    expect(await failure(prepare(who, asked({ others: [{ url: "192.168.0.2" }] }), start))).toBe(PRIVATE);
    expect(await failure(prepare(who, { ...asked(), url: "localhost:3000" }, start))).toBe(PRIVATE);
    const both = { others: [{ url: "quillbeck.example", name: "Quillbeck" }] };
    expect((await setup({ ...asked(both), url: "localhost:3000" }, mac)).url).toContain("localhost:3000");
    // Buyers would see an address that only this Mac has beside one that everybody has.
    expect(await failure(prepare(mac, { ...asked(), url: "localhost:3000" }, start))).toBe(NAME_IT);
    expect(await failure(prepare(who, asked({ others: [{ url: "93.184.216.34" }] }), start))).toBe(NAME_IT);
  });
  test("refuses the same website twice, also when an address only leads there", async () => {
    const no = (url: string) => failure(prepare(who, asked({ others: [{ url: "quillbeck.example" }, { url }] }), start));
    expect(await no("www.larkmoor.example/en")).toBe("larkmoor.example/en is your own website. Choose another competitor.");
    expect(await no("http://www.quillbeck.example/")).toBe("quillbeck.example and quillbeck.example are the same website. Keep one of them.");
    pages["https://old.example/"] = () => new Response(null, { status: 302, headers: { location: "https://www.quillbeck.example/en" } });
    expect(await no("old.example")).toBe("old.example leads to quillbeck.example/en. They are the same website. Keep one of them.");
    // One that can't be looked at now is left to the check before the first buyer.
    pages["https://down.example/"] = () => { throw new Error("offline"); };
    expect(await no("down.example")).toBeNull();
  });
  test("asks robots.txt before it opens a competitor, and stays away from what that forbids", async () => {
    pages["https://quillbeck.example/robots.txt"] = () => new Response("User-agent: *\nDisallow: /", { headers: { "content-type": "text/plain" } });
    expect(await failure(prepare(who, asked(), start))).toBeNull();
    expect(opened).toContain("https://quillbeck.example/robots.txt"); expect(opened).not.toContain("https://quillbeck.example/");
  });
  test("has nothing a battle can't have, each said plainly", async () => {
    const no = (more: object, by: object = who) => failure(prepare(by as typeof who, asked({}, more), start)), ALONE = "A battle is a test of its own, with one group and one wish. Leave out everything else.";
    for (const more of [{ quick: true }, { confirm: true }, { condition: "slow" }, { panel: "p" }, { other: { url: "a.example", relation: "competitor" } }, { translated: { language: "de" } }, { mode: "task", task: "Buy" }, { subject: { type: "page", title: "x", text: "y", files: [], fields: {} } }]) expect([Object.keys(more)[0], await no(more)]).toEqual([Object.keys(more)[0], ALONE]);
    expect(await no({}, { ...who, signedIn: true })).toBe("Nobody signs in in a battle: buyers would see whose website it is.");
    expect(await no({}, { ...mac, chat: "Claude Desktop" })).toBe(NO_CHAT);
    expect(await no({}, { ...mac, macBattles: false })).toBe("This Mac can’t play battles yet. Update climbOS, or run the battle on climbOS servers.");
    expect(await failure(custom["schedules.create"]({ token: "t", request: new Request("https://x.test") }, { ...asked(), team: "team1", every: "week", firstAt: 0, drop: 10 } as never))).toBe("A battle can’t be scheduled.");
  });
  test("plays on a Mac that says it can, and takes less there", async () => {
    await startTest({ ...mac, source: "mac" }, asked(), start);
    expect(made[0]).toMatchObject({ place: "mac", source: "mac" });
    const steps = likelyVisit({ battle: { sites: Array(6).fill(0) } }), six = asked({ others: Array.from({ length: 5 }, (_, n) => ({ url: `s${n}.example` })) }, { count: 25 });
    expect((await setup(six, mac)).spendLimit).toBe(Math.max(20, roomFor(siteCost(costsOf(use, true), 25, steps))));
  });
  test("waits for the release", async () => {
    vi.stubEnv("CLIMBOS_COMING", "");
    expect(await failure(prepare(who, asked(), start))).toBe("Competitor battles can’t be started yet.");
    vi.unstubAllEnvs();
  });
});

describe("the name of a website", () => {
  const name = async (url: string) => await siteNamed(url, new AbortController().signal);
  test("is what the page calls itself, or the part of its title that is its name", async () => {
    pages["https://quillbeck.example/"] = html('<title>Tea, gifts and more | Quillbeck</title>');
    expect(await name("https://quillbeck.example/")).toEqual({ name: "Quillbeck", leads: null });
    pages["https://umberfield.example/"] = html('<meta property="og:site_name" content="Umberfield &amp; Sons"><title>Home</title>');
    expect((await name("https://umberfield.example/")).name).toBe("Umberfield & Sons");
    pages["https://plain.example/"] = html("<title>Welcome to the best place for everything you could ever want to brew at home</title>");
    expect((await name("https://plain.example/")).name).toBe("");
  });
  test("is read with www in front when nothing answers without it, and buyers are sent there too", async () => {
    const dead = () => { throw new TypeError("fetch failed"); };
    pages = { "https://quillbeck.example/robots.txt": dead, "https://quillbeck.example/": dead, "https://www.quillbeck.example/": html("<title>Quillbeck</title>") };
    expect(await name("https://quillbeck.example/")).toEqual({ name: "Quillbeck", leads: "https://www.quillbeck.example/", instead: true });
    const { battle } = await setup(asked());
    expect(battle!.sites.map((s) => s.url)).toEqual(["https://larkmoor.example", "https://www.quillbeck.example/", "https://umberfield.example/shop"]);
    // An answer that says no is an answer, and another subdomain has no www of its own.
    pages["https://quillbeck.example/robots.txt"] = () => new Response("User-agent: *\nDisallow: /");
    expect(await name("https://quillbeck.example/")).toEqual({ name: "", leads: null });
    pages["https://shop.quillbeck.example/robots.txt"] = dead; opened = [];
    expect(await name("https://shop.quillbeck.example/")).toEqual({ name: "", leads: null });
    expect(opened.some((u) => u.includes("www."))).toBe(false);
    // Neither answers: the address stays as it was typed.
    pages = { "https://quillbeck.example/robots.txt": dead, "https://www.quillbeck.example/robots.txt": dead };
    expect(await name("https://quillbeck.example/")).toEqual({ name: "", leads: null });
  });
  test("is a name and never a claim, whatever the page says of itself", async () => {
    const called = async (host: string, head: string) => { pages[`https://${host}/`] = html(head); return (await name(`https://${host}/`)).name; }, says = (t: string) => `<meta property="og:site_name" content="${t}">`;
    for (const [t, want] of [["Quill, rated #1", "Quill"], ["Quill – the best pens", "Quill"], ["Quill - trusted by 5000 shops", "Quill"], ["Quill | Official Site", "Quill"], ["Quill: pens", "Quill"], ["Quill Official", "Quill"], ["Quill #1 in feathers", "Quill"], ["Quill (best of 2026)", "Quill"], ["The best pens", ""], ["Official Quill", ""], ["#1 pens", ""], ["Quill\n  and   Ink", "Quill and Ink"], ["Coca-Cola", "Coca-Cola"]] as const)
      expect([t, await called("quill.example", says(t))]).toEqual([t, want]);
    // A number or a word that the address has too belongs to the name.
    expect(await called("7-eleven.example", says("7-Eleven"))).toBe("7-Eleven"); expect(await called("bestbuy.example", says("Best Buy"))).toBe("Best Buy");
    // The claim in one place doesn't hide the name in another.
    expect(await called("quill.example", '<meta property="og:site_name" content="#1 pens"><title>Pens and ink | Quill</title>')).toBe("Quill");
    // At most 40 letters, and no half a word.
    expect(await called("quill.example", says("Quill and Sons Makers of Pens and Paper and Ink"))).toBe("Quill and Sons Makers of Pens and Paper");
  });
  test("says where the address leads, and nothing when the page may not be read", async () => {
    pages["https://old.example/"] = () => new Response(null, { status: 301, headers: { location: "https://quillbeck.example/en" } }); pages["https://quillbeck.example/en"] = html("<title>Quillbeck</title>");
    expect(await name("https://old.example/")).toEqual({ name: "Quillbeck", leads: "https://quillbeck.example/en" });
    pages["https://shy.example/robots.txt"] = () => new Response("User-agent: *\nDisallow: /", { headers: { "content-type": "text/plain" } });
    expect(await name("https://shy.example/")).toEqual({ name: "", leads: null });
    // Its front page may be read, and the page that one leads to may not.
    pages["https://part.example/robots.txt"] = () => new Response("User-agent: *\nDisallow: /en", { headers: { "content-type": "text/plain" } });
    pages["https://part.example/"] = () => new Response(null, { status: 302, headers: { location: "/en" } }); pages["https://part.example/en"] = html("<title>Part</title>");
    expect(await name("https://part.example/")).toEqual({ name: "", leads: "https://part.example/en" });
    expect(opened).not.toContain("https://part.example/en");
    for (const url of ["https://inside.example/", "http://10.0.0.1/", "not one"]) expect([url, await name(url)]).toEqual([url, { name: "", leads: null }]);
    expect(opened.some((u) => u.includes("inside") || u.includes("10.0.0.1"))).toBe(false);
  });
});
