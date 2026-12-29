// @vitest-environment happy-dom
// The business brief on screen: saved part by part, drafted from the website, and chosen in New review. Nothing is asked of a server.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { q: "", pushed: [] as string[] }, blank = () => ({ brief: {} as Any, updatedAt: null, by: null, drafting: false, drafted: false, website: true });
const db = { role: "member", row: blank() as Any | null, calls: [] as [string, Any][], refuse: null as string | null, hold: null as Promise<void> | null, gate: null as null | (() => Promise<void>), leaving: false };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => "/app/critics/projects/shop.example", useSearchParams: () => new URLSearchParams(nav.q) }));
vi.mock("@/lib/call", async (original) => {
  const real = await original<Any>(), answers: Record<string, (a: Any) => unknown> = { "briefs.get": () => db.row, "briefs.draft": () => ({ cost: 0.08 }), "reviews.list": () => ({ more: false, reviews: [] }), "critics.cost": () => 0.4, "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 1e7, held: 0 }), "teams.get": () => ({ pays: "credit" }) };
  return { ...real, useData: (fn: string, a: Any | null) => ({ data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }), refresh: () => {}, call: async (fn: string, a: Any, _s?: unknown, leaving?: boolean) => { db.calls.push([fn, a]); if (leaving) db.leaving = true; if (db.gate) await db.gate(); if (db.hold) await db.hold; if (db.refuse) throw new real.Problem("invalid", db.refuse); return fn === "critics.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: ["critics"] }] } }) }));
const { BriefTab } = await import("./brief"), { ReviewsOf } = await import("./critics"), { NewReview, reviewDraft, blankReview } = await import("./critics-new");
const tab = () => <BriefTab host="shop.example" />, box = (label: string) => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
const type = (label: string, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(label), value); box(label).dispatchEvent(new Event("input", { bubbles: true })); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }), sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a);
const link = (name: RegExp) => [...document.querySelectorAll("a")].find((a) => name.test(a.textContent ?? ""));
const from = (text: string) => ({ url: "https://shop.example/about", quote: text });
beforeEach(() => { vi.useFakeTimers(); Object.assign(db, { role: "member", row: blank(), calls: [], refuse: null, hold: null, gate: null, leaving: false }); Object.assign(nav, { q: "", pushed: [] }); reviewDraft.now = blankReview(); localStorage.clear(); });
afterEach(async () => { await clear(); vi.useRealTimers(); });

describe("what customers said", () => {
  test("waits beside a part with the way to where it came from, and is added or ignored", async () => {
    db.row = { ...blank(), brief: { objections: { text: "Too dear", by: "person", heard: [{ text: "They ask about rain", quote: "Is it waterproof?", work: "w1" }] } } }; await draw(tab()); expect(said()).toContain("Customers say: They ask about rain"); expect(link(/a reading/)!.getAttribute("href")).toBe("/app/voice/results/w1");
    await click("button", "Add this"); await click("button", "Ignore"); expect(sent("briefs.settleHeard").map((a) => [a.part, a.text, a.use])).toEqual([["objections", "They ask about rain", true], ["objections", "They ask about rain", false]]);
  });
  test("a viewer reads it and changes nothing", async () => { db.role = "viewer"; db.row = { ...blank(), brief: { why: { text: "", by: "site", heard: [{ text: "Warm", quote: "Warm", work: "w1" }] } } }; await draw(tab()); expect(said()).toContain("Customers say: Warm"); expect(find("button", "Add this")).toBeUndefined(); });
});
describe("filling it in", () => {
  test("each part saves by itself a moment after the last letter, once, and says so", async () => {
    await draw(tab()); await type("What you sell", "Rin"); await wait(300); await type("What you sell", "Rings"); expect(db.calls).toEqual([]);
    await wait(1000); expect(sent("briefs.type")).toEqual([{ team: "t1", host: "shop.example", part: "sells", text: "Rings" }]); expect(said()).toContain("Saved"); await wait(3000); expect(sent("briefs.type")).toHaveLength(1);
  });
  test("leaving a box saves it at once, and so does leaving the page", async () => {
    await draw(tab()); await type("What you sell", "Rings"); await act(async () => { box("What you sell").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); }); expect(sent("briefs.type")).toHaveLength(1);
    await type("Main goal", "Buy"); await clear(); expect(sent("briefs.type").map((a) => a.part)).toEqual(["sells", "goal"]);
  });
  test("words that couldn't be saved stay, with another try", async () => {
    db.refuse = "climbOS couldn’t be reached."; await draw(tab()); await type("What you sell", "Rings"); await wait(1000); expect(said()).toContain("climbOS couldn’t be reached."); expect(box("What you sell").value).toBe("Rings");
    db.refuse = null; await click("button", "Try again"); expect(sent("briefs.type")).toHaveLength(2); expect(said()).not.toContain("couldn’t be reached");
  });
  test("too many letters are said and not sent", async () => { await draw(tab()); await type("What you sell", "a".repeat(601)); await wait(1000); expect(sent("briefs.type")).toEqual([]); expect(said()).toContain("Keep it to 600 letters"); expect(box("What you sell").value).toHaveLength(601); });
  test("what somebody else saved shows, unless this box is being typed in", async () => {
    await draw(tab()); await type("What you sell", "Mine"); db.row = { ...blank(), brief: { sells: { text: "Theirs", by: "person" }, goal: { text: "Buy", by: "person" } } }; await draw(tab()); expect([box("What you sell").value, box("Main goal").value]).toEqual(["Mine", "Buy"]);
  });
  test("a space at the end stays under the cursor when what was saved comes back without it", async () => {
    await draw(tab()); await type("What you sell", "Rings and "); await wait(1000); db.row = { ...blank(), brief: { sells: { text: "Rings and", by: "person" } } }; await draw(tab()); expect(box("What you sell").value).toBe("Rings and ");
  });
  test("one save at a time: what was typed meanwhile goes after it, and the newest words win", async () => {
    const go: (() => void)[] = []; db.hold = null; db.gate = () => new Promise<void>((r) => { go.push(r); }); await draw(tab()); await type("What you sell", "Rin"); await wait(1000); await type("What you sell", "Rings"); await wait(1000); await type("What you sell", "Rings and charms"); await wait(1000);
    expect(sent("briefs.type").map((a) => a.text)).toEqual(["Rin"]); await act(async () => { go[0]!(); }); expect(sent("briefs.type").map((a) => a.text)).toEqual(["Rin", "Rings and charms"]); await act(async () => { go[1]!(); }); await wait(1000); expect(sent("briefs.type")).toHaveLength(2); expect(said()).toContain("Saved");
  });
  test("an older answer that comes back late never replaces newer words", async () => {
    const row = (text: string) => ({ ...blank(), brief: { sells: { text, by: "person" } } }); await draw(tab()); await type("What you sell", "Rings"); await wait(1000); await type("What you sell", "Rings and charms"); await wait(1000);
    db.row = row("Rings"); await draw(tab()); expect(box("What you sell").value).toBe("Rings and charms"); db.row = row("Rings and charms"); await draw(tab()); await wait(6000); expect(box("What you sell").value).toBe("Rings and charms");
    db.row = row("Theirs"); await draw(tab()); await wait(6000); expect(box("What you sell").value).toBe("Theirs");
  });
  test("after a save that failed, what comes in from elsewhere doesn't take the words away", async () => {
    db.refuse = "No."; await draw(tab()); await type("What you sell", "Rings"); await wait(1000); db.row = { ...blank(), brief: { sells: { text: "Theirs", by: "person" } } }; await draw(tab()); await wait(6000); expect(box("What you sell").value).toBe("Rings"); db.refuse = null; await click("button", "Try again"); expect(sent("briefs.type").at(-1)!.text).toBe("Rings");
  });
  test("closing the tab sends what isn't saved yet, so that it outlives the page", async () => {
    await draw(tab()); await type("What you sell", "Rings"); await act(async () => { window.dispatchEvent(new Event("pagehide")); }); expect(sent("briefs.type")).toHaveLength(1); expect(db.leaving).toBe(true);
  });
  test("a viewer reads it and can change nothing", async () => { db.role = "viewer"; db.row = { ...blank(), brief: { sells: { text: "Rings", by: "person" } } }; await draw(tab()); expect(document.querySelectorAll("textarea")).toHaveLength(0); expect(said()).toContain("Rings"); expect(find("button", /Draft/)).toBeFalsy(); });
});

describe("the draft", () => {
  test("shows its cost, is asked for once, and says what is happening", async () => {
    let done = () => {}; db.hold = new Promise((r) => { done = r; }); await draw(tab()); expect(said()).toContain("8 credits"); await click("button", "Draft from website"); expect(sent("briefs.draft")).toEqual([{ team: "t1", host: "shop.example", go: true }]);
    expect(said()).toContain("Reading up to five pages"); expect(document.querySelector("[role=status] .slide")).toBeTruthy(); await act(async () => { done(); });
  });
  test("says that a colleague's is on its way", async () => { db.row = { ...blank(), drafting: true }; await draw(tab()); expect(said()).toContain("Reading up to five pages"); expect(find("button", /Draft from website/)?.hasAttribute("disabled")).toBe(true); });
  test("names the page of each line and what the website doesn't say, and only after one", async () => {
    await draw(tab()); expect(said()).not.toContain("Not found on your website"); db.row = { ...blank(), drafted: true, brief: { sells: { text: "Bracelets", by: "site", from: from("Bracelets") }, goal: { text: "", by: "person" } } }; await draw(tab());
    const a = link(/shop\.example\/about/)! as HTMLAnchorElement; expect(a.href).toBe("https://shop.example/about"); expect(said().match(/Not found on your website/g)).toHaveLength(8); expect(find("button", "Update from website")).toBeTruthy();
  });
  test("beside a line of one's own is used or ignored", async () => {
    db.row = { ...blank(), drafted: true, brief: { sells: { text: "Charms", by: "person", suggested: { text: "Bracelets", from: from("Bracelets") } } } }; await draw(tab()); expect(said()).toContain("Your website says"); await click("button", "Use this"); await click("button", "Ignore");
    expect(sent("briefs.settle").map((a) => [a.part, a.use])).toEqual([["sells", true], ["sells", false]]);
  });
  test("isn't offered to a project without a website", async () => { db.row = { ...blank(), website: false }; await draw(tab()); expect(find("button", /Draft|Update/)).toBeFalsy(); expect(box("What you sell")).toBeTruthy(); });
});

describe("where it is met", () => {
  test("it is a tab of the project, and its address opens it", async () => { nav.q = "tab=brief"; await draw(<ReviewsOf host="shop.example" />); expect(box("What you sell")).toBeTruthy(); nav.q = ""; await draw(<ReviewsOf host="shop.example" />); expect(box("What you sell")).toBeFalsy(); expect(find("button", "Business brief")).toBeTruthy(); });
  test("New review uses it and says so, and can leave it out", async () => {
    db.row = { ...blank(), brief: { sells: { text: "Rings", by: "person" } } }; reviewDraft.now = { ...blankReview(), url: "www.shop.example/sale" }; nav.q = "step=1"; await draw(<NewReview />); await wait(1000);
    const s = find("switch", /business brief of shop\.example/i)!; expect(s.getAttribute("aria-checked")).toBe("true"); await act(async () => { s.click(); }); nav.q = "step=3"; await draw(<NewReview />); await click("button", /Start review/); expect(sent("critics.start")[0]).toMatchObject({ brief: false });
  });
  test("New review leads to an empty one, and says nothing without a project", async () => { reviewDraft.now = { ...blankReview(), url: "shop.example" }; nav.q = "step=1"; await draw(<NewReview />); await wait(1000); expect((link(/Add a business brief/)! as HTMLAnchorElement).getAttribute("href")).toBe("/app/critics/projects/shop.example?tab=brief"); reviewDraft.now = { ...blankReview(), kind: "text", text: "Hi" }; await clear(); await draw(<NewReview />); expect(said()).not.toMatch(/business brief/i); });
});
test("a project with only a brief stands after those with reviews, once", async () => {
  const { projectsIn } = await import("./critics-list"), r = (host: string | null) => ({ host, project: null }) as never;
  expect(projectsIn([r("a.example"), r(null), r("a.example")], [{ host: "b.example", name: "b.example" }, { host: "a.example", name: "a.example" }])).toEqual([{ host: "a.example", name: "a.example", count: 2 }, { host: "b.example", name: "b.example", count: 0 }]);
});
