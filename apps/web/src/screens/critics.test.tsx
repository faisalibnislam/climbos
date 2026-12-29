// @vitest-environment happy-dom
// Marketing critics on screen: the switcher, the form with its three steps, a review at work, stopped and done, and the lists. Nothing is asked of a server.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { path: "/app/critics", q: "", pushed: [] as string[] }, db = { tools: ["critics"], role: "member", review: null as Any | null, list: [] as Any[], calls: [] as [string, Any][], refuse: null as string | null };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.q) }));
vi.mock("@/lib/call", async (original) => {
  const real = await original<Any>(), answers: Record<string, (a: Any) => unknown> = {
    "reviews.get": () => db.review, "reviews.list": () => ({ more: false, reviews: db.list }), "critics.cost": (a) => ({ likely: a.seats / 10, most: a.seats / 8 }), "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }), "comments.inbox": () => [], "briefs.get": () => null, "briefs.list": () => [],
  };
  return { ...real, useData: (fn: string, a: Any | null) => ({ data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }), refresh: () => {}, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (db.refuse) throw new real.Problem("invalid", db.refuse); return fn === "critics.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: db.tools }] } }) }));
const { ToolSwitch } = await import("./tool-switch"), { CriticsHome, Reviews, CriticsWho, ReviewsOf } = await import("./critics"), { NewReview, reviewDraft, blankReview } = await import("./critics-new"), { ReviewPage } = await import("./critics-review");
const TEXT = "Warm jackets for walkers. From $89.", point = (x: Any = {}) => ({ kind: "change", title: "Say who it is for", why: "Nobody can tell.", do: "Name walkers.", quote: "Warm jackets for walkers", screen: "", ...x });
const review = (x: Any = {}) => ({ uuid: "r1", title: "Spring ad", kind: "text", host: null, project: null, createdAt: 1, status: "done", error: null, by: "Ann", share: null, mayDelete: true, points: null, marks: {}, useful: {}, own: [], questions: [], replies: [], follows: null, before: null, compared: null, left: [], more: null, seats: ["copy", "offer", "brand"], ask: JSON.stringify({ kind: "text", form: "ad", text: TEXT, about: "We sell jackets" }), material: JSON.stringify({ title: "", text: TEXT, shots: [] }), shots: [],
  takes: ["copy", "offer", "brand"].map((critic) => ({ critic, body: JSON.stringify({ critic, verdict: `What ${critic} thinks.`, first: `First of ${critic}.`, points: [point(), point({ kind: "keep", title: `Kept by ${critic}` })] }) })),
  advice: JSON.stringify({ do_first: "Name the reader in the first line", why: "Three of them say so.", rests_on: ["offer 1"], next: ["Show the price"], disagreements: [{ topic: "When to show the price", first: { critic: "offer", says: "Right away" }, second: { critic: "brand", says: "After the story" }, settles: "Show both to five customers" }], agree: [{ what: "The reader is missing", critics: ["copy", "offer"] }], watch: "Keep the returns line" }), ...x });
const row = (x: Any = {}) => ({ uuid: "r1", title: "Spring ad", kind: "text", host: null, project: null, status: "done", seats: ["copy", "offer"], answered: 2, first: "Name the reader", by: "Ann", createdAt: 1, mayDelete: true, ...x });
const area = async (label: string, value: string) => { const e = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
/** Enter, and then the page as Next draws it for the address the form went to. */
const submit = async () => { await act(async () => { document.querySelector("form")!.requestSubmit(); }); nav.q = location.search.slice(1); await draw(<NewReview />); };
beforeEach(() => { Object.assign(nav, { path: "/app/critics", q: "", pushed: [] }); Object.assign(db, { tools: ["critics"], role: "member", review: review(), list: [], calls: [], refuse: null }); localStorage.clear(); reviewDraft.now = blankReview(); history.replaceState(null, "", "/app/critics/new"); });
afterEach(clear);

describe("the switcher", () => {
  test("isn't there for a team with visitor tests alone", async () => { db.tools = []; await draw(<ToolSwitch tool="visitors" />); expect(document.querySelectorAll("button")).toHaveLength(0); });
  test("names the tool that is on, and says it can be changed", async () => { await draw(<ToolSwitch tool="critics" />); expect(find("button", /Marketing critics/)!.getAttribute("aria-label")).toBe("Tool: Marketing critics. Change tool"); });
  test("leads to where the other tool was left", async () => {
    localStorage.setItem("climbos.tool.visitors.t1", "/app/projects/a.b"); await draw(<ToolSwitch tool="critics" />); await act(async () => { find("button", /Marketing critics/)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); find("button", /Marketing critics/)!.click(); });
    const items = all("menuitem"); expect(items.map((e) => e.textContent)).toEqual([expect.stringContaining("Simulated people try your work"), expect.stringContaining("Specialists review your marketing")]);
    await act(async () => { items[0]!.click(); }); expect(nav.pushed).toEqual(["/app/projects/a.b"]);
  });
});

describe("a new review", () => {
  test("a pasted ad gets four critics that fit it, one likely to disagree, and starts with what was typed", async () => {
    await draw(<NewReview />); await click("radio", /Pasted text/); await click("radio", /^Ad$/); await area("Text to review", TEXT); await area("Background", "We sell jackets"); await submit();
    expect(all("checkbox").filter((e) => e.getAttribute("aria-checked") === "true").map((e) => e.getAttribute("aria-label"))).toEqual(["Tess Moreau, Copy", "Kenji Watari, Brand", "Viktor Dragan, Direct response", "Arjun Nair, Social attention"]); expect(said()).toContain("Likely to disagree");
    await submit(); expect(said()).toContain("about 40 credits"); await click("button", "Start review");
    const [fn, sent] = db.calls.find(([f]) => f === "critics.start")!; expect(fn).toBe("critics.start"); expect(sent).toMatchObject({ team: "t1", ask: { kind: "text", form: "ad", text: TEXT, about: "We sell jackets" }, seats: ["response", "copy", "attention", "brand"] });
    expect(nav.pushed).toEqual([`/app/critics/reviews/${sent.uuid}`]);
  });
  test("without an address it says what is missing and stays", async () => { await draw(<NewReview />); await submit(); expect(said()).toContain("Type the page’s address"); expect(all("checkbox")).toHaveLength(0); });
  test("critics can be swapped, two to six of them", async () => {
    reviewDraft.now = { ...blankReview(), kind: "question", question: "Should we drop the price?" }; nav.q = "step=2"; await draw(<NewReview />);
    for (const n of ["Owen Adeyemi, Offer and price", "Mara Lindqvist, Positioning", "Rosa Delgado, Trust"]) await click("checkbox", n);
    expect(said()).toContain("Choose at least 2 critics"); await click("button", "Use the suggested four"); expect(said()).not.toContain("Choose at least 2 critics");
    for (const n of ["Tess Moreau, Copy", "Kenji Watari, Brand"]) await click("checkbox", n); expect(find("checkbox", "Viktor Dragan, Direct response")!.getAttribute("aria-disabled")).toBe("true"); expect(said()).toContain("Six is the most");
  });
  test("a refusal is shown, and pressing again asks with the same number", async () => {
    reviewDraft.now = { ...blankReview(), kind: "question", question: "Should we drop the price?" }; nav.q = "step=3"; db.refuse = "That didn’t work."; await draw(<NewReview />); await click("button", "Start review"); expect(said()).toContain("That didn’t work."); db.refuse = null; await click("button", "Start review");
    const ids = db.calls.filter(([f]) => f === "critics.start").map(([, a]) => a.uuid); expect(ids[0]).toBe(ids[1]);
  });
  test("a viewer is told who can", async () => { db.role = "viewer"; await draw(<NewReview />); expect(said()).toContain("Ask a member"); expect(document.querySelector("form")).toBeNull(); });
});

describe("a review", () => {
  test("at work it says who has answered, with a bar and without a result", async () => {
    db.review = review({ status: "working", advice: null, takes: review().takes.slice(0, 1) }); await draw(<ReviewPage id="r1" />);
    expect(document.querySelector("[role=meter]")!.getAttribute("aria-valuenow")).toBe("25"); expect(said()).toContain("1 of 3 critics have answered"); expect([...document.querySelectorAll("li")].map((e) => /Done$/.test(e.textContent!))).toEqual([true, false, false]); expect(said()).not.toContain("Do this first");
  });
  test("a page is read first, and it says so", async () => { db.review = review({ kind: "page", ask: JSON.stringify({ kind: "page", url: "https://a.example/" }), status: "working", material: null, advice: null, takes: [] }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Opening the page on a computer and a phone"); });
  test("done, it opens with what to do, then the disagreement, then each critic", async () => {
    await draw(<ReviewPage id="r1" />); const t = said(), at = ["Do this first", "Name the reader in the first line", "Show the price", "Where they disagree", "Right away", "What would settle it", "What they agree on", "Watch out for", "What each critic said"].map((x) => t.indexOf(x)); expect(at).toEqual([...at].sort((a, b) => a - b)); expect(at[0]).toBeGreaterThan(-1); expect(t).toContain("simulated specialists");
  });
  test("the advice leads to the point it rests on", async () => { await draw(<ReviewPage id="r1" />); expect(said()).toContain("What copy thinks."); await click("button", "Owen Adeyemi, Offer and price, point 1"); expect(said()).toContain("What offer thinks."); });
  test("two points of one critic behind the advice are one way there, not two alike", async () => { const a = JSON.parse(review().advice); db.review = review({ advice: JSON.stringify({ ...a, rests_on: ["offer 1", "offer 2", "copy 1"] }) }); await draw(<ReviewPage id="r1" />); expect(all("button").map((b) => b.textContent).filter((x) => x?.startsWith("From "))).toEqual(["From Owen Adeyemi", "From Tess Moreau"]); });
  test("a review without a disagreement says so", async () => { const a = JSON.parse(review().advice); db.review = review({ advice: JSON.stringify({ ...a, disagreements: [] }) }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Nobody wanted something the others spoke against"); });
  test("stopped, it says why, tries again or finishes with those who answered", async () => {
    db.review = review({ status: "stopped", error: "Claude is busy.", advice: null, takes: review().takes.slice(0, 2) }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Claude is busy."); expect(said()).toContain("What the critics have said is kept");
    await click("button", "Try again"); await click("button", "Finish with these 2"); expect(db.calls.filter(([f]) => f === "critics.again").map(([, a]) => a.without)).toEqual([undefined, true]);
  });
  test("with one answer there is nothing to finish with", async () => { db.review = review({ status: "stopped", error: "x", advice: null, takes: review().takes.slice(0, 1) }); await draw(<ReviewPage id="r1" />); expect(find("button", /Finish with/)).toBeUndefined(); });
  test("Review again fills in the form with the same thing and the same critics", async () => { await draw(<ReviewPage id="r1" />); await click("button", "Review again"); expect(reviewDraft.now).toMatchObject({ kind: "text", form: "ad", text: TEXT, about: "We sell jackets", seats: ["copy", "offer", "brand"] }); expect(nav.pushed).toEqual(["/app/critics/new"]); });
});

describe("the lists", () => {
  test("the first time, Home says what the tool does and leads to the form", async () => { await draw(<CriticsHome />); expect(said()).toContain("New review"); expect(said()).toMatch(/specialists/i); });
  test("a review is a row with what to do first, and one at work says how far it is", async () => { db.list = [row(), row({ uuid: "r2", title: "Home page", status: "working", first: null, answered: 1 })]; await draw(<Reviews />); expect(said()).toContain("Name the reader"); expect(said()).toContain("1 of 2 critics have answered"); });
  test("a project shows its own reviews alone", async () => { db.list = [row({ host: "a.b", project: "a.b" }), row({ uuid: "r2", title: "Other", host: "c.d", project: "c.d" })]; await draw(<ReviewsOf host="a.b" />); expect(said()).toContain("Spring ad"); expect(said()).not.toContain("Other"); });
  test("the critics are introduced, all eight, and nobody famous is among them", async () => { await draw(<CriticsWho />); expect(document.querySelectorAll("article")).toHaveLength(8); expect(said()).toMatch(/simulated specialists/i); });
});

describe("what a review of the screens found", () => {
  test("whoever is likely to disagree is said to a screen reader too", async () => {
    reviewDraft.now = { ...blankReview(), kind: "text", form: "ad", text: TEXT }; nav.q = "step=2"; await draw(<NewReview />);
    const brand = find("checkbox", "Kenji Watari, Brand")!, about = brand.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent).join(" "); expect(about).toContain("Likely to disagree");
  });
  test("a link to a critic's point takes the keyboard there", async () => {
    vi.useFakeTimers(); try { await draw(<ReviewPage id="r1" />); await click("button", /Offer and price/); await act(async () => { await vi.advanceTimersByTimeAsync(100); }); expect(document.activeElement?.id).toBe("point-offer-1"); } finally { vi.useRealTimers(); }
  });
  test("sharing says what the critics were told besides, which the link leaves out", async () => {
    const share = async (more: Any) => { db.review = review({ ask: JSON.stringify({ kind: "text", form: "ad", text: TEXT, ...more }) }); await clear(); await draw(<ReviewPage id="r1" />); await click("button", "Share"); return said(); };
    expect(await share({})).not.toContain("may mention"); expect(await share({ about: "We sell" })).toContain("Your background isn’t shown, but the critics read it and may mention what it says."); expect(await share({ about: "We sell", brief: "What you sell: Jackets" })).toContain("Your background and your business brief aren’t shown, but the critics read them and may mention what they say.");
  });
  test("a project's reviews and brief can be deleted together, after asking", async () => {
    db.list = [row({ host: "shop.example" })]; await draw(<ReviewsOf host="shop.example" />); await act(async () => { find("button", /^More/)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); find("button", /^More/)!.click(); }); await click("menuitem", /Delete/);
    expect(said()).toContain("Its visitor tests stay."); await click("button", "Delete"); expect(db.calls).toContainEqual(["reviews.removeSite", { team: "t1", host: "shop.example" }]); expect(nav.pushed).toEqual(["/app/critics/reviews"]);
  });
});
