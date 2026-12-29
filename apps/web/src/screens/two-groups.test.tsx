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
const study = (run: Run, more: object = {}, test: object = {}) => ({ uuid: "s", host: "~key", project: "Norrland", weight: "visitors", createdAt: 1, matching: [], matchingFailed: false, subject: run.setup.subject ? { type: run.setup.subject.type, title: run.setup.subject.title, form: run.setup.subject.fields.form ?? null } : null, ...more, audiences: ["Students", "Parents"].map((n) => ({ name: n, set: n, run: n, test: { status: "finished", visitors: run.visits.length, done: run.visits.length, chat: null, stage: null, ...test } })) });
let opened = 0;
/** The page itself, on one of its tabs. Each time under another id, since the app shows what it knew of one first. */
async function page(run: Run, search = "", data: object = study(run)) {
  history.replaceState(null, "", `/app/studies/s${search}`);
  server.answer = (fn) => (fn === "studies.get" ? data : fn === "runs.get" ? { body: JSON.stringify({ ...run, visits: [] }), visits: run.visits.map((v) => ({ body: JSON.stringify(v) })), date: 1 } : fn === "studies.ofHost" ? [] : null);
  await draw(<Team team={`t${++opened}`}><StudyReport id={`s${opened}`} /></Team>);
  for (let n = 0; n < 20 && /Opening the/.test(shown() || "Opening the"); n++) await wait(20);
  const text = shown(); await clear(); return text;
}
/** What only fits some types. Two of them, a job site and the profile people come back to, say it in their own reports too. */
function strays(run: Run, text: string): string[] {
  const w = reportWords(run), { readers, type } = kindOf(run.setup), said = text.replaceAll("job site", "").replaceAll("Safari", "");
  return [...(type === "website" ? [] : said.match(/[^.]{0,40}\b(?:web)?sites?\b[^.]{0,20}/gi) ?? []), ...(readers === "visitors" ? [] : said.match(/[^.]{0,40}\bvisitors?\b[^.]{0,20}/gi) ?? []), ...(w.back === "would come back" ? [] : said.match(/[^.]{0,40}\bcome back\b[^.]{0,20}/gi) ?? [])];
}
beforeEach(() => { server.asked = []; localStorage.clear(); });
afterEach(async () => { await clear(); });

test("all 40 types are here, and all their forms", () => {
  expect(new Set(EVERY.map(([, type]) => type)).size).toBe(40);
  expect(Object.keys(KINDS)).toHaveLength(40);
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
    await draw(<Team team={name}><StudyReport id={name} /></Team>); await wait(20); expect([name, heading()]).toEqual([name, says]); await clear();
    // An older kind's exported report stays as it was.
    if (!["page", "newsletter"].includes(name)) for (const html of [reportHtml({ ...run, site: undefined }), slidesHtml({ ...run, site: undefined })]) expect(/<title>(.*?)<\/title>/.exec(html)![1]).toContain(says);
  }
});
test("what nobody grades says why, and shows the number that counts instead", async () => {
  for (const [name, title, why] of [["look name", "Kept the name", "a passing look is counted, not graded"], ["idea idea", "Would change to it", "whether people would change to it says more"], ["shelf packaging", "Took it", "people chose between several things"]] as const) {
    const run = EVERY.find(([n]) => n === name)![2]();
    for (const all of [await page(run), file(run)]) { expect([name, all.includes("No audience has a grade yet")]).toEqual([name, false]); expect(all).toContain(why); expect(all).toContain(title); expect(all).toMatch(/\d+ of 20/); }
  }
  // One that can be graded and has no grade still says so.
  const { setup, ...rest } = EVERY.find(([n]) => n === "website")![2](), none = { ...rest, setup: { ...setup, condition: "slow" } } as Run;
  expect(file(none)).toContain("No audience has a grade yet.");
});
test("while both groups are still at it, the page speaks of what they are doing", async () => {
  for (const [name, says] of [["story shortStory", "Readers are reading"], ["song vocals", "Listeners are listening"], ["idea idea", "People are answering"], ["shelf listing", "Shoppers are choosing"], ["newsletter", "Readers are reading"], ["website", "Visitors are browsing"]] as const) {
    const run = EVERY.find(([n]) => n === name)![2](" "), now = study(run, {}, { status: "running", done: 0, visitors: 8, stage: "Visitors are browsing" });
    now.audiences[1]!.test.done = 3;
    const part = await page(run, "", now);
    expect(part).toContain(says);
    if (name === "website") continue;
    expect(strays(run, part)).toEqual([]); expect(part).toMatch(/3 of 8 (?:readers|listeners|people|shoppers) done/);
  }
});
test("somebody who couldn't take part is explained in the report of two groups and on their own page", async () => {
  const { Report } = await import("./report"), { cardOf, askedOf } = await import("@/lib/visitor-cards"), { liveNews } = await import("./live-hill"), made = EVERY.find(([n]) => n === "spoken episode")![2](), n = made.visits.length, why = "The AI that plays them declined to answer, which can happen with some subjects";
  const run = { ...made, visits: made.visits.map((v, i) => (i ? v : { ...v, status: { failed: { _0: "Claude declined this request." } }, interview: undefined })) } as unknown as Run, says = `2 of the ${2 * n} listeners chosen couldn’t take part and aren’t counted: the AI that plays them declined to answer, which can happen with some subjects.`;
  expect(file(run)).toContain(says); expect(await page(run)).toContain(says); expect(file(made)).not.toContain("couldn’t take part");
  server.answer = () => null; history.replaceState(null, "", "/app/tests/me?tab=visitors&mode=replays&visitor=V01&step=0");
  await draw(<Team><Report run={run} info={{ uuid: "me", host: "~key", project: "My tests", status: "finished", subject: "spoken", title: "Pots", name: null, date: 9e12, kind: "full", done: n - 1, visitors: n, charged: 1, limit: 2 } as never} testAgain={() => {}} testFully={() => {}} /></Team>);
  expect(shown()).toContain("Couldn’t take part"); expect(shown()).toContain(`${why}. So nothing of theirs is counted.`); expect(shown()).not.toMatch(/Claude declined|Didn’t finish/);
  expect(cardOf(run.visits[0]!, askedOf(run)).did).toBe(`Couldn’t take part. ${why}.`);
  const going = { ...run, visits: run.visits.map((v, i) => (i < 2 ? v : { ...v, status: { browsing: {} } })) } as unknown as Run;
  expect(liveNews(going, { status: "running" }, { ending: false, away: null, held: false, paused: null }).text).toContain(`1 of ${n} has left. One couldn’t take part.`);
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
