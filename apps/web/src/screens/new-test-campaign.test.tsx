// The form of a whole campaign: three parts on one page, what each is likely to cost and at most, one spending limit, and one start that a second press never repeats.
import { costsOf } from "@/lib/costs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { personas } from "@climbos/engine";
import { CAMPAIGN_LINE, FEW, SERVERS } from "@/lib/campaign-limits";
import { limitSaid } from "@/lib/format";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use: Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ mac: false, info: null as unknown, sets: undefined as unknown, balance: 5_000_000, q: "", clicks: new Map<string, () => void>(), call: vi.fn(async (_fn: string, _args: unknown): Promise<unknown> => ({ uuid: "r1", pair: "p1", status: "queued" })) }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async () => {} }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: at.call, refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": TEAM, "credits.balance": { balance: at.balance }, "runs.sets": at.sets } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: false, error: null, setError: () => {}, act: async (work: () => Promise<void>) => { try { await work(); } catch (e) { if (!/startTransition|lost/.test(String(e))) throw e; } return true; } }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }));
vi.mock("@/ui/kit", async (original) => {
  const kit = await original<typeof import("@/ui/kit")>();
  return { ...kit, Button: (p: React.ComponentProps<typeof kit.Button>) => { if (p.onClick && !p.disabled) at.clicks.set([p.children].flat().join(""), p.onClick as never); return <kit.Button {...p} />; } };
});
const { blank, draft } = await import("./app"), { opened, fromLink, pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { afterCampaign, asCampaign, partOf, withPart } = await import("./new-test-campaign");
type Draft = import("./app").Draft;
type DraftFile = import("./app").DraftFile;

const eml = (n: number, over: Partial<DraftFile> = {}): DraftFile => ({ key: `e${n}`, id: `e${n}`, name: `mail-${n}.eml`, mime: "message/rfc822", size: 9, progress: 1, subject: `Day ${n}`, from: "mia@larkfield.example", ...over });
const AD = { title: "bike repair", fields: { finalUrl: "larkfield.example/repairs", headlines: "Bike repair\nAt your door\nOpen now", descriptions: "Within the day.\nFixed prices" } };
/** A form with everything filled in but the limit, unless one is given. */
function full(limit = "", more: Partial<Draft> = {}): Draft {
  let d: Draft = asCampaign({ ...blank(), address: "https://larkfield.example" });
  d = withPart(d, "searchAd", { subject: { ...partOf(d, "searchAd").subject!, ...AD } });
  d = withPart(d, "sequence", { subject: { ...partOf(d, "sequence").subject!, files: [eml(1), eml(2), eml(3)] } });
  return { ...d, campaign: { ...d.campaign!, limit }, ...more };
}
const page = (d?: Draft) => { if (d) draft.now = d; at.clicks.clear(); return renderToStaticMarkup(<NewTest />); };
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const press = async () => { at.clicks.get("Start campaign")?.(); await new Promise((r) => setTimeout(r, 0)); };
type Sent = { key: string; limit: number; page: { url: string }; ad: Record<string, unknown> & { subject: { type: string; fields: Record<string, string> } }; emails: Record<string, unknown> & { subject: { type: string; files: string[] } } };
const sent = () => at.call.mock.calls.filter(([fn]) => fn === "tests.startCampaign").map(([, a]) => a as Sent);
beforeEach(() => { Object.assign(at, { mac: false, info: null, sets: undefined, balance: 5_000_000, q: "" }); at.call.mockReset().mockResolvedValue({ uuid: "r1", pair: "p1", status: "queued" }); draft.now = blank(); });

describe("the entry", () => {
  beforeEach(() => { opened.tab = "Ads and social"; });
  afterEach(() => { opened.tab = null; });
  test("is offered under the types, and shows the form", () => {
    expect(page()).toMatch(/<button[^>]*aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Whole campaign/);
    const html = page(asCampaign(blank()));
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Whole campaign/);
    // No type is chosen then, and the keyboard still gets into the list.
    expect(html.match(/aria-label="Type of test".*?tabindex="0"/)).not.toBeNull();
    expect(html).not.toMatch(/aria-label="Type of test"(?:(?!<\/section>).)*aria-checked="true"/);
  });
  test("says in one line why it isn't, on this Mac", () => {
    Object.assign(at, { mac: true, info: { version: "9", pages: true, more: true } });
    const html = page({ ...blank(), place: "mac" });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Whole campaign/);
    expect(text(html)).toContain(`${SERVERS} Choose climbOS servers under When and where in step 3.`);
  });
  test("another type, or a link that asks for one, puts it away and keeps what was typed", () => {
    const d = pickType(full("3,000"), "searchAd");
    expect(d.campaign).toBeUndefined();
    expect(d.subject!.title).toBe("bike repair");
    expect(d.others!.sequence!.files).toHaveLength(3);
    expect(fromLink(full(), "a.example", "b.example").campaign).toBeUndefined();
  });
});

describe("the form", () => {
  test("has three numbered parts and none of what a campaign can't do", () => {
    const said = text(page(full()));
    for (const s of ["1. The ad", "Search ad", "Social ad", "Headlines", "2. The page it opens", "larkfield.example/repairs", "3. The emails that follow", "The emails, in the order they are sent", "mail-1.eml", CAMPAIGN_LINE]) expect(said).toContain(s);
    expect(CAMPAIGN_LINE).toBe("The people who click the ad see the page. The ones who sign up there get the emails.");
    for (const s of ["Quick check", "Then test the landing page", "Start from a template", "Compare versions", "Confirm findings", "Trial conditions", "Repeat"]) expect(said).not.toContain(s);
    expect(said.split("Which website is this for?")).toHaveLength(2);
  });
  test("a social ad has its own fields there", () => {
    const said = text(page(asCampaign(blank(), "socialAd")));
    expect(said).toContain("Where people see it");
    expect(said).not.toContain("Headlines");
    expect(said).not.toContain("Compare versions");
  });
  test("shows what each part is likely to cost and at most, and a total that adds up", () => {
    const html = page(full()), said = text(html);
    const rows = [...html.matchAll(/data-cost="(\w+)" data-likely="([\d.]+)" data-most="([\d.]+)"/g)].map((m) => [m[1], Number(m[2]), Number(m[3])] as const);
    expect(rows.map((r) => r[0])).toEqual(["ad", "page", "emails", "all"]);
    for (const n of [1, 2] as const) expect(rows.slice(0, 3).reduce((a, r) => a + Math.round(r[n] * 100), 0)).toBe(Math.round(rows[3]![n] * 100));
    for (const r of rows) { expect(r[1]).toBeGreaterThan(0); expect(r[2]).toBeGreaterThanOrEqual(r[1]); }
    expect(said).toContain(`At most ${limitSaid(rows[3]![2])}`);
  });
  test("starts with ten people at least, even where the team's usual number is five", async () => {
    page(full("3,000"));
    await press();
    expect(sent()[0]!.ad.count).toBe(10);
  });
  test.each([
    ["no limit", full(""), "Type a limit."],
    ["a limit three tests can't share", full("20"), "is too low for a campaign"],
    ["a limit past the most", full("90000"), "A limit can be at most 50,000 credits."],
    ["an unfinished ad", withPart(full("3,000"), "searchAd", { subject: { type: "searchAd", title: "", text: "", files: [] } }), "Type the search term."],
    ["no emails", withPart(full("3,000"), "sequence", { subject: { type: "sequence", title: "", text: "", files: [] } }), "A sequence has 3 to 7 emails."],
  ])("Start waits for %s and says so", (_n, d, why) => {
    const said = text(page(d));
    expect(said).toContain(why);
    expect(at.clicks.has("Start campaign")).toBe(false);
  });
  test("Start waits when the group is too small or there is no credit", () => {
    at.sets = [{ id: "few", name: "Few", about: "", people: JSON.stringify(personas.slice(0, 4)) }];
    expect(text(page(full("3,000", { set: "few" })))).toContain(FEW);
    expect(at.clicks.has("Start campaign")).toBe(false);
    at.balance = 0;
    expect(text(page(full("3,000")))).toContain("The team has no credits.");
    expect(at.clicks.has("Start campaign")).toBe(false);
  });
  test("at most is never more than the limit, and a limit below the likely cost says it will pause", () => {
    const use = TEAM.use; TEAM.use = Object.fromEntries(Object.keys(use).map((k) => [k, "claude-opus-5-5"]));
    const PAUSES = "With this limit the campaign is likely to pause and ask before it is done.";
    const seen = (limit: string) => { const html = page(full(limit, { count: 25 })), rows = [...html.matchAll(/data-cost="(\w+)" data-likely="([\d.]+)" data-most="([\d.]+)"/g)].map((m) => [Number(m[2]), Number(m[3])] as const); return { rows, said: text(html) }; };
    const likely = seen("50000").rows[3]![0];
    expect(seen("50000").said).not.toContain(PAUSES);
    for (const limit of [0.5, 10, 33.33, likely + 1]) {
      const { rows, said } = seen(String(Math.round(limit * 100))), shares = /asks at ([\d,]+) credits, the page at ([\d,]+) credits and the emails at ([\d,]+) credits\./.exec(said)!.slice(1).map((n) => Number(n.replace(",", "")) / 100);
      expect(rows[3]![1]).toBeLessThanOrEqual(limit);
      expect(Math.round(rows.slice(0, 3).reduce((a, r) => a + r[1], 0) * 100)).toBe(Math.round(rows[3]![1] * 100));
      for (const n of [1, 2]) expect(rows[n]![1]).toBeLessThanOrEqual(shares[n]!);
      expect(said.includes(PAUSES)).toBe(limit < likely);
    }
    TEAM.use = use;
  });
  test("a limit is shown as each part's share", () => {
    const shares = /The ad pauses and asks at ([\d,]+) credits, the page at ([\d,]+) credits and the emails at ([\d,]+) credits\./.exec(text(page(full("3,000"))))!;
    const all = shares.slice(1).reduce((a, n) => a + Number(n!.replace(",", "")), 0);
    expect(all).toBeLessThanOrEqual(3000);
    expect(all).toBeGreaterThan(2900);
  });
});

describe("starting", () => {
  test("sends the three parts, the ad's own address as the page, and one limit", async () => {
    page(full("3,000", { place: "cloud", kind: "quick", landing: true }));
    await press();
    const [a] = sent();
    expect(a).toMatchObject({ team: "t1", limit: 30, page: { url: "https://larkfield.example/repairs" }, ad: { url: "https://larkfield.example", mode: "motivation", subject: { type: "searchAd", title: "bike repair" } }, emails: { url: "https://larkfield.example", subject: { type: "sequence", files: ["e1", "e2", "e3"] } } });
    expect(a!.key).toMatch(/^[\w-]{16,64}$/);
    for (const part of [a!.ad, a!.emails]) for (const k of ["quick", "landing", "versions"]) expect(part[k]).toBeUndefined();
  });
  test("a lost answer keeps the key for the next press, and a change makes a new one", async () => {
    at.call.mockRejectedValueOnce(new Error("lost"));
    page(full("3,000"));
    await press();
    page();
    await press();
    const [first, again] = sent();
    expect(again).toEqual(first);
    at.call.mockRejectedValueOnce(new Error("lost"));
    page(full("3,000"));
    await press();
    page({ ...draft.now, campaign: { ...draft.now.campaign!, limit: "4000" } });
    await press();
    const [, , third, fourth] = sent();
    expect(fourth!.key).not.toBe(third!.key);
  });
  test("two presses before the page changes ask with one key", async () => {
    page(full("3,000"));
    const start = at.clicks.get("Start campaign")!;
    start(); start();
    await new Promise((r) => setTimeout(r, 0));
    expect(new Set(sent().map((s) => s.key)).size).toBe(1);
  });
  test("clears what was started and nothing else", async () => {
    const d = full("3,000"), done = afterCampaign({ ...d, others: { ...d.others, page: { type: "page", title: "Menu", text: "", files: [] } } }, "searchAd");
    expect(done.campaign).toBeUndefined();
    expect([done.type, done.subject, done.others?.searchAd, done.others?.sequence]).toEqual(["website", undefined, undefined, undefined]);
    expect(done.others!.page!.title).toBe("Menu");
  });
});
