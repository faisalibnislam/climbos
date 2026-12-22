// @vitest-environment happy-dom
// Real numbers from a connected account on a report: nothing is saved before Add, nothing twice, a missing number is never a 0, and replies are counted slowly enough for Gmail.
import { act } from "react";
import type { SubjectType } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, later, said, waits } from "./dom.fixture";

const data: Record<string, unknown> = {}, asked: { fn: string; args: Record<string, unknown> }[] = [], answers: Record<string, (args: never) => unknown> = {};
let role = "admin";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), refresh: () => {},
  useData: (fn: string, args: { uuid?: string } | null) => ({ data: args ? (data[`${fn} ${args.uuid}`] ?? data[fn]) : undefined, error: undefined }),
  call: async (fn: string, args: Record<string, unknown>) => { asked.push({ fn, args }); if (!answers[fn]) throw new Error(`Not expected: ${fn}`); return await answers[fn](args as never); },
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role, me: { staff: false } }) }));
const { Problem } = await import("@/lib/call"), { FetchResults } = await import("./real-results-fetch");

const ON = { gmail: true, googleAds: true, meta: true, fake: false, canConnect: true };
const connection = (o: object = {}) => ({ id: "c1", provider: "googleAds", label: "ann@larkfield.example", by: "Ann", mine: true, connectedAt: 1, canRemove: true, shares: [], ...o });
const from = (o: object = {}) => ({ provider: "googleAds", connection: "c1", account: "777", via: "999", item: "101", usable: true, ...o });
const got = (o: object = {}) => ({ from: "2026-11-22", to: "2026-12-21", proposals: [{ measure: "clickRate", value: 4.2, counts: "212 of 5,048 times shown" }], notes: ["Days are in the account’s time zone, Europe/London."], ...o });
const added = vi.fn(), NOTE = "From Google Ads: 212 of 5,048 times shown, Nov 22 to Dec 21";
const show = (type: SubjectType = "searchAd", more: object = {}) => draw(<FetchResults uuid="r1" type={type} subject="Quick question" added={added} {...more} />);
const fns = () => asked.map((a) => a.fn);
beforeEach(() => { role = "admin"; asked.length = 0; added.mockClear(); for (const o of [data, answers]) for (const k of Object.keys(o)) delete o[k]; data["connections.on"] = ON; data["connections.list"] = [connection()]; data["origins.of"] = from(); data["outcomes.forRun"] = { outcomes: [] }; answers["googleAds.results"] = () => got(); answers["outcomes.add"] = () => "o1"; });
afterEach(async () => { vi.useRealTimers(); expect(document.querySelectorAll("[title]")).toHaveLength(0); await clear(); });

describe("Google Ads", () => {
  test("the numbers are asked for the days chosen, shown with their counts, and saved only by Add, once", async () => {
    const wait = later<unknown>(); answers["googleAds.results"] = () => wait.promise;
    await show();
    expect(asked).toHaveLength(0);
    await click("radio", "90 days"); await click("button", "Get from Google Ads");
    expect(asked).toEqual([{ fn: "googleAds.results", args: { team: "t1", id: "c1", account: "777", via: "999", ad: "101", days: 90 } }]);
    expect(waits()).toContain("Asking Google Ads how the ad did…");
    await wait.give(got());
    expect(said()).toContain("Click-through rate 4.2%"); expect(said()).toContain("212 of 5,048 times shown, November 22 to December 21"); expect(said()).toContain("Days are in the account’s time zone, Europe/London.");
    expect(fns()).not.toContain("outcomes.add");
    await click("button", /^Add/);
    expect(asked.filter((a) => a.fn === "outcomes.add")).toEqual([{ fn: "outcomes.add", args: { team: "t1", uuid: "r1", measure: "clickRate", value: 4.2, note: NOTE, source: "googleAds" } }]);
    expect(added).toHaveBeenCalledTimes(1);
    expect(find("button", /^Add/)).toBeUndefined(); expect(said()).toContain("Added");
    // Once the report lists it, removing it there offers it again.
    data["outcomes.forRun"] = { outcomes: [{ measure: "clickRate", note: NOTE, source: "googleAds" }] }; await show(); expect(find("button", /^Add/)).toBeUndefined();
    data["outcomes.forRun"] = { outcomes: [] }; await show(); expect(find("button", /^Add/)).toBeDefined();
  });
  test("a line that is on the report already can't be added", async () => {
    data["outcomes.forRun"] = { outcomes: [{ measure: "clickRate", note: NOTE, source: "googleAds" }] };
    await show(); await click("button", "Get from Google Ads");
    expect(find("button", /^Add/)).toBeUndefined(); expect(said()).toContain("Added");
  });
  test("other numbers from the same account say Update; a typed result, even one that reads the same, is left alone", async () => {
    data["outcomes.forRun"] = { outcomes: [{ measure: "clickRate", note: "From Google Ads: 9 of 200 times shown, Nov 1 to Nov 30", source: "googleAds" }] };
    await show(); await click("button", "Get from Google Ads"); expect(find("button", /^Add/)).toBeUndefined(); await click("button", /^Update/);
    expect(asked.at(-1)!.args).toMatchObject({ measure: "clickRate", value: 4.2, source: "googleAds" }); expect(said()).toContain("Added"); await clear();
    data["outcomes.forRun"] = { outcomes: [{ measure: "clickRate", note: NOTE, source: null }] };
    await show(); await click("button", "Get from Google Ads"); expect(find("button", /^Add/)).toBeDefined();
  });
  test("while it is added it says so", async () => {
    const wait = later<unknown>(); answers["outcomes.add"] = () => wait.promise;
    await show(); await click("button", "Get from Google Ads"); await click("button", /^Add/); expect(waits()).toContain("Adding the click-through rate…");
    await wait.give("o1"); expect(waits()).toHaveLength(0);
  });
  test("two quick presses add one", async () => {
    const wait = later<unknown>(); answers["outcomes.add"] = () => wait.promise;
    await show(); await click("button", "Get from Google Ads");
    const b = find("button", /^Add/)!; await act(async () => { b.click(); b.click(); });
    expect(fns().filter((f) => f === "outcomes.add")).toHaveLength(1);
    await wait.refuse(new Problem("invalid", "A report keeps up to 50 results. Remove an old one first."));
    expect(said()).toContain("A report keeps up to 50 results."); expect(find("button", /^Add/)).toBeDefined(); expect(added).not.toHaveBeenCalled();
  });
  test("too few to give a rate is a dash with its counts and no Add, and nothing at all leaves the notes", async () => {
    answers["googleAds.results"] = () => got({ proposals: [{ measure: "clickRate", value: null, counts: "3 of 40 times shown" }] });
    await show(); await click("button", "Get from Google Ads");
    expect(said()).toMatch(/Click-through rate –.*3 of 40 times shown.*Too few to give a rate\./); expect(find("button", /^Add/)).toBeUndefined(); expect(said()).not.toContain("0%");
    answers["googleAds.results"] = () => got({ proposals: [], notes: ["Google Ads has no numbers for this ad on these days."] });
    await click("button", "Get from Google Ads");
    expect(said()).toContain("Google Ads has no numbers for this ad on these days."); expect(said()).not.toContain("Click-through");
  });
  test("other days put the old numbers away", async () => {
    await show(); await click("button", "Get from Google Ads"); await click("radio", "7 days");
    expect(said()).not.toContain("4.2%");
  });
  test("changing the days while it asks, and back, leaves nothing waiting", async () => {
    answers["googleAds.results"] = () => new Promise(() => {});
    await show(); await click("button", "Get from Google Ads"); await click("radio", "7 days"); await click("radio", "30 days");
    expect(waits()).toHaveLength(0); expect(find("button", "Get from Google Ads")!.hasAttribute("disabled")).toBe(false);
  });
  test("a failure says why and can be tried again", async () => {
    answers["googleAds.results"] = () => { throw new Problem("offline", "Google couldn’t be read just now. Try again in a minute."); };
    await show(); await click("button", "Get from Google Ads");
    expect(said()).toContain("Google couldn’t be read just now.");
    answers["googleAds.results"] = () => got(); await click("button", "Try again");
    expect(said()).toContain("4.2%");
  });
  test("a test that wasn't imported asks which ad first, and remembers it", async () => {
    data["origins.of"] = null; answers["googleAds.accounts"] = () => [{ id: "777", name: "L" }]; answers["googleAds.ads"] = () => [{ id: "105", campaign: "A", group: "B", headline: "Dry feet", paused: false }]; answers["origins.remember"] = () => null;
    await show(); await click("button", "Get from Google Ads"); await click("button", "Use this ad: Dry feet");
    expect(fns()).toEqual(["googleAds.accounts", "googleAds.ads", "origins.remember", "googleAds.results"]);
    expect(asked[2]!.args).toEqual({ team: "t1", uuid: "r1", origin: { provider: "googleAds", connection: "c1", account: "777", item: "105" } });
    expect(asked[3]!.args).toMatchObject({ ad: "105", days: 30 }); expect(all("dialog")).toHaveLength(0); expect(said()).toContain("4.2%");
  });
  test("a comparison shows each side's numbers side by side, each saved with its own test, and names no winner", async () => {
    data["origins.of r2"] = from({ item: "102" });
    answers["googleAds.results"] = (a: { ad: string }) => got(a.ad === "102" ? { proposals: [{ measure: "clickRate", value: 5.1, counts: "51 of 1,000 times shown" }] } : {});
    await show("searchAd", { sides: [{ uuid: "r1", name: "Original", subject: "" }, { uuid: "r2", name: "Option A", subject: "" }] });
    const buttons = all("button").filter((b) => b.textContent === "Get from Google Ads"); expect(buttons).toHaveLength(2);
    for (const b of buttons) await act(async () => b.click());
    expect(said()).toMatch(/Original.*4\.2%.*Option A.*5\.1%/); expect(said()).not.toMatch(/won|winner|better/i);
    await act(async () => all("button").filter((b) => /^Add/.test(b.textContent!)).at(-1)!.click());
    expect(asked.at(-1)!.args).toMatchObject({ uuid: "r2", value: 5.1 });
  });
});

test("Meta is asked in its own words", async () => {
  data["origins.of"] = from({ provider: "meta", via: undefined, item: "9001" }); answers["meta.results"] = () => got({ proposals: [{ measure: "engagementRate", value: 2, counts: "2 of 100 times shown" }] });
  await show("socialAd"); await click("button", "Get from Meta");
  expect(asked[0]).toEqual({ fn: "meta.results", args: { team: "t1", id: "c1", ad: "9001", days: 30 } }); expect(said()).toContain("Engagement rate 2%");
});

describe("a Page's post", () => {
  const post = (o: object = {}) => from({ provider: "meta", via: undefined, account: "5001", item: "5001_3", ...o }), numbers = () => got({ from: "2026-12-01", to: "2026-12-22", proposals: [{ measure: "engagementRate", value: 3, counts: "30 of 1,000 times shown" }], notes: ["Meta counts a post from the day it went out until now."] });
  const radios = () => all("radio").map((r) => r.textContent);
  beforeEach(() => { data["connections.list"] = [connection({ provider: "meta", posts: true })]; answers["meta.results"] = numbers; });
  test("is asked with its Page and offers no choice of days", async () => {
    data["origins.of"] = post(); await show("socialPost"); expect(radios()).toEqual([]);
    await click("button", "Get from Meta");
    expect(asked).toEqual([{ fn: "meta.results", args: { team: "t1", id: "c1", ad: "5001_3", page: "5001", days: 30 } }]);
    expect(said()).toContain("Engagement rate 3%"); expect(said()).toContain("30 of 1,000 times shown, December 1 to December 22"); expect(said()).toContain("Meta counts a post from the day it went out until now.");
  });
  test("can be picked on the report, and is remembered with its Page", async () => {
    data["origins.of"] = null; answers["meta.accounts"] = () => []; answers["meta.pages"] = () => [{ id: "5001", name: "Larkfield" }]; answers["meta.posts"] = () => ({ items: [{ id: "5001_3", text: "New soles", at: 1 }] }); answers["origins.remember"] = () => null;
    await show("socialPost"); expect(radios()).toHaveLength(4); await click("button", "Get from Meta"); await click("radio", "Page posts"); await click("button", "Use this post: New soles");
    expect(asked.find((a) => a.fn === "origins.remember")!.args).toEqual({ team: "t1", uuid: "r1", origin: { provider: "meta", connection: "c1", account: "5001", item: "5001_3" } });
    expect(asked.at(-1)!.args).toMatchObject({ page: "5001" }); expect(radios()).toEqual([]); expect(said()).toContain("Engagement rate 3%");
  });
  test("beside an ad in a comparison, the days stay for the ad and don't drop the post's numbers", async () => {
    data["origins.of"] = post(); data["origins.of r2"] = post({ account: "55", item: "9001" });
    await show("socialPost", { sides: [{ uuid: "r1", name: "Original", subject: "" }, { uuid: "r2", name: "Option A", subject: "" }] });
    expect(radios()).toHaveLength(4); await click("button", "Get from Meta"); await click("radio", "7 days"); expect(said()).toContain("Engagement rate 3%");
  });
});

describe("nothing shows", () => {
  const none = async (type?: SubjectType) => { await show(type); expect(document.getElementById("root")!.innerHTML).toBe(""); await clear(); };
  test("without an origin or an account this person can use, for a type no account knows, or for a Viewer", async () => {
    data["origins.of"] = null; data["connections.list"] = []; await none();
    data["origins.of"] = from({ usable: false, connection: "", account: "", item: "" }); await none();
    data["connections.list"] = [connection({ provider: "gmail", mine: false })]; await none("coldEmail");
    data["origins.of"] = undefined; await none();
    data["origins.of"] = from(); await none("profile"); await none("website"); await none("newsletter");
    role = "viewer"; await none();
  });
});

test("when the only connection has ended, that is said, with no button", async () => {
  data["origins.of"] = from({ usable: false, connection: "", account: "", item: "" }); data["connections.list"] = [connection({ ended: { at: 1, why: "expired" } })];
  await show(); expect(said()).toContain("Your Google Ads connection has ended."); expect(all("button")).toHaveLength(0);
});

describe("counting replies in Gmail", () => {
  const tick = async (ms: number) => await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const pages = [{ sent: 50, replied: 4, bounced: 1, next: "50.a" }, { sent: 48, replied: 3, bounced: 2, next: "100.b" }, { sent: 22, replied: 2, bounced: 1 }];
  let n = 0;
  // Counts share one pace, so each test starts an hour after the last.
  let clock = Date.UTC(2026, 11, 22, 12);
  beforeEach(() => { vi.useFakeTimers({ now: (clock += 3_600_000) }); n = 0; data["connections.list"] = [connection({ provider: "gmail" })]; data["origins.of"] = null; answers["gmail.replies"] = () => pages[n++]; });
  test("page by page, 20 seconds apart, then one rate over all of them", async () => {
    await show("coldEmail"); await click("button", "Count replies in Gmail"); await tick(0);
    expect(asked).toEqual([{ fn: "gmail.replies", args: { team: "t1", id: "c1", subject: "Quick question", days: 30 } }]);
    expect(said()).toContain("Looked at 50 emails, 300 at most. Gmail allows a few hundred a minute."); expect(all("meter")[0]!.getAttribute("aria-valuenow")).toBe("17");
    await tick(19_000); expect(asked).toHaveLength(1);
    await tick(1_000); expect(asked).toHaveLength(2); expect(asked[1]!.args).toMatchObject({ page: "50.a" });
    expect(said()).not.toContain("Reply rate");
    await tick(20_000); expect(asked).toHaveLength(3);
    expect(said()).toMatch(/Reply rate 7\.8%/); expect(said()).toContain("9 of 116 emails that arrived, 4 bounced, 30 days to December 22"); expect(said()).toContain("Only emails with exactly this subject are counted, 300 at most.");
    await click("button", /^Add/);
    expect(asked.at(-1)).toMatchObject({ fn: "outcomes.add", args: { measure: "replyRate", value: 7.8, source: "gmail", note: "From Gmail: 9 of 116 emails that arrived, 4 bounced, 30 days to Dec 22" } });
  });
  test("Stop asks nothing more and proposes nothing; starting again keeps the pace", async () => {
    await show("coldEmail"); await click("button", "Count replies in Gmail"); await tick(5_000); await click("button", "Stop"); await tick(60_000);
    expect(asked).toHaveLength(1); expect(said()).not.toContain("Reply rate"); expect(all("meter")).toHaveLength(0);
    n = 0; await click("button", "Count replies in Gmail"); await tick(0); expect(asked).toHaveLength(2);
    await click("button", "Stop"); await click("button", "Count replies in Gmail"); await tick(10_000); expect(asked).toHaveLength(2);
    await tick(10_000); expect(asked).toHaveLength(3); expect(asked[2]!.args).not.toHaveProperty("page");
  });
  test("so does choosing other days, also when the first are chosen again", async () => {
    await show("coldEmail"); await click("button", "Count replies in Gmail"); await tick(0); await click("radio", "7 days"); await click("radio", "30 days"); await tick(60_000);
    expect(asked).toHaveLength(1); expect(find("button", "Count replies in Gmail")).toBeDefined();
  });
  test("leaving the report stops it", async () => {
    await show("coldEmail"); await click("button", "Count replies in Gmail"); await tick(0); await clear(); await tick(60_000);
    expect(asked).toHaveLength(1);
  });
  test("a page that fails keeps the count, and trying again goes on from there", async () => {
    let bad = true; answers["gmail.replies"] = () => { if (n === 1 && bad) { bad = false; throw new Problem("slow_down", "That account has answered too many requests for now. Try again in a few minutes."); } return pages[n++]; };
    await show("coldEmail"); await click("button", "Count replies in Gmail"); await tick(20_000);
    expect(said()).toContain("too many requests"); await click("button", "Try again"); await tick(40_000);
    expect(said()).toContain("9 of 116 emails that arrived");
  });
  test("no such email is said, and too few give no rate", async () => {
    answers["gmail.replies"] = () => ({ sent: 0, replied: 0, bounced: 0 });
    await show("coldEmail"); await click("button", "Count replies in Gmail"); await tick(0);
    expect(said()).toContain("No email with this subject line was sent from this mailbox in these days."); expect(find("button", /^Add/)).toBeUndefined();
    await tick(20_000); answers["gmail.replies"] = () => ({ sent: 12, replied: 1, bounced: 0 }); await click("button", "Count replies in Gmail"); await tick(0);
    expect(said()).toMatch(/Reply rate –.*1 of 12 emails that arrived.*Too few to give a rate/); expect(find("button", /^Add/)).toBeUndefined();
    await tick(20_000); answers["gmail.replies"] = () => ({ sent: 3, replied: 0, bounced: 3 }); await click("button", "Count replies in Gmail"); await tick(0);
    expect(said()).toContain("All 3 emails bounced, so there is no reply rate.");
  });
});
