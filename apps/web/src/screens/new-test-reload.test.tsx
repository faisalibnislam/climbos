// @vitest-environment happy-dom
// New test after its page was loaded again: the form the person was in, at the step they were in. Loading the modules anew is what a reload does to them, so app.ts isn't mocked: vitest keeps what is. Nothing here reaches the cloud.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { costsOf } from "@/lib/costs";
import type { Draft } from "./app";

vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ user: "u1", team: "t1", works: new Map<string, unknown>() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => false, useMacInfo: () => null, useMacSignIns: () => ({ hosts: [], again: () => {} }) }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: async () => ({ unread: true, about: "" }), refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": TEAM, "runs.sets": [], "credits.balance": { balance: 5_000_000 }, "assets.mayTest": { on: true }, "media.about": { ready: true, links: true } } as Record<string, unknown>)[fn] : undefined, error: undefined }),
}));
// happy-dom has no database. The real one was tried in a real browser.
vi.mock("@/lib/works", async (original) => ({ ...(await original<object>()), keepWorks: async (place: string, all: unknown[]) => { at.works.set(place, all); return true; }, keptWorks: async (place: string) => at.works.get(place) ?? null }));

const url = (search: string) => window.history.replaceState(null, "", `/app/new${search}`), wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const load = async () => { vi.resetModules(); const dom = await import("./dom.fixture"), app = await import("./app"), types = await import("./new-test-types"), { NewTest } = await import("./new-test"); return { ...dom, ...app, ...types, open: async () => { await dom.draw(<app.AppContext value={{ team: at.team, role: "member", me: { id: at.user, staff: false } } as never}><NewTest /></app.AppContext>); await wait(); } }; };
type Page = Awaited<ReturnType<typeof load>>;
let page: Page;
/** Closes the page as a reload does, and opens the same address again. */
const reload = async () => { await act(async () => { window.dispatchEvent(new Event("pagehide")); }); await page.clear(); page = await load(); await page.open(); };
const begin = async (make: (p: Page) => Draft, search = "") => { url(search); page = await load(); page.draft.now = make(page); await page.open(); };
const step = () => Number(document.querySelector("[aria-current=step]")!.textContent!.match(/Step (\d)/)![1]), box = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]:is(input, textarea)`);
beforeEach(() => { sessionStorage.clear(); at.works.clear(); at.user = "u1"; at.team = "t1"; });
afterEach(async () => { await page.clear(); });

test("a website form comes back at its step, with the address, the people and the limit", async () => {
  await begin(({ blank }) => blank()); await page.type("Website", "larkmoor.example"); page.draft.now = { ...page.draft.now, count: 5, limit: 7 };
  url("?step=3"); await reload();
  expect(step()).toBe(3); expect(page.said()).toContain("larkmoor.example"); expect(page.draft.now).toMatchObject({ address: "larkmoor.example", count: 5, limit: 7 });
});
test("an email comes back as an email, with what was typed for it and for other types", async () => {
  await begin(({ blank, pickType }) => pickType({ ...pickType(blank(), "page"), subject: { type: "page", title: "Menu", text: "Soup", files: [] } }, "newsletter"));
  await page.type("Subject line", "Spring sale"); await reload();
  expect(box("Subject line")!.value).toBe("Spring sale"); expect(page.draft.now.others?.page?.text).toBe("Soup");
});
test("an idea comes back from the browser’s own database, which keeps its text", async () => {
  await begin(({ blank, pickType }) => ({ ...pickType(blank(), "idea"), subject: { type: "idea", title: "Lunch box", text: "Warm lunches brought to schools", files: [], fields: { form: "pricing" } } }), "?step=3");
  await wait(700); await reload();
  expect(step()).toBe(3); expect(page.draft.now.type).toBe("idea"); expect(page.draft.now.subject).toMatchObject({ title: "Lunch box", text: "Warm lunches brought to schools", fields: { form: "pricing" } });
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Warm lunches");
});
test("a form that was started again from a test keeps knowing which, and still gets its text back", async () => {
  await begin(({ blank, pickType }) => ({ ...pickType(blank(), "idea"), again: "r9", subject: { type: "idea", title: "", text: "Warm lunches", files: [], fields: { form: "idea" } } }));
  await wait(700); await reload();
  expect(page.draft.now.again).toBe("r9"); expect(page.draft.now.subject?.text).toBe("Warm lunches");
});
test("a file that had arrived is still there, and one that hadn't says that it has to be chosen again", async () => {
  await begin(({ blank, pickType }) => ({ ...pickType(blank(), "page"), subject: { type: "page", title: "", text: "", files: [{ key: "a", id: "asset-a", name: "menu.png", mime: "image/png", size: 9, progress: 1 }, { key: "b", name: "back.png", mime: "image/png", size: 9, progress: 0.4 }] } }));
  await reload();
  expect(page.draft.now.subject!.files.map((f) => [f.name, Boolean(f.id), f.error])).toEqual([["menu.png", true, undefined], ["back.png", false, "Choose this file again. It hadn’t arrived when the page was loaded again."]]);
  expect(page.said()).toContain("Choose this file again."); expect(page.said()).toContain("Remove the files that can’t be used.");
});
test("a film whose small copy hadn't arrived is asked for by its name", async () => {
  at.works.set("u1:t1:video", [{ title: "Five dinners", fields: { form: "youtube" }, name: "dinners.mov", media: null }]);
  await begin(({ blank, pickType }) => pickType(blank(), "video")); await reload();
  expect(page.said()).toContain("Add dinners.mov again. Files aren’t kept in this browser."); expect(page.find("button", "Add dinners.mov again.")).toBeDefined();
});
test("what another page of the app or a link asks for goes before what was kept", async () => {
  await begin(({ blank }) => ({ ...blank(), address: "larkmoor.example", task: "Find tea" })); await reload(); await page.clear();
  page = await load(); page.draft.now = { ...page.blank(), address: "umberfield.com" }; await page.open(); expect(box("Website")!.value).toBe("umberfield.com");
  await page.clear(); url("?versions=https%3A%2F%2Fa.com&with=https%3A%2F%2Fb.com"); page = await load(); await page.open();
  expect(page.draft.now).toMatchObject({ kind: "versions", address: "https://a.com", other: "https://b.com" });
  // Loaded again at that link, what was changed since stays.
  await page.type("Website", "https://c.com"); await reload(); expect(page.draft.now).toMatchObject({ kind: "versions", address: "https://c.com" });
});
test("nobody else, no other team and nobody after a sign-out sees it", async () => {
  await begin(({ blank }) => ({ ...blank(), address: "larkmoor.example" })); await reload(); expect(box("Website")!.value).toBe("larkmoor.example");
  await act(async () => { window.dispatchEvent(new Event("pagehide")); }); await page.clear();
  for (const other of [{ user: "u2" }, { team: "t2" }]) { Object.assign(at, { user: "u1", team: "t1" }, other); page = await load(); await page.open(); expect(box("Website")!.value).toBe(""); await page.clear(); }
  Object.assign(at, { user: "u1", team: "t1" }); page = await load(); await page.open(); expect(box("Website")!.value).toBe("larkmoor.example");
  const { forgetWorks } = await import("@/lib/works-kept"); void forgetWorks("u1"); await reload();
  expect(box("Website")!.value).toBe(""); expect(JSON.stringify({ ...sessionStorage })).not.toContain("larkmoor");
});
