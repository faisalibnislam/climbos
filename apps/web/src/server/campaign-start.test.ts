// Starting a whole campaign: every part is checked before anything is paid for or made, then three tests start together under one key, and their
// limits add up to the one that was typed. Nothing here reaches the cloud, Claude, DNS or the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Brain, Run } from "@climbos/engine";
import { SCENE_URL } from "@climbos/scenes";
import { png } from "../../../../packages/scenes/src/pictures.fixture";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test",
}));
const paid = vi.hoisted(() => ({ calls: 0, answer: null as unknown }));
vi.mock("./people", async (original) => ({
  ...(await original<typeof import("./people")>()),
  gateway: (): Brain => ({
    send: async (r) => {
      paid.calls++;
      return { content: [{ type: "text", text: JSON.stringify(paid.answer) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
    },
  }),
}));
const { DOLLAR } = await import("@climbos/cloud/money");
const { startTest } = await import("./tests");
const { campaignStart } = await import("./campaign-start");
const { custom } = await import("./actions");
const { campaignShares } = await import("@/lib/campaign-limits");
const { pageCost } = await import("@/lib/ad-limits"), { costsOf } = await import("@/lib/costs");
const { cloud, CloudError } = await import("./cloud");

type Input = Parameters<typeof campaignStart>[1];
type Part = Input["ad"];
const MODEL = "claude-haiku-5-5", KEY = "campaign:one", TEN = "Use at least 10 people, so some reach the emails.", ONE_GROUP = "A campaign uses one group of people.", QUICK = "A campaign can’t be a quick check: too few people would reach the emails.", SERVERS = "A campaign runs on climbOS servers.";
const use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL } as never;
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use, models: false, pays: "credit", role: "member" } as unknown as Parameters<typeof campaignStart>[2];
const who = { token: "t", team: "team1" as never, source: "web" as const, key: KEY };
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const bytes = (s: string) => new TextEncoder().encode(s);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>();
const put = (id: string, b: Uint8Array = png(300, 300), mime = "image/png", name = `${id}.png`) => { uploads.set(id, { name, mime, bytes: b }); return id; };
const eml = (n: number, html = `<p>Letter ${n}</p>`) => put(`e${n}`, bytes(`From: Mia <mia@larkfield.example>\r\nTo: you@example.com\r\nSubject: Day ${n}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`), "message/rfc822", `mail-${n}.eml`);

const web = vi.fn<(url: string) => Promise<Response>>();
const calls: { name: string; args: Record<string, unknown> }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
const locks = new Set<string>(), made = new Map<string, unknown>(), creates: (() => void)[] = [], after: (() => void)[] = [];
let role = "member";
const lost = () => { throw new CloudError("offline", "No answer"); };

beforeEach(() => {
  calls.length = 0; uploads.clear(); locks.clear(); made.clear(); creates.length = 0; after.length = 0; role = "member";
  Object.assign(paid, { calls: 0, answer: {
    ads: [1, 2, 3].map((n) => ({ business: `Pipewell ${n}`, host: `pipewell${n}.example`, headline: `Local Plumbers | Call Now ${n}`, description: "Leaks and blocked drains, seven days a week." })),
    organic: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ site: `Tapnotes ${n}`, host: `tapnotes${n}.example`, title: `What a call-out costs ${n}`, snippet: "Most call-outs are charged by the hour." })),
    related: ["plumber near me", "burst pipe", "plumber cost", "boiler repair", "blocked drain", "leaking tap"],
  } });
  lookup.mockReset(); lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  web.mockReset(); web.mockImplementation(async (url) => (url.endsWith(".png") ? new Response(png(20, 20) as BodyInit, { headers: { "content-type": "image/png" } }) : new Response("<title>Plumber</title><h1>Day or night</h1>", { headers: { "content-type": "text/html; charset=utf-8" } })));
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const id = /^https:\/\/files\.invalid\/(.+)$/.exec(String(url))?.[1];
    if (String(url) === "https://upload.invalid/") return Response.json({ storageId: "stored" });
    return id ? new Response(uploads.get(id)!.bytes as BodyInit) : await web(String(url));
  });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    const at = String(args.once), key = String(args.key);
    if (name === "runs.sets") return [{ id: "few", name: "A few", people: JSON.stringify((await import("@climbos/engine")).builtIn[0]!.people.slice(0, 6)) }];
    if (name === "teams.get") return { ...start, role };
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "assets.uploadUrl") return "https://upload.invalid/";
    if (name === "assets.add") return `kept-${called("assets.add").length}`;
    if (name === "runs.ready") {
      if (made.has(key)) return { go: false, page: null };
      if (locks.has(at)) throw new CloudError("slow_down", "This test is already starting.");
      locks.add(at);
      return { go: true, page: null };
    }
    if (name === "runs.keepPage") return null;
    if (name === "runs.release") { locks.delete(at); return null; }
    if (name === "runs.create") {
      creates.shift()?.();
      // Like the backend: a key that is known answers with its test and makes nothing.
      if (!made.has(key)) made.set(key, { uuid: args.uuid, pair: args.uuid, status: "queued" });
      after.shift()?.();
      return made.get(key);
    }
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); });

const FIELDS = { headlines: "Plumber Within the Hour\nFixed Prices\nOpen All Night", descriptions: "We come out day and night.\nNo call-out fee.", finalUrl: "larkfield.example/emergency", business: "Larkfield Plumbing" };
const search = (more: Partial<Part> = {}): Part => ({ url: "larkfield.example", count: 10, subject: { type: "searchAd", title: "emergency plumber", fields: FIELDS }, ...more });
const social = (more: Partial<Part> = {}): Part => ({ url: "larkfield.example", count: 10, subject: { type: "socialAd", title: "Spring", text: "Leaks fixed today", files: [put("pic")], fields: { feed: "photo", name: "Larkfield", finalUrl: "larkfield.example/emergency" } }, ...more });
const letters = (more: Partial<Part> = {}, n = 3): Part => ({ url: "larkfield.example", ...more, subject: more.subject ?? { type: "sequence", files: Array.from({ length: n }, (_, i) => eml(i + 1)), fields: {} } });
const asked = (o: Partial<Input> = {}): Input => ({ ad: search(), page: { url: "larkfield.example/emergency" }, limit: 12, ...o, emails: o.emails ?? letters() });
const go = async (input = asked(), by: object = {}, s = start) => await campaignStart({ ...who, ...by } as never, input, s);
type Side = { uuid: string; body: string; host: string; limit: number };
const sides = () => { const a = called("runs.create").at(-1)!.args as unknown as Side & { other: Side & { relation: string }; more: Side[] }; return [a, a.other, ...a.more]; };
const setups = () => sides().map((s) => (JSON.parse(s.body) as Run).setup);
/** Refused with these words, and nothing was made, paid for, kept or opened outside. */
const refuses = async (input: Input, said: string, by: object = {}, s = start) => {
  calls.length = 0;
  expect(await failure(go(input, by, s))).toBe(said);
  expect([called("runs.ready").length, called("runs.create").length, called("assets.add").length, web.mock.calls.length, paid.calls]).toEqual([0, 0, 0, 0, 0]);
};

describe("a campaign is refused before anything is paid for", () => {
  test("away from climbOS servers, with several groups, as a quick check, or with too few people", async () => {
    await refuses(asked(), SERVERS, { place: "mac" });
    await refuses(asked(), SERVERS, { place: "mac", chat: "Claude Desktop" });
    await refuses(asked({ ad: search({ sets: ["a", "b"] }) }), ONE_GROUP);
    await refuses(asked({ ad: search({ set: "few" }), emails: letters({ set: "built-in" }) }), ONE_GROUP);
    await refuses(asked({ ad: search({ panel: "p1" }) }), ONE_GROUP);
    await refuses(asked({ ad: search({ quick: true }) }), QUICK);
    await refuses(asked({ emails: letters({ quick: true }) }), QUICK);
    await refuses(asked({ ad: search({ count: 9 }) }), TEN);
    await refuses(asked({ ad: search({ count: undefined }) }), TEN);
    await refuses(asked({ ad: search({ set: "few" }) }), TEN);
  });
  test("by anyone who can't start tests, or signed in to the website", async () => {
    await refuses(asked(), "Viewers can’t start tests. Ask a member to do it.", {}, { ...start, role: "viewer" } as never);
    await refuses(asked(), "A campaign can’t sign in to the website.", { signedIn: true });
  });
  test("for each part's own trouble, wherever it is", async () => {
    await refuses(asked({ ad: search({ subject: { type: "searchAd", title: "", fields: FIELDS } }) }), "Type the search term.");
    await refuses(asked({ ad: { ...social(), subject: { ...social().subject!, files: [] } } }), "An ad needs a picture or a video.");
    await refuses(asked({ page: { url: "not an address" } }), "That isn’t a web address.");
    await refuses(asked({ page: { url: "larkfield.example/other" } }), "The page is the one the ad opens. Change the ad’s address to test another page.");
    await refuses(asked({ emails: letters({}, 2) }), (await failure(startTest(who, letters({}, 2), start)))!);
    await refuses(asked({ emails: letters({ subject: { type: "sequence", files: ["gone1", "gone2", "gone3"], fields: {} } }) }), "One of those files isn’t available. Upload it again.");
    expect(await failure(go(asked({ emails: letters({}, 2) })))).not.toBeNull();
  });
  test("when it isn't an ad, a page and a sequence", async () => {
    const said = "A campaign is an ad, the page it opens and an email sequence, and nothing else.";
    await refuses(asked({ ad: letters({ count: 10 }) }), said);
    await refuses(asked({ emails: search() }), said);
    await refuses(asked({ ad: search({ landing: true }) }), said);
    await refuses(asked({ ad: { ...social(), versions: [social().subject!] } }), said);
    await refuses(asked({ ad: search({ confirm: true }) }), said);
  });
  test("without a limit that three tests can share", async () => {
    await refuses(asked({ limit: undefined as never }), "Type a limit.");
    await refuses(asked({ limit: Number.NaN }), "Type a limit.");
    await refuses(asked({ limit: 0.29 }), "A limit of 29 credits is too low for a campaign. Each of its three parts needs at least 10 credits.");
    await refuses(asked({ limit: 501 }), "A limit can be at most 50,000 credits.");
  });
});

describe("a campaign that starts", () => {
  test("is one ask for three tests of one pair, with the same people on the ad and cloud servers only", async () => {
    await go();
    expect(called("runs.create")).toHaveLength(1);
    const a = called("runs.create")[0]!.args as { key: string; place: string; kind: string; visitors: number; other: { relation: string }; more: unknown[] };
    expect([a.key, a.place, a.kind, a.visitors, a.other.relation, a.more.length]).toEqual([KEY, "cloud", "full", 10, "campaign", 1]);
    const [ad, page, emails] = setups();
    expect([ad!.subject?.type, page!.subject, emails!.subject?.type]).toEqual(["searchAd", undefined, "sequence"]);
    expect([ad!.url, page!.url, emails!.url]).toEqual([SCENE_URL, "https://larkfield.example/emergency", SCENE_URL]);
    expect(sides().map((s) => s.host)).toEqual(["larkfield.example", "larkfield.example", "larkfield.example"]);
    expect(new Set(sides().map((s) => s.uuid)).size).toBe(3);
    expect(page!.personas).toEqual(ad!.personas);
    expect(emails!.personas).toEqual(ad!.personas);
    expect([ad, page, emails].map((s) => [s!.mode, s!.quick, s!.confirm])).toEqual(Array(3).fill(["motivation", undefined, undefined]));
    expect(called("runs.ready")[0]!.args).toMatchObject({ tests: 3, needs: ["sequence"], key: KEY, host: "larkfield.example" });
  });
  test("a social ad is measured, reads its page once and takes the feed's devices", async () => {
    await go(asked({ ad: social() }));
    const [ad, page] = setups();
    expect(ad!.subject).toMatchObject({ type: "socialAd", fields: { feed: "photo", brand: "larkfield.example", landingTitle: "Plumber" } });
    expect(page!.devices).toBe(ad!.devices);
    expect(web).toHaveBeenCalledTimes(1);
    expect(paid.calls).toBe(0);
  });
  test("the emails' pictures are kept only after the backend said yes, and once", async () => {
    await go(asked({ emails: letters({ subject: { type: "sequence", files: [eml(1, "<img src='https://img.example/a.png'>"), eml(2), eml(3)], fields: {} } }) }));
    const order = calls.map((c) => c.name).filter((n) => ["runs.ready", "assets.add", "runs.create"].includes(n));
    expect(order).toEqual(["runs.ready", "assets.add", "runs.create"]);
    expect(setups()[2]!.subject!.files.map((f) => f.source ?? null)).toEqual([null, null, null, "https://img.example/a.png"]);
  });
  test("the three limits add up to what was typed, less only what writing the results page may cost", async () => {
    const cents = () => sides().map((s) => Math.round((s.limit / DOLLAR) * 100)), sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
    await go(asked({ ad: social(), limit: 12.34 }));
    expect(sum(cents())).toBe(1234);
    expect(setups().map((s) => Math.round(s.spendLimit * 100))).toEqual(cents());
    await go(asked({ limit: 12.34 }), { key: "campaign:two" });
    expect(paid.calls).toBe(1);
    expect(sum(cents())).toBe(Math.floor((12.34 - pageCost({ costs: costsOf({ prepare: MODEL }) })) * 100 + 1e-9));
  });
  test("a second press, or an answer that got lost, starts and pays for nothing more", async () => {
    const first = await go();
    expect(await go()).toEqual(first);
    expect([made.size, paid.calls]).toEqual([1, 1]);
    after.push(lost, lost);
    expect(await failure(go(asked(), { key: "campaign:lost" }))).toBe("No answer");
    const again = await go(asked(), { key: "campaign:lost" });
    expect(again).toEqual(made.get("campaign:lost"));
    expect([made.size, paid.calls]).toEqual([2, 2]);
  });
  test("two presses at once make one campaign", async () => {
    const both = await Promise.allSettled([go(), go()]);
    expect(both.filter((b) => b.status === "fulfilled")).toHaveLength(1);
    expect([made.size, paid.calls]).toEqual([1, 1]);
  });
  test("a start that was refused gives its place back", async () => {
    creates.push(() => { throw new CloudError("credit", "This team has no credit left."); });
    expect(await failure(go())).toBe("This team has no credit left.");
    expect(locks.size).toBe(0);
  });
});

describe("where it starts from", () => {
  test("startTest hands a campaign over, and leaves every other test alone", async () => {
    await startTest(who, asked(), start);
    expect(sides()).toHaveLength(3);
  });
  test("the app's own action starts it on climbOS servers with the page's key", async () => {
    const ask = { token: "t", request: new Request("https://climbos.test") } as never;
    await custom["tests.startCampaign"](ask, { team: "team1" as never, key: "0123456789abcdef", ...asked() });
    expect(called("runs.create")[0]!.args).toMatchObject({ key: "campaign:0123456789abcdef", source: "web", place: "cloud" });
    expect(await failure(custom["tests.startCampaign"](ask, { team: "team1" as never, key: "0123456789abcdef", place: "mac", ...asked() }))).toBe(SERVERS);
    expect(await failure(custom["tests.startCampaign"](ask, { team: "team1" as never, key: "", ...asked() }))).toBe("Reload this page and start the campaign again.");
  });
});

describe("one limit for three tests", () => {
  const t = { costs: costsOf(use as never) };
  test("each part has its share by what it is likely to cost, and they add up to the cent", () => {
    for (const total of [0.3, 0.31, 1, 7.77, 12.34, 500]) {
      const { limits } = campaignShares(t, total, { type: "socialAd", people: 10, emails: 5 });
      expect([total, Math.round(limits.reduce((a, b) => a + b, 0) * 100)]).toEqual([total, Math.round(total * 100)]);
      expect(Math.min(...limits)).toBeGreaterThanOrEqual(0.1);
    }
    const [, , few] = campaignShares(t, 20, { type: "socialAd", people: 10, emails: 3 }).limits, [, , many] = campaignShares(t, 20, { type: "socialAd", people: 10, emails: 7 }).limits;
    expect(many!).toBeGreaterThan(few!);
  });
  test("a results page is written only when that leaves enough for the three", () => {
    expect(campaignShares(t, 0.3, { type: "searchAd", people: 10, emails: 3 }).writes).toBe(false);
    expect(campaignShares(t, 12, { type: "searchAd", people: 10, emails: 3 }).writes).toBe(true);
    expect(campaignShares(t, 12, { type: "socialAd", people: 10, emails: 3 }).writes).toBe(false);
  });
});
