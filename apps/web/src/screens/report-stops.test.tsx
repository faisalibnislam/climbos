// @vitest-environment happy-dom
// What stops people buying, and what they expected and found, as the app and programs show them for a website's test.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { sampleStops } from "../../../../packages/engine/test/stops-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async () => { const { useSyncExternalStore } = await import("react"); const now = (l: () => void) => { addEventListener("moved", l); return () => removeEventListener("moved", l); }; return { useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams(useSyncExternalStore(now, () => location.search)) }; });
const { arrived, draw, clear } = await import("./dom.fixture"), { server, Team } = await import("./audit.fixture");
const { Report } = await import("./report"), { CompareTab } = await import("./compare-extra"), { summaryOf } = await import("@/server/tests");
type Run = import("@climbos/engine").Run; type Stored = import("./test").Stored;
for (const how of ["pushState", "replaceState"] as const) { const real = history[how].bind(history); history[how] = (...a) => { real(...a); dispatchEvent(new Event("moved")); }; }

const { now, before } = sampleStops();
const info = { uuid: "me", host: "tidemill.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: null, title: null, audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e12, updatedAt: Date.now(), done: 8, visitors: 8, charged: 4_800_000, limit: 20_000_000, cost: null } as unknown as Stored;
const report = async (r: Run, search = "") => { history.replaceState(null, "", `/app/tests/me${search}`); await draw(<Team><Report run={r} info={info} testAgain={() => {}} testFully={() => {}} /></Team>); await act(async () => {}); await arrived(); };
const shown = () => { const page = document.body.cloneNode(true) as HTMLElement; page.querySelectorAll("style").forEach((s) => s.remove()); return page.textContent.replace(/\s+/g, " "); };
beforeEach(() => { server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);

test("the Problems tab lists both, and each opens by itself with the screens from the team's own store", async () => {
  await report(now, "?tab=findings#what-stops-people-buying");
  for (const t of ["Also found", "What stops people buying", "Promised and found", "Shipping costs only show at the last step", "Not part of the grade."]) expect(shown()).toContain(t);
  await act(async () => document.querySelector<HTMLElement>("[data-entry='promised-and-found']")!.click()); expect(location.hash).toBe("#promised-and-found");
  expect(document.querySelector("#promised-and-found img[alt='The first screen Maya saw']")!.getAttribute("src")).toMatch(/^\/api\/images\/me\/V01-00\.jpg/);
});
test("one person's page has what they expected, whether it was so and what would stop them", async () => {
  await report(now, "?tab=visitors&visitor=V01&step=0");
  for (const t of ["Expected at first Candles with free delivery", "Was it so? No: Shipping costs $8 unless I spend $60", "Would stop them Shipping was $8 at the end, after it said free; I don’t see how to return one"]) expect(document.querySelector("dl")!.textContent.replace(/\s+/g, "")).toContain(t.replace(/\s+/g, ""));
  await clear(); await report(now, "?tab=visitors&visitor=V07&step=0");
  expect(shown()).toContain("Is it for them?No"); expect(shown()).toContain("They never got that far");
});
test("Compare holds the reasons of both tests side by side", async () => {
  server.answer = (fn) => (fn === "projects.tests" ? { tests: [{ uuid: "old", date: 1, status: "finished", score: 60, kind: "full", subject: null, audience: null }] } : fn === "runs.list" ? [] : fn === "insights.site" ? { notes: [] } : fn === "runs.get" ? { body: JSON.stringify({ ...before, visits: [] }), visits: before.visits.map((v) => ({ body: JSON.stringify(v) })), date: 1 } : null);
  await draw(<Team><CompareTab run={now} info={info} testAgain={() => {}} /></Team>); await act(async () => {}); await act(async () => {});
  for (const t of ["Shipping costs only show at the last step6 of 84 of 7", "Found what they expected2 of 84 of 8"]) expect(shown()).toContain(t);
});
test("programs read the counted reasons and promises, and not how the writer sorted them", () => {
  const s = summaryOf(now) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(s.what_stops_people.reasons[0]).toMatchObject({ reason: "Shipping costs only show at the last step", visitors: 4 });
  expect(s.promises).toMatchObject({ kept: 4, broken: 2 });
  expect(s.analysis).not.toHaveProperty("stops");
  expect(s.analysis.headline).toBe(now.analysis!.headline);
});
test("faults climbOS measured itself stand among the problems with their place and their fix, and an older report has none", async () => {
  const check = (id: string, title: string, result: "fail" | "warning" | "pass", weight = 0) => ({ id, area: "design", title, result, detail: `${title}: seen.`, examples: ["leaf.png"], weight, places: [{ page: "https://tidemill.example/", selector: "#leaf", snippet: "<img id=leaf>" }] }) as never;
  const some = { ...now, audit: { ...now.audit!, checks: [check("year", "The year in the footer", "warning"), check("pictures", "Pictures that load", "fail"), check("stretched", "Pictures in their own shape", "warning"), check("sound", "Sound that starts by itself", "pass")] } };
  await report(some, "?tab=findings#check-pictures");
  for (const t of ["Measured2", "Pictures don’t load", "The footer shows an old year", "What to change", "Upload the picture again", "#leaf", "It doesn’t count toward the grade."]) expect(shown()).toContain(t);
  for (const t of ["Sound starts by itself", "Pictures in their own shape"]) expect(shown()).not.toContain(t);
  await clear(); await report({ ...now, audit: { ...now.audit!, checks: [] } }, "?tab=findings"); expect(shown()).not.toContain("What to change: "); expect(document.querySelector("[data-entry^='check-']")).toBeNull();
});
