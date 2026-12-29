// @vitest-environment happy-dom
// Search check on screen: from the address to the checks and the questions. Nothing is asked of a server.
import type { PageFacts, SearchBody, SiteSeen } from "@climbos/engine";
import { searchChecks, searchSteps } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said, type } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { pushed: [] as string[] }, db = { role: "member", work: null as Any | null, calls: [] as [string, Any][], asked: [] as [string, Any][] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => "/app/search-check", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/call", async (original) => {
  const answers: Record<string, (a: Any) => unknown> = { "desk.get": () => db.work, "desk.list": () => ({ more: false, works: [] }), "desk.cost": () => 0.3, "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }), "briefs.get": () => ({ brief: { why: { text: "We mend jackets", by: "owner" } } }) };
  return { ...(await original<Any>()), useData: (fn: string, a: Any | null) => { if (a) db.asked.push([fn, a]); return { data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }; }, refresh: () => {}, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); return fn === "desk.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: ["search"] }] } }) }));
const { NewSearchCheck, blankCheck, checkDraft } = await import("./search-check-new"), { SearchCheckPage } = await import("./search-check");
const HOME = "https://shop.example/", facts: PageFacts = { title: "Jackets", lang: "en", description: "", robots: [], canonicals: [], h1: ["Jackets"], letters: 900, images: 0, noAlt: 0, noAltExamples: [], data: { types: [], broken: [] } };
const seen: SiteSeen = { start: HOME, closed: null, robots: { status: 200, text: "User-agent: Googlebot\nDisallow: /" }, sitemap: null, plain: null, links: { tested: 2, unclear: 0, dead: [] }, pages: [{ url: HOME, status: 200, hops: [], tags: [], link: "", whole: true, sent: facts, drawn: facts, title: "Jackets", text: "Orders leave within two days", cookies: false }] };
const body = (x: Partial<SearchBody> = {}): SearchBody => { const checks = searchChecks(seen, 0), questions = [{ question: "How long does delivery take?", page: HOME, quote: "Orders leave within two days", where: null, needs: "", add: "" }, { question: "Can I send it back?", page: null, quote: "", where: HOME, needs: "How many days people have", add: "Send it back within [number of days]." }, { question: "Is it warm?", page: null, quote: "", where: HOME, needs: "", add: "" }]; return { ...searchSteps(checks, questions, null), closed: null, pages: [{ url: HOME, title: "Jackets" }], checks, questions, ...x }; };
const work = (x: Any = {}) => ({ uuid: "w1", tool: "search", title: "shop.example", host: "shop.example", project: "shop.example", createdAt: 1, status: "done", error: null, by: "Ann", share: null, mayDelete: true, ask: JSON.stringify({ url: HOME }), material: JSON.stringify(seen), body: JSON.stringify(body()), choices: null, ...x });
beforeEach(() => { nav.pushed = []; Object.assign(db, { role: "member", work: work(), calls: [], asked: [] }); localStorage.clear(); checkDraft.now = blankCheck(); });
afterEach(clear);

describe("a new check", () => {
  test("starts with the whole address, and belongs to that website without asking for a project", async () => { await draw(<NewSearchCheck />); await type("Web address", "shop.example/offer"); expect(said()).not.toContain("Saved in"); await click("button", /^Start/); const [, sent] = db.calls.find(([f]) => f === "desk.start")!; expect(sent).toMatchObject({ tool: "search", ask: { url: "https://shop.example/offer" } }); expect(sent).not.toHaveProperty("project"); expect(nav.pushed).toEqual([`/app/search-check/results/${sent.uuid}`]); });
  test("nothing typed, no address and a private one say what is missing", async () => { await draw(<NewSearchCheck />); await click("button", /^Start/); expect(said()).toContain("Type the web address"); for (const [url, why] of [["shop", "isn’t a web address"], ["localhost:3000", "open to the internet"]] as const) { await type("Web address", url); expect(said()).toContain(why); } expect(db.calls).toEqual([]); });
  test("the brief can be left out", async () => { checkDraft.now = { url: HOME, brief: false }; await draw(<NewSearchCheck />); await click("button", /^Start/); expect(db.calls.find(([f]) => f === "desk.start")![1]).toMatchObject({ brief: false }); });
});
describe("a result", () => {
  test("at work it says so", async () => { db.work = work({ status: "working", body: null, material: null }); await draw(<SearchCheckPage id="w1" />); expect(all("status").map((e) => e.textContent).join()).toMatch(/Reading the website/); db.work = work({ status: "working", body: null }); await draw(<SearchCheckPage id="w1" />); expect(all("status").map((e) => e.textContent).join()).toMatch(/what buyers ask/i); });
  test("done, it opens with what to do, then faults before what is fine, and the questions without an answer first", async () => {
    await draw(<SearchCheckPage id="w1" />); const t = said(), at = ["Do this first", "Can they reach it?", "Search engines may come in", "Can they read it?", "Not answered yet", "How many days people have", "Your pages answer these", "How long does delivery take?", "Nobody can promise"].map((x) => t.indexOf(x)); expect(at[0]).toBeGreaterThan(-1); expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(t).toContain("Send it back within [number of days]."); expect(t).toContain("How many days people have"); expect(t).toContain("“Orders leave within two days”"); expect(t).not.toMatch(/\bscore\b|\bgrade\b/i); expect(find("button", /Copy the new words/)).toBeDefined(); expect(t).toContain("llms.txt");
  });
  test("a site that turned climbOS away says why, and nobody pretends to have looked for answers", async () => { db.work = work({ body: JSON.stringify(body({ closed: "The server turned climbOS away (error 403).", questions: null, pages: [] })) }); await draw(<SearchCheckPage id="w1" />); expect(said()).toContain("error 403"); expect(said()).toContain("nobody looked for answers"); expect(said()).not.toContain("Not answered yet"); });
  test("a page that was read in part is named, and nothing on it is called missing for sure", async () => {
    db.work = work({ body: JSON.stringify(body({ pages: [{ url: HOME, title: "Jackets" }, { url: `${HOME}faq`, title: "FAQ", read: 24_000 }] })) }); await draw(<SearchCheckPage id="w1" />);
    expect(said()).toContain("Not found in what was read"); expect(said()).not.toContain("Not answered yet"); expect(said()).toContain("Only a part of /faq was read, 24,000 characters. What it says further down isn’t in this result."); expect(said()).toContain("The first 24,000 characters");
  });
  test("check again fills in the same address", async () => { await draw(<SearchCheckPage id="w1" />); await click("button", "Check again"); expect(checkDraft.now).toMatchObject({ url: HOME }); expect(nav.pushed).toEqual(["/app/search-check/new"]); });
});
