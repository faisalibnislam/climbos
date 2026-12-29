// @vitest-environment happy-dom
// Marketing critics once a review is done, on screen: marks and notes, what is still to do, the review before beside this one, and what goes on to Copy desk. Nothing is asked of a server.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said, type } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { q: "", pushed: [] as string[] }, db = { tools: ["critics"], role: "member", review: null as Any | null, todo: null as Any | null, list: [] as Any[], calls: [] as [string, Any][], asked: [] as [string, Any][], refuse: null as string | null, talk: null as Any | null, own: [] as Any[] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); } }), usePathname: () => "/app/critics", useSearchParams: () => new URLSearchParams(nav.q) }));
vi.mock("@/lib/call", async (original) => {
  const real = await original<Any>(), answers: Record<string, (a: Any) => unknown> = { "reviews.get": () => db.review, "reviews.list": () => ({ more: false, reviews: db.list }), "reviews.todo": () => db.todo, "critics.cost": (a) => (a.follows ? { likely: 0.5, most: 0.7 } : { likely: 0.4, most: 0.6 }), "critics.askCost": () => 0.03, "comments.of": () => db.talk, "ownCritics.list": () => db.own, "admin.critics": () => [{ critic: "copy", given: 20, done: 5, later: 1, no: 2, up: 1200, down: 3 }, { critic: "own", given: 0, done: 0, later: 0, no: 0, up: 0, down: 0 }], "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit" }) };
  return { ...real, useData: (fn: string, a: Any | null) => { if (a) db.asked.push([fn, a]); return { data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }; }, refresh: () => {}, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (db.refuse) throw new real.Problem("invalid", db.refuse); return fn === "critics.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: db.tools }] } }) }));
vi.mock("@/lib/tools", async (original) => { const real = await original<Any>(), copy = { id: "copy", name: "Copy desk", note: "", icon: "pen", home: "/app/copy", start: { title: "", href: "" }, rows: [] }; return { ...real, toolsOf: (open: string[] = []) => [...real.toolsOf(open), ...(open.includes("copy") ? [copy] : [])] }; });
const { CriticsHome, CriticsWho, Reviews } = await import("./critics"), { NewReview, reviewDraft, blankReview } = await import("./critics-new"), { ReviewPage } = await import("./critics-review"), { TodoPage } = await import("./critics-todo"), { AdminCritics } = await import("./admin-critics"), { blankCopy, copyDraft } = await import("@/lib/copy-draft");
const TEXT = "Warm jackets for walkers. From $89.", point = (x: Any = {}) => ({ kind: "change", title: "Say who it is for", why: "Nobody can tell.", do: "Name walkers.", quote: "Warm jackets for walkers", screen: "", effort: "day", ...x });
const review = (x: Any = {}) => ({ uuid: "r1", title: "Spring ad", kind: "text", host: "~abcdefghijkl", project: "Spring", createdAt: 1, status: "done", error: null, by: "Ann", share: null, mayDelete: true, points: null, marks: {}, useful: {}, own: [], questions: [], replies: [], follows: null, before: null, compared: null, left: [], more: null, seats: ["copy", "offer"], ask: JSON.stringify({ kind: "text", form: "ad", text: TEXT }), material: JSON.stringify({ title: "", text: TEXT, shots: [] }), shots: [],
  takes: ["copy", "offer"].map((critic) => ({ critic, body: JSON.stringify({ critic, verdict: `What ${critic} thinks.`, first: "f", points: [point({ title: `First of ${critic}` }), point({ title: `Second of ${critic}` }), point({ kind: "keep", title: `Kept by ${critic}`, effort: undefined })] }) })),
  advice: JSON.stringify({ do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements: [], agree: [], watch: "" }), ...x });
const pressed = (name: string) => find("button", name)!.getAttribute("aria-pressed"), sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a);
const write = async (label: string, value: string) => { const e = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
beforeEach(() => { Object.assign(nav, { q: "", pushed: [] }); Object.assign(db, { tools: ["critics"], role: "member", review: review(), todo: null, list: [], calls: [], asked: [], refuse: null, own: [], talk: { me: "u1", manages: false, people: [{ id: "u1", name: "Ann", picture: null }, { id: "u2", name: "Bob", picture: null }], threads: [] } }); reviewDraft.now = blankReview(); sessionStorage.clear(); });
afterEach(clear);

describe("marks", () => {
  test("each change can be settled, what stays can't, and the review says how far it is", async () => {
    db.review = review({ marks: { "copy 1": { as: "done", by: "Ann", at: 1 }, "offer 2": { as: "no", by: null, at: 1 } } }); await draw(<ReviewPage id="r1" />);
    expect(said()).toContain("1 of 4 done · 1 not for us"); expect(all("group").filter((g) => /^Settle/.test(g.getAttribute("aria-label")!)).map((g) => g.getAttribute("aria-label"))).toEqual(["Settle “First of copy”", "Settle “Second of copy”"]); expect(pressed("Done")).toBe("true"); expect(said()).toMatch(/Ann, .*1970/);
  });
  test("a press marks it, the same press opens it again, and a refusal is said", async () => {
    await draw(<ReviewPage id="r1" />); await click("button", "Later"); expect(sent("reviews.mark")).toEqual([{ team: "t1", uuid: "r1", critic: "copy", point: 1, as: "later" }]);
    db.review = review({ marks: { "copy 1": { as: "later", by: "Ann", at: 1 } } }); await clear(); await draw(<ReviewPage id="r1" />); await click("button", "Later"); expect(sent("reviews.mark").at(-1)).toMatchObject({ as: null }); db.refuse = "Not now."; await click("button", "Done"); expect(said()).toContain("Not now.");
  });
  test("a note is written beside a mark, saves by itself and says who sees it", async () => {
    vi.useFakeTimers(); try {
      db.review = review({ marks: { "copy 1": { as: "no", by: "Ann", at: 1 } } }); await draw(<ReviewPage id="r1" />); await click("button", "Add a note"); expect(said()).toContain("Your team sees it. Links and PDFs don’t."); await write("Note", "We like it"); await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); expect(sent("reviews.mark")).toEqual([{ team: "t1", uuid: "r1", critic: "copy", point: 1, as: "no", note: "We like it" }]);
      await write("Note", "x".repeat(501)); await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); expect(sent("reviews.mark")).toHaveLength(1); expect(said()).toContain("Keep the note to 500 letters");
    } finally { vi.useRealTimers(); }
  });
  test("a viewer reads marks and notes and can't change them", async () => { db.role = "viewer"; db.review = review({ marks: { "copy 1": { as: "done", note: "Live", by: "Ann", at: 1 } } }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Live"); expect(find("button", "Done")).toBeUndefined(); expect(find("button", "Change the note")).toBeUndefined(); });
  test("a change says how much work it is, as a guess", async () => { await draw(<ReviewPage id="r1" />); expect(said()).toContain("About a day’s work, their guess"); });
  test("a review from before all this looks as it did", async () => { const old = review(); for (const t of old.takes) t.body = t.body.replaceAll(',"effort":"day"', ""); db.review = old; await draw(<ReviewPage id="r1" />); expect(said()).not.toMatch(/guess|Since the last/); expect(said()).toContain("First of copy"); });
  test("a row in the list says how many are done, once any is settled", async () => { const row = (uuid: string, points: Any | null) => ({ uuid, title: uuid, kind: "text", host: null, project: null, status: "done", seats: ["copy", "offer"], answered: 2, first: "x", by: "Ann", createdAt: 1, mayDelete: true, points }); db.list = [row("a", { of: 4, done: 1, later: 0, no: 0 }), row("b", { of: 5, done: 0, later: 0, no: 0 }), row("c", null)]; await draw(<Reviews />); expect(said()).toContain("1 of 4 done"); expect(said()).not.toContain("0 of 5"); });
});

describe("still to do", () => {
  const project = (n: number, count: number, x: Any = {}) => ({ host: `p${n}.example`, name: `p${n}.example`, uuid: `r${n}`, title: "t", first: `Advice ${n}`, doneAt: 1, open: count, later: 0, own: [], points: Array.from({ length: count }, (_, k) => ({ critic: "copy", point: k + 1, title: `Point ${n}.${k + 1}`, effort: "hour", later: false })), ...x });
  beforeEach(() => { db.list = [{ uuid: "r1", title: "t", kind: "page", host: null, project: null, status: "done", seats: ["copy"], answered: 1, first: "x", by: null, createdAt: 1, mayDelete: true, points: null }]; });
  test("Home shows up to eight, by project, with the advice on top, and leads to the rest", async () => {
    db.todo = { open: 12, more: false, projects: [project(1, 5), project(2, 7)] }; await draw(<CriticsHome />); const t = said(); expect(t.indexOf("Advice 1")).toBeLessThan(t.indexOf("Point 1.1")); expect(t).toContain("Point 2.3"); expect(t).not.toContain("Point 2.4"); expect(document.querySelector('a[href="/app/critics/todo"]')!.textContent).toBe("All 12 points");
    expect(document.querySelector('a[href="/app/critics/reviews/r1?point=copy-2"]')).toBeTruthy(); expect(db.asked.find(([f]) => f === "reviews.todo")![1]).toEqual({ team: "t1", most: 8 }); await click("button", "Done: Point 1.1"); expect(sent("reviews.mark")[0]).toMatchObject({ uuid: "r1", critic: "copy", point: 1, as: "done" });
  });
  test("with nothing open Home stays as it was", async () => { db.todo = { open: 0, more: false, projects: [] }; await draw(<CriticsHome />); expect(said()).not.toContain("Still to do"); });
  test("the page of its own shows all of it, and apart what can wait", async () => { db.todo = { open: 9, more: false, projects: [project(1, 9, { later: 1, points: [...project(1, 9).points, { critic: "offer", point: 1, title: "Waits", effort: null, later: true }] })] }; await draw(<TodoPage />); const t = said(); expect(t).toContain("9 open points"); expect(t).toContain("Point 1.9"); expect(t.indexOf("For later")).toBeGreaterThan(t.indexOf("Point 1.9")); expect(t.indexOf("Waits")).toBeGreaterThan(t.indexOf("Point 1.9")); db.todo = { open: 0, more: false, projects: [] }; await clear(); await draw(<TodoPage />); expect(said()).toContain("Nothing is open"); });
  test("a link to a point opens its critic there", async () => { vi.useFakeTimers(); try { nav.q = "point=offer-2"; await draw(<ReviewPage id="r1" />); await act(async () => { await vi.advanceTimersByTimeAsync(100); }); expect(said()).toContain("What offer thinks."); expect(document.activeElement?.id).toBe("point-offer-2"); } finally { vi.useRealTimers(); } });
});

describe("a review after a review", () => {
  const compared = { uuid: "r0", title: "First look", date: 1, points: [{ ref: "copy 1", title: "Old headline", quote: "x", as: "done", now: "still", words: "From $89", same: "offer 1" }, { ref: "copy 2", title: "Button", quote: "", now: "fixed" }, { ref: "copy 3", title: "Photo", quote: "", now: "unclear" }], fresh: ["copy 2"] }, follows = { uuid: "r0", title: "First look", date: 1, closed: 2, there: true };
  test("Review again remembers this one, and the start says so", async () => {
    await draw(<ReviewPage id="r1" />); await click("button", "Review again"); expect(reviewDraft.now.follows).toEqual({ uuid: "r1", title: "Spring ad", date: 1, kind: "text" }); await clear(); nav.q = "step=3"; await draw(<NewReview />); expect(said()).toContain("Comes after"); expect(said()).toContain("about 50 credits"); await click("button", "Start review"); expect(sent("critics.start")[0]).toMatchObject({ follows: "r1" });
  });
  test("it can stand alone, and does when it is about another page", async () => {
    reviewDraft.now = { ...blankReview(), url: "www.shop.example/a/", follows: { uuid: "r1", title: "First", date: 1, kind: "page", url: "https://shop.example/a" } }; await draw(<NewReview />); expect(said()).toContain("You’ll see what was fixed"); await click("button", "Don’t compare"); expect(reviewDraft.now.follows).toBeNull(); expect(said()).not.toContain("You’ll see what was fixed");
    reviewDraft.now = { ...blankReview(), url: "shop.example/b", follows: { uuid: "r1", title: "First", date: 1, kind: "page", url: "https://shop.example/a" } }; nav.q = "step=3"; await clear(); await draw(<NewReview />); await click("button", "Start review"); expect(sent("critics.start")[0]).not.toHaveProperty("follows");
  });
  test("the result says what is still there, new, fixed and can't be told, and leads to the points", async () => {
    db.review = review({ compared: JSON.stringify(compared), follows }); await draw(<ReviewPage id="r1" />); const t = said(), at = ["Do this first", "Since the last review", "First look", "The critics were told that 2 points are Not for us. What had the same words, title or advice again was left out.", "Still there", "“From $89” You marked it Done.", "New", "Second of copy", "Fixed", "Can’t tell", "Photo", "Where they disagree"].map((x) => t.indexOf(x)); expect(at).toEqual([...at].sort((a, b) => a - b)); expect(at[0]).toBeGreaterThan(-1);
    expect(document.querySelector('a[href="/app/critics/reviews/r0"]')).toBeTruthy(); await click("button", "Old headline"); expect(said()).toContain("What offer thinks."); db.review = review({ compared: JSON.stringify(compared), follows: { ...follows, there: false } }); await clear(); await draw(<ReviewPage id="r1" />); expect(document.querySelector('a[href="/app/critics/reviews/r0"]')).toBeNull();
  });
  test("the advice is there while it is worked out, and when that stops it can be tried again", async () => {
    db.review = review({ follows, left: ["compared"], more: "working" }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Name the reader"); expect(said()).toContain("Looking at what became of the earlier points"); expect(find("button", "Try again")).toBeUndefined();
    db.review = review({ follows, left: ["compared"], more: "stopped", error: "Claude is busy." }); await clear(); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Claude is busy. The advice isn’t touched by it."); await click("button", "Try again"); expect(sent("critics.again")).toEqual([{ team: "t1", uuid: "r1" }]);
  });
  test("when nothing could be looked up it says why", async () => { db.review = review({ compared: JSON.stringify({ ...compared, points: compared.points.map((p) => ({ ...p, now: "unclear" })) }), follows }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("None of the earlier points could be looked up"); });
});

describe("new words", () => {
  test("only a team with Copy desk can pass a point on, with the text, what to achieve and the project", async () => {
    await draw(<ReviewPage id="r1" />); expect(find("button", /Copy desk/)).toBeUndefined(); db.tools = ["critics", "copy"]; await clear(); await draw(<ReviewPage id="r1" />); await click("button", "Write new words in Copy desk"); expect(nav.pushed).toEqual(["/app/copy/new"]);
    expect(copyDraft.team).toBe("t1"); expect(copyDraft.now).toMatchObject({ from: "text", text: TEXT, form: "ad", goal: "About “Warm jackets for walkers”: First of copy. Name walkers.", project: "~abcdefghijkl" });
  });
  test("a page goes along as its address, and a question has no words to work on", async () => {
    db.tools = ["critics", "copy"]; db.review = review({ kind: "page", ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }) }); await draw(<ReviewPage id="r1" />); await click("button", "Write new words in Copy desk"); expect(copyDraft.now).toMatchObject({ from: "page", url: "https://shop.example/", text: "" });
    db.review = review({ kind: "question", ask: JSON.stringify({ kind: "question", question: "Why?" }) }); await clear(); await draw(<ReviewPage id="r1" />); expect(find("button", /Copy desk/)).toBeUndefined();
  });
});

describe("two who disagree", () => {
  const advice = (x: Any = {}) => JSON.stringify({ do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements: [{ topic: "The price", first: { critic: "copy", says: "Late" }, second: { critic: "offer", says: "Early" }, settles: "Ask five" }], agree: [], watch: "", ...x });
  test("each answer stands under its side, and beside the advice it says who moved", async () => {
    db.review = review({ advice: advice(), replies: ['{"about":0,"critic":"copy","moved":true,"says":"Early, then."}', '{"about":0,"critic":"offer","moved":false,"says":"Still early."}'] }); await draw(<ReviewPage id="r1" />); const t = said(); expect(t).toContain("After this was written, Tess changed their mind about “The price”."); expect(t.indexOf("Late")).toBeLessThan(t.indexOf("Tess changed their mindEarly, then.")); expect(t).toContain("Owen stands by itStill early."); expect(t).not.toMatch(/\b(he|she|his|her)\b/i);
  });
  test("it says that they are at it, and when that stops it can be tried again, once on the page", async () => {
    db.review = review({ advice: advice(), left: ["reply:0:copy"], more: "working" }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("They are reading what the other said"); for (const left of [["reply:0:copy"], ["reply:0:copy", "compared"]]) { db.review = review({ advice: advice(), left, more: "stopped", error: "Claude is busy.", follows: { uuid: "r0", title: "x", date: 1, closed: 0, there: true } }); await clear(); await draw(<ReviewPage id="r1" />); expect(all("button").filter((b) => b.textContent === "Try again")).toHaveLength(1); }
  });
});

describe("asking a critic", () => {
  const asked = [{ id: "a", critic: "copy", point: 2, question: "What instead?", answer: "Say who.", by: "Bob", at: 1 }, { id: "b", critic: "offer", point: null, question: "And the price?", answer: "Keep it.", by: null, at: 1 }];
  test("what was asked of them stands below their answer, and the box says what one takes before the first", async () => {
    db.review = review({ questions: asked }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("What instead?"); expect(said()).toContain("about “Second of copy”"); expect(said()).not.toContain("And the price?"); await click("button", "Ask Tess more"); expect(said()).toContain("Takes about 3 credits."); await write("Question to Tess", "Shorter?"); await click("button", "Send question");
    expect(sent("critics.ask")).toEqual([{ team: "t1", uuid: "r1", id: expect.stringMatching(/^[0-9a-f-]{36}$/), critic: "copy", question: "Shorter?" }]);
  });
  test("a point can be asked about, and a failure keeps the words and the number", async () => {
    await draw(<ReviewPage id="r1" />); await click("button", "Ask Tess about “Second of copy”"); expect(said()).toContain("About “Second of copy”"); await write("Question to Tess", "Why?"); db.refuse = "Claude is busy."; await click("button", "Send question"); expect(said()).toContain("Claude is busy."); expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Question to Tess"]')!.value).toBe("Why?"); db.refuse = null; await click("button", "Send question"); const [a, b] = sent("critics.ask"); expect(a).toMatchObject({ point: 2 }); expect(b!.id).toBe(a!.id);
  });
  test("one on its way says so to everybody, a viewer reads and can't ask, and thirty are the end", async () => {
    db.role = "viewer"; db.review = review({ questions: [{ ...asked[0], answer: null }] }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Tess is answering"); expect(find("button", /^Ask/)).toBeUndefined(); db.role = "member"; db.review = review({ questions: Array.from({ length: 30 }, (_, n) => ({ ...asked[0], id: `${n}` })) }); await clear(); await draw(<ReviewPage id="r1" />); expect(find("button", "Ask Tess more")!.hasAttribute("disabled")).toBe(true); expect(said()).toContain("has had its 30 questions");
  });
});

describe("what the team says about a point", () => {
  test("Comment opens the panel for that point, and what is written goes to the review", async () => {
    await draw(<ReviewPage id="r1" />); await click("button", "Comment"); expect(find("button", "First of copy")).toBeTruthy(); expect(said()).not.toContain("Steps"); await write("Write a comment. Type @ to mention someone", "Can you?"); await click("button", "Send"); expect(sent("comments.start")[0]).toEqual({ team: "t1", uuid: "r1", review: true, anchor: { kind: "point", key: "copy 1" }, body: "Can you?", mentions: [] });
  });
  test("a link from the bell opens the thread and its point, also from somebody who left", async () => {
    vi.useFakeTimers(); try {
      db.talk!.threads = [{ id: "th1", anchor: { kind: "point", key: "offer 2" }, resolvedAt: null, resolvedBy: null, assignee: null, done: false, createdBy: "u9", createdAt: 1, updatedAt: 1, comments: [{ id: "c1", by: "u9", body: "Please look", mentions: [], createdAt: 1, editedAt: null, deleted: false }] }]; nav.q = "thread=th1"; await draw(<ReviewPage id="r1" />); await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(said()).toContain("Please look"); expect(said()).toContain("Someone who left"); expect(said()).toContain("What offer thinks."); expect(document.activeElement?.id).toBe("point-offer-2"); expect(sent("comments.read")).toEqual([{ team: "t1", thread: "th1" }]);
    } finally { vi.useRealTimers(); }
  });
  test("one that isn't done has no comments", async () => { db.review = review({ status: "working", advice: null }); await draw(<ReviewPage id="r1" />); expect(find("button", /^Comments/)).toBeUndefined(); });
});

describe("critics of the team's own", () => {
  const priya = { id: "ownabcdef", name: "Priya Shah", title: "Support", lens: "What people write about", asks: ["Would this cause a ticket?", "Two?"], holds: "Clear beats clever.", color: 1 };
  test("one is described and added, what is missing is said, and nobody famous is taken", async () => {
    await draw(<CriticsWho />); await click("button", "New critic"); await click("button", "Add critic"); expect(said()).toContain("Give the critic a name."); await type("Name", "Seth Godin"); await type("Field", "Support"); await type("What they look at", "What people write about"); await type("Question 1", "One?"); await type("Question 2", " Two? "); await write("What they believe", "Clear beats clever."); expect(said()).toContain("Godin is a real person’s name."); expect(sent("ownCritics.save")).toEqual([]);
    await type("Name", "Priya  Shah"); await click("button", "Add a question"); await click("button", "Add critic"); expect(sent("ownCritics.save")).toEqual([{ team: "t1", name: "Priya Shah", title: "Support", lens: "What people write about", asks: ["One?", "Two?"], holds: "Clear beats clever." }]);
  });
  test("they stand before climbOS's eight with their initials, and are changed or deleted after asking", async () => {
    db.own = [priya]; await draw(<CriticsWho />); expect(document.querySelectorAll("article")).toHaveLength(9); expect(said()).toContain("PSPriya Shah"); const more = async () => await act(async () => { find("button", "More for Priya Shah")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); find("button", "More for Priya Shah")!.click(); }); await more(); await click("menuitem", "Delete…"); expect(said()).toContain("Reviews they sat at stay as they are."); await click("button", "Delete"); expect(sent("ownCritics.remove")).toEqual([{ team: "t1", id: "ownabcdef" }]);
  });
  test("a viewer sees them and can't make any; ten are the most", async () => { db.role = "viewer"; db.own = [priya]; await draw(<CriticsWho />); expect(said()).toContain("Priya Shah"); expect(find("button", "New critic")).toBeUndefined(); expect(find("button", "More for Priya Shah")).toBeUndefined(); db.role = "member"; db.own = Array.from({ length: 10 }, (_, n) => ({ ...priya, id: `ownabcde${"abcdefghij"[n]}`, name: `P${n}` })); await clear(); await draw(<CriticsWho />); expect(find("button", "New critic")!.hasAttribute("disabled")).toBe(true); });
  test("they can be chosen beside the eight and count toward the six; one deleted meanwhile is no longer chosen", async () => {
    db.own = [priya]; reviewDraft.now = { ...blankReview(), kind: "text", form: "ad", text: TEXT }; nav.q = "step=2"; await draw(<NewReview />); await click("checkbox", "Priya Shah, Support"); expect(said()).toContain("5 critics."); nav.q = "step=3"; await draw(<NewReview />); expect(said()).toContain("Social attention, Support"); await click("button", "Start review"); expect(sent("critics.start")[0]!.seats).toContain("ownabcdef");
    reviewDraft.now = { ...blankReview(), kind: "text", form: "ad", text: TEXT, seats: ["copy", "brand", "ownzzzzzz"] }; await clear(); await draw(<NewReview />); await click("button", "Start review"); expect(sent("critics.start")[1]!.seats).toEqual(["copy", "brand"]);
  });
  test("a review shows them as they were then, whatever became of them", async () => {
    const own = [{ ...priya, name: "Priya of then" }]; db.review = review({ own, seats: ["ownabcdef", "copy"], ask: JSON.stringify({ kind: "text", form: "ad", text: TEXT, own }), takes: review().takes.map((t: Any) => ({ critic: t.critic === "offer" ? "ownabcdef" : t.critic, body: t.body.replaceAll("offer", "ownabcdef") })), advice: JSON.stringify({ do_first: "x", why: "w", rests_on: ["ownabcdef 1"], next: [], disagreements: [], agree: [{ what: "Both", critics: ["copy", "ownabcdef"] }], watch: "" }) });
    await draw(<ReviewPage id="r1" />); expect(said()).toContain("From Priya of then"); expect(said()).toContain("Tess Moreau, Priya of then"); await click("button", "Priya of then, Support, point 1"); expect(said()).toContain("What ownabcdef thinks."); expect(find("button", "Ask Priya of then")).toBeTruthy();
  });
});

describe("was this useful?", () => {
  test("a thumb is given, changed and taken back, by viewers too, on what stays as well", async () => {
    db.role = "viewer"; await draw(<ReviewPage id="r1" />); expect(all("group").filter((g) => /useful/.test(g.getAttribute("aria-label")!))).toHaveLength(3); await click("button", "Useful"); db.review = review({ useful: { "copy 1": true } }); await clear(); await draw(<ReviewPage id="r1" />); expect(pressed("Useful")).toBe("true"); await click("button", "Not useful"); await click("button", "Useful"); expect(sent("reviews.rate")).toEqual([true, false, null].map((useful) => ({ team: "t1", uuid: "r1", critic: "copy", point: 1, useful })));
  });
  test("Admin shows the numbers of each critic, and those of teams together", async () => { await draw(<AdminCritics />); const rows = [...document.querySelectorAll("tbody tr")].map((r) => r.textContent!); expect(rows).toHaveLength(9); expect(rows[2]).toBe("Tess MoreauCopy20525%121,2003"); expect(rows[8]).toContain("Teams’ own critics"); });
});
