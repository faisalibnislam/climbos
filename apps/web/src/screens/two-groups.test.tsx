// @vitest-environment happy-dom
// The combined report of two groups, for every type there is: on the page, in the exported file and on the shared page, nothing speaks of a website, of visitors or of coming back unless its own report does.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { KINDS, kindOf, reportWords, type Run } from "@climbos/engine";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/studies/s", useSearchParams: () => new URLSearchParams(location.search) }));
const { draw, clear } = await import("./dom.fixture"), { server, Team, wait } = await import("./audit.fixture");
const { EVERY, twoOf } = await import("./two-groups.fixture"), { StudyReport } = await import("./study"), { studyHtml } = await import("@/server/study-html"), { studySummary } = await import("@/lib/study-summary");

const plain = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const file = (run: Run) => plain(studyHtml(twoOf(run), { host: "Norrland", weight: "visitors", matching: null, brand: null, date: "2026-12-27T00:00:00Z" }));
const shown = () => { const page = document.body.cloneNode(true) as HTMLElement; page.querySelectorAll("style").forEach((s) => s.remove()); return page.textContent.replace(/\s+/g, " "); };
const study = (run: Run, more: object = {}, test: object = {}) => ({ uuid: "s", host: "~key", project: "Norrland", weight: "visitors", createdAt: 1, matching: [], matchingFailed: false, subject: run.setup.subject?.type ?? null, ...more, audiences: ["Students", "Parents"].map((n) => ({ name: n, set: n, run: n, test: { status: "finished", visitors: run.visits.length, done: run.visits.length, chat: null, stage: null, ...test } })) });
/** The page itself, on one of its tabs. */
async function page(run: Run, search = "", data: object = study(run)) {
  history.replaceState(null, "", `/app/studies/s${search}`);
  server.answer = (fn) => (fn === "studies.get" ? data : fn === "runs.get" ? { body: JSON.stringify({ ...run, visits: [] }), visits: run.visits.map((v) => ({ body: JSON.stringify(v) })), date: 1 } : fn === "studies.ofHost" ? [] : null);
  await draw(<Team><StudyReport id="s" /></Team>); await wait(20);
  const text = shown(); await clear(); return text;
}
/** What only fits some types. Two of them, a job site and the profile people come back to, say it in their own reports too. */
function strays(run: Run, text: string): string[] {
  const w = reportWords(run), { readers, type } = kindOf(run.setup), said = text.replaceAll("job site", "").replaceAll("Safari", "");
  return [...(type === "website" ? [] : said.match(/[^.]{0,40}\b(?:web)?sites?\b[^.]{0,20}/gi) ?? []), ...(readers === "visitors" ? [] : said.match(/[^.]{0,40}\bvisitors?\b[^.]{0,20}/gi) ?? []), ...(w.back === "would come back" ? [] : said.match(/[^.]{0,40}\bcome back\b[^.]{0,20}/gi) ?? [])];
}
beforeEach(() => { server.asked = []; localStorage.clear(); });
afterEach(async () => { await clear(); });

test("all 33 types are here, and all their forms", () => {
  expect(new Set(EVERY.map(([, type]) => type)).size).toBe(33);
  expect(Object.keys(KINDS)).toHaveLength(33);
  expect(EVERY.length).toBeGreaterThan(45);
});
describe.each(EVERY)("two groups on %s", (_, __, make) => {
  test("the exported file and the shared page", () => { const run = make(); expect(strays(run, file(run))).toEqual([]); });
  test("the page", async () => { const run = make(); expect(strays(run, await page(run))).toEqual([]); });
});
test("a report without a title is headed with what was tested, alone, for two groups and in the file", async () => {
  const { Report } = await import("./report"), { reportHtml, slidesHtml } = await import("@climbos/engine"), heading = () => document.querySelector("h1")?.textContent ?? "";
  for (const [name, says] of [["story shortStory", "Short story"], ["spoken episode", "Podcast episode"], ["video short", "Short video"], ["look poster", "Poster"], ["idea pricing", "Price list"], ["page", "Page"], ["newsletter", "Newsletter"]] as const) {
    const run = EVERY.find(([n]) => n === name)![2](" "), info = { uuid: "me", host: "~key", project: "My tests", status: "finished", subject: run.setup.subject!.type, title: " ", name: null, date: 9e12, kind: "full", done: 8, visitors: 8, charged: 1, limit: 2 };
    server.answer = () => null; history.replaceState(null, "", "/app/tests/me");
    await draw(<Team><Report run={run} info={info as never} testAgain={() => {}} testFully={() => {}} /></Team>); expect([name, heading()]).toEqual([name, says]); await clear();
    await draw(<Team><Report run={run} info={{ ...info, name: "Third draft" } as never} testAgain={() => {}} testFully={() => {}} /></Team>); expect([name, heading()]).toEqual([name, "Third draft"]); await clear();
    history.replaceState(null, "", "/app/studies/s"); server.answer = (fn) => (fn === "studies.get" ? study(run) : fn === "runs.get" ? { body: JSON.stringify({ ...run, visits: [] }), visits: run.visits.map((v) => ({ body: JSON.stringify(v) })), date: 1 } : null);
    await draw(<Team><StudyReport id="s" /></Team>); await wait(20); expect([name, heading()]).toEqual([name, says]); await clear();
    // An older kind's exported report stays as it was.
    if (!["page", "newsletter"].includes(name)) for (const html of [reportHtml({ ...run, site: undefined }), slidesHtml({ ...run, site: undefined })]) expect(/<title>(.*?)<\/title>/.exec(html)![1]).toContain(says);
  }
});
test("a song is counted by who got to the end, and by why the others stopped", () => {
  const run = EVERY.find(([name]) => name === "song vocals")![2](), all = file(run), { line } = studySummary(twoOf(run), [])!.people;
  expect(line).toMatch(/^\d+ of \d+ got to the end, \d+ could say what the song is about, and \d+ would want more\.$/);
  for (const t of ["Why listeners stopped", "Got to the end", "Would want more", "Stopped over a problem", "Listeners are simulated"]) expect(all).toContain(t);
  expect(all).not.toMatch(/Had seen enough|Finished the task/);
});
test("a website’s combined report reads as it did", () => {
  const run = EVERY.find(([name]) => name === "website")![2](), all = file(run);
  for (const t of ["understood what the site is for", "Would come back", "Why visitors left", "Visitors are simulated"]) expect(all).toContain(t);
  expect(studySummary(twoOf(run), [])!.people.who).toBe("Visitors");
});
