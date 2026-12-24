// A project that is only a name, wherever pages show projects: by its name, never by its key, and without what needs an address.
import { beforeEach, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TYPES } from "@/lib/test-types";

const KEY = "~k3f9a2m7q1xz";
const at = vi.hoisted(() => ({ answers: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), refresh: () => {}, useData: (fn: string, args: unknown) => ({ data: args ? at.answers[fn] : undefined, error: undefined }) }));
vi.mock("./app", async (original) => { const app = await original<typeof import("./app")>(); return { ...app, useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }; });
const { AppContext } = await import("./app"), { aboutIcon, Project, SiteRow, Favicon } = await import("./projects"), { FirstHill } = await import("./home"), { ReportItem } = await import("./latest-report"), { fixText } = await import("@/lib/website"), { called } = await import("@/lib/called");
const draw = (el: React.ReactNode) => renderToStaticMarkup(<AppContext.Provider value={{ team: "t1", role: "owner", me: {} } as never}>{el}</AppContext.Provider>);
const visible = (html: string) => html.replace(/<[^>]+>/g, " ");
const latest = { uuid: "u1", pair: null, other: null, status: "finished", date: 1, score: 70, kind: "full", visitors: 5, done: 5, relation: null, retest: false, condition: null, headline: "Clear", study: null, audience: null, audienceSet: null, subject: "coldEmail", title: "Hello", name: null, short: null, uuids: ["u1"], mine: true, page: null };
const site = { host: KEY, project: "Job search", competitor: false, watched: false, pinned: false, order: null, folder: null, archived: false, latest, grade: null, gradeAt: null, trend: [], move: null, report: { uuid: "u1", subject: "coldEmail", title: "Hello", name: null, date: 1, score: 70 }, combined: false, running: false, tests: 1, problems: 0, nextAt: null, more: false };
beforeEach(() => { at.answers = { "projects.names": { names: [{ host: KEY, name: "Job search" }], last: { any: KEY, types: [] } }, "projects.list": [site], "projects.tests": { host: KEY, project: "Job search", competitor: false, pinned: false, folder: null, archived: false, tests: [latest], audiences: [], move: null, more: false }, "problems.list": [] }; });

test("a row, a report on Home and the project's page say its name", () => {
  for (const html of [draw(<SiteRow s={site as never} picked={false} />), draw(<ReportItem host={KEY} report={site.report as never} first />), draw(<Project host={KEY} />)]) { expect(visible(html)).toContain("Job search"); expect(visible(html)).not.toContain(KEY); }
});
test("its page has nothing that needs an address, and asks no other site for an icon", () => {
  const out = draw(<Project host={KEY} />);
  for (const x of ["Compare a preview", "Audiences", "of the website"]) expect(out).not.toContain(x);
  // Before its first report there is no grade to show, and no website that could get one.
  Object.assign(at.answers["projects.tests"] as object, { tests: [{ ...latest, status: "queued", score: null, headline: null }] });
  expect(draw(<Project host={KEY} />)).toContain("Each test here has a grade of its own.");
  expect(draw(<Favicon host={KEY} />)).not.toContain("/api/favicon/");
  expect(draw(<Favicon host="shop.com" />)).toContain("/api/favicon/shop.com");
});
test("a website is called by its address, and a copied fix says which project it is of", () => {
  expect([called({ host: "shop.com", project: null }), called({ host: KEY, project: "Job search" })]).toEqual(["shop.com", "Job search"]);
  expect(fixText({ host: KEY, project: "Job search", title: "Too long", fix: "Cut it" })).toContain("Project: Job search");
  expect(fixText({ host: "shop.com", title: "Too long", fix: "Cut it" })).toContain("Website: shop.com");
});
test("before the first test, someone without a website has a way in", () => { expect(draw(<FirstHill />)).toContain("Not a website? Test an email, an ad or a document"); });
test("without an icon of its own a project shows what it is about", () => {
  expect([aboutIcon("shop.com", null), aboutIcon(KEY, null)]).toEqual(["globe", "folder"]);
  for (const type of ["newsletter", "coldEmail", "sequence", "productEmail", "pressRelease"]) expect(aboutIcon("shop.com", type), type).toBe("envelope");
  expect([aboutIcon(KEY, "deck"), aboutIcon(KEY, "searchAd"), aboutIcon(KEY, "jobPost")]).toEqual(["presentation-screen", "rectangle-ad", "briefcase"]);
  // Every type has one, and a type this version doesn't know still draws something.
  for (const { id } of TYPES) expect(aboutIcon("shop.com", id === "website" ? null : id), id).toBeTruthy();
  expect(aboutIcon("shop.com", "somethingNew")).toBe("file-lines");
});
