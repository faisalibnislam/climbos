// @vitest-environment happy-dom
// Marketing critics on screen with rivals, more pages, the page something leads to, and pictures. Nothing is asked of a server, and no file leaves.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { q: "", pushed: [] as string[] }, db = { review: null as Any | null, list: [] as Any[], calls: [] as [string, Any][], brief: null as Any | null, cost: [] as Any[] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => "/app/critics/new", useSearchParams: () => new URLSearchParams(nav.q) }));
vi.mock("@/lib/call", async (original) => {
  const real = await original<Any>(), answers: Record<string, (a: Any) => unknown> = {
    "reviews.get": () => db.review, "reviews.list": () => ({ more: false, reviews: db.list }), "critics.cost": (a) => { db.cost.push(a); return 0.4; }, "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }), "briefs.get": () => db.brief,
  };
  return { ...real, useData: (fn: string, a: Any | null) => ({ data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }), refresh: () => {}, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); return fn === "critics.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "member", me: { staff: false, teams: [{ id: "t1", name: "Team", tools: ["critics"] }] } }) }));
const sent = { files: [] as string[], fail: null as string | null, wait: null as Promise<void> | null };
vi.mock("@/lib/uploads", async (original) => ({ ...(await original<object>()), uploadAsset: async (_: string, job: Any) => { await sent.wait; if (sent.fail) throw new Error(sent.fail); sent.files.push(job.file.name); return job.cancelled ? null : `asset-${sent.files.length}`; } }));
vi.mock("@/lib/look", async (original) => ({ ...(await original<object>()), look: async (f: File) => (f.name.startsWith("huge") ? { refused: `${f.name} is too large to show.` } : {}) }));
const { NewReview, reviewDraft, blankReview } = await import("./critics-new"), { ReviewPage } = await import("./critics-review"), { Reviews, CriticsWho } = await import("./critics");

const type = async (label: string, value: string) => { const e = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
const submit = async () => { await act(async () => { document.querySelector("form")!.requestSubmit(); }); nav.q = location.search.slice(1); await draw(<NewReview />); };
const drop = async (...files: File[]) => { const zone = document.querySelector('[role="group"][aria-label="Pictures to review"]')!, e = new Event("drop", { bubbles: true, cancelable: true }); Object.assign(e, { dataTransfer: { files } }); await act(async () => { zone.dispatchEvent(e); await new Promise((go) => setTimeout(go, 5)); }); };
const png = (name = "ad.png", mime = "image/png", size = 9) => { const f = new File([new Uint8Array(9)], name, { type: mime }); Object.defineProperty(f, "size", { value: size }); return f; };
const started = () => db.calls.find(([f]) => f === "critics.start")?.[1];
beforeEach(() => { Object.assign(nav, { q: "", pushed: [] }); Object.assign(db, { review: null, list: [], calls: [], brief: null, cost: [] }); Object.assign(sent, { files: [], fail: null, wait: null }); reviewDraft.now = blankReview(); history.replaceState(null, "", "/app/critics/new"); });
afterEach(clear);

describe("what else critics look at", () => {
  test("a page asks for nothing more by itself, and offers more pages and rivals", async () => {
    await draw(<NewReview />); expect(find("button", "Add a page")).toBeTruthy(); expect(find("button", "Add a rival")).toBeTruthy(); expect(document.querySelector('[aria-label="Rival 1"]')).toBeNull(); expect(said()).not.toContain("The page it leads to");
    await type("Web address", "shop.example"); await click("button", "Add a page"); await type("Page 2", "shop.example/prices"); await click("button", "Add a rival"); await type("Rival 1", "ridge.example"); await submit(); await submit();
    expect(said()).toContain("shop.example/prices"); expect(said()).toContain("ridge.example"); await click("button", "Start review"); expect(started()).toMatchObject({ ask: { kind: "page", url: "https://shop.example", pages: ["https://shop.example/prices"], rivals: ["https://ridge.example"] } }); expect(db.cost.at(-1)).toMatchObject({ pages: 1, rivals: 1, pictures: 0 });
  });
  test("a text has the page it leads to, a question only rivals", async () => {
    await draw(<NewReview />); await click("radio", /Pasted text/); expect(find("button", "Add a page")).toBeUndefined(); await click("button", "Add the page"); await type("Text to review", "Warm jackets"); await type("The page it leads to", "shop.example/a"); await submit(); await submit(); await click("button", "Start review"); expect(started()!.ask).toMatchObject({ kind: "text", leadsTo: "https://shop.example/a" });
    reviewDraft.now = { ...blankReview(), kind: "question", question: "Drop it?" }; nav.q = ""; await clear(); await draw(<NewReview />); expect(find("button", "Add the page")).toBeUndefined(); expect(find("button", "Add a rival")).toBeTruthy();
  });
  test("four more pages and three rivals are the most, and an empty line stops nobody", async () => {
    await draw(<NewReview />); await type("Web address", "shop.example"); for (let n = 0; n < 3; n++) await click("button", "Add a rival"); expect(find("button", "Add a rival")).toBeUndefined(); for (let n = 0; n < 4; n++) await click("button", "Add a page"); expect(find("button", "Add a page")).toBeUndefined();
    await click("button", "Remove rival 3"); expect(find("button", "Add a rival")).toBeTruthy(); await submit(); await submit(); await click("button", "Start review"); expect(started()!.ask).toEqual({ kind: "page", url: "https://shop.example" });
  });
  test("an address that can't be used is said before the next step", async () => {
    for (const [part, says] of [[{ rivals: ["nothing"] }, "“nothing” isn’t a web address"], [{ pages: ["other.example/a"] }, "other.example/a isn’t on shop.example"], [{ rivals: ["shop.example/b"] }, "shop.example is your own website"], [{ rivals: ["10.0.0.1"] }, "Only pages open to the internet can be read"]] as [Any, string][]) { await clear(); reviewDraft.now = { ...blankReview(), url: "shop.example", ...part }; await draw(<NewReview />); await submit(); expect(said()).toContain(says); expect(all("checkbox")).toHaveLength(0); }
  });
  test("rivals whose address stands in the brief are offered, and nobody else's", async () => {
    vi.useFakeTimers(); db.brief = { brief: { instead: { text: "Ridge (ridge.example), Notion, or a spreadsheet", by: "person" } } }; reviewDraft.now = { ...blankReview(), url: "shop.example" }; try { await draw(<NewReview />); await act(async () => { await vi.advanceTimersByTimeAsync(700); }); } finally { vi.useRealTimers(); }
    expect(all("button").map((b) => b.textContent).filter((x) => /ridge|notion/i.test(x ?? ""))).toEqual(["ridge.example"]); await click("button", "ridge.example"); expect(reviewDraft.now.rivals).toEqual(["ridge.example"]); expect(all("button").filter((b) => b.textContent === "ridge.example")).toHaveLength(0);
  });
});

describe("pictures", () => {
  const start = async () => { await draw(<NewReview />); await click("radio", /Pictures/); };
  test("are uploaded at once, reviewed with their words, and start with the ids the cloud gave", async () => {
    await start(); await drop(png("one.png"), png("two.webp", "image/webp")); expect(said()).toContain("one.png"); await type("Words in the pictures", "Warm jackets"); await submit(); expect(all("checkbox").filter((e) => e.getAttribute("aria-checked") === "true")).toHaveLength(4); await submit(); expect(said()).toContain("2 pictures"); await click("button", "Start review");
    expect(started()).toMatchObject({ pictures: ["asset-1", "asset-2"], ask: { kind: "picture", form: "ad", text: "Warm jackets" } }); expect(db.cost.at(-1)).toMatchObject({ pictures: 2 });
  });
  test("what can't be used is refused with the reason, and never sent", async () => {
    await start(); await drop(png("a.pdf", "application/pdf"), png("big.png", "image/png", 11 * 1024 * 1024), png("huge.png")); for (const t of ["Use a PNG, JPEG or WebP picture.", "A picture can be 10 MB at most.", "huge.png is too large to show."]) expect(said()).toContain(t); expect(sent.files).toEqual([]);
    await submit(); expect(said()).toContain("Add a picture to review"); await drop(...["1", "2", "3", "4", "5"].map((n) => png(`${n}.png`))); expect(sent.files).toHaveLength(4); expect(said()).toContain("Four pictures are the most.");
  });
  test("a review can't start while one is still on its way, and one that failed says so and can be tried again", async () => {
    let go = () => {}; sent.wait = new Promise((r) => { go = r; }); await start(); await drop(png()); await submit(); expect(said()).toContain("Wait until the pictures are uploaded"); await act(async () => { go(); await new Promise((r) => setTimeout(r, 5)); }); expect(reviewDraft.now.pictures[0]!.id).toBe("asset-1");
    sent.fail = "The file didn’t arrive."; await drop(png("b.png")); expect(said()).toContain("The file didn’t arrive."); sent.fail = null; await click("button", "Try b.png again"); await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(reviewDraft.now.pictures.map((p) => p.id)).toEqual(["asset-1", "asset-2"]);
  });
});

const point = (x: Any = {}) => ({ kind: "change", title: "Say who it is for", why: "Nobody can tell.", do: "Name walkers.", quote: "Warm jackets", screen: "", ...x });
const review = (x: Any = {}) => ({ uuid: "r1", title: "shop.example", kind: "page", host: null, project: null, createdAt: 1, status: "done", error: null, by: "Ann", share: null, mayDelete: true, points: null, marks: {}, useful: {}, own: [], questions: [], replies: [], follows: null, before: null, compared: null, left: [], more: null, seats: ["copy", "offer"], shots: ["S1", "S2", "R1"],
  ask: JSON.stringify({ kind: "page", url: "https://shop.example/", pages: ["https://shop.example/prices"], rivals: ["https://ridge.example/", "https://gone.example/"] }),
  material: JSON.stringify({ title: "Shop", url: "https://shop.example/", text: "Warm jackets", shots: [{ id: "S1", device: "desktop", at: "top" }, { id: "S2", device: "desktop", at: "top", of: "P2" }], pages: [{ id: "P2", url: "https://shop.example/prices", title: "", text: "$89" }], rivals: [{ id: "R1", url: "https://ridge.example/", title: "", text: "Coats" }], missed: [{ url: "https://gone.example/", why: "The server answered with error 404.", rival: true }] }),
  takes: [{ critic: "copy", body: JSON.stringify({ critic: "copy", verdict: "v", first: "f", points: [point({ where: "P2", against: { rival: "R1", quote: "Coats for every walk" } })] }) }], advice: JSON.stringify({ do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements: [], agree: [], watch: "" }), ...x });
describe("a review of them", () => {
  test("says which page a point is about, what the rival says with its address, and what wasn't read and why", async () => {
    db.review = review(); await draw(<ReviewPage id="r1" />); expect(said()).toContain("On shop.example/prices"); expect(said()).toMatch(/ridge\.example says\s*“Coats for every walk”/); expect(said()).toMatch(/gone\.example couldn’t be read.*error 404/);
    const names = [...document.querySelectorAll("img[loading]")].map((e) => e.getAttribute("alt")); expect(names).toEqual(["Screen 1, computer", "Screen 2, shop.example/prices, computer", "ridge.example, computer"]);
  });
  test("one from before is shown as it was", async () => { db.review = review({ ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }), material: JSON.stringify({ title: "", url: "https://shop.example/", text: "Warm jackets", shots: [{ id: "S1", device: "phone", at: "top" }] }), takes: [{ critic: "copy", body: JSON.stringify({ critic: "copy", verdict: "v", first: "f", points: [point({ screen: "S1" })] }) }] }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("See screen 1"); expect(said()).not.toMatch(/On shop|says|Rivals|couldn’t/); });
  test("while the pages are read, it says so for a text too", async () => {
    db.review = review({ kind: "text", status: "working", advice: null, material: null, takes: [], ask: JSON.stringify({ kind: "text", form: "ad", text: "x", rivals: ["https://ridge.example/"] }) }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Reading the pages"); await clear();
    db.review = review({ status: "working", advice: null, material: null, takes: [] }); await draw(<ReviewPage id="r1" />); expect(said()).toContain("Opening the page, its other pages and the rivals");
  });
  test("Review again fills in all of it", async () => { db.review = review(); await draw(<ReviewPage id="r1" />); await click("button", "Review again"); expect(reviewDraft.now).toMatchObject({ kind: "page", pages: ["https://shop.example/prices"], rivals: ["https://ridge.example/", "https://gone.example/"] }); });
  test("Review again of pictures brings the pictures along", async () => {
    vi.stubGlobal("fetch", async (u: string) => { expect(u).toContain("/api/critics/r1/S1"); return new Response(new Uint8Array(9), { headers: { "content-type": "image/jpeg" } }); });
    try { db.review = review({ kind: "picture", ask: JSON.stringify({ kind: "picture", form: "post", count: 1, text: "Hi" }), material: JSON.stringify({ title: "", text: "Hi", shots: [{ id: "S1", device: "picture", at: "top" }] }), shots: ["S1"], takes: [{ critic: "copy", body: JSON.stringify({ critic: "copy", verdict: "v", first: "f", points: [point({ quote: "", screen: "S1" })] }) }] });
      await draw(<ReviewPage id="r1" />); expect(said()).toContain("Post in pictures"); expect(said()).toContain("See picture 1"); await click("button", "Review again"); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); expect(reviewDraft.now).toMatchObject({ kind: "picture", form: "post", words: "Hi", pictures: [{ id: "asset-1", name: "Picture 1.jpg" }] });
    } finally { vi.unstubAllGlobals(); }
  });
  test("a link says that rivals are named in it", async () => { db.review = review(); await draw(<ReviewPage id="r1" />); await click("button", "Share"); expect(said()).toContain("Rivals are named and quoted"); });
  test("pictures have a filter of their own in the list, and critics say what they ask beside a rival", async () => {
    db.list = ["page", "picture", "text", "page", "page", "page"].map((kind, n) => ({ uuid: `r${n}`, title: `T${n}`, kind, host: null, project: null, status: "done", seats: ["copy", "offer"], answered: 2, first: "x", by: "Ann", createdAt: 1, mayDelete: true })); await draw(<Reviews />); await click("radio", "Pictures"); expect(said()).toContain("T1"); expect(said()).not.toContain("T2"); await clear();
    await draw(<CriticsWho />); expect(said()).toContain("Which of these words does a rival’s page use too?");
  });
});
