// Large older tests aren't always read. Each place whose numbers miss some says so in one sentence, and only then.
import { beforeEach, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const answers: Record<string, unknown> = {};
let tab = 0;
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app/admin" }));
vi.mock("server-only", () => ({}));
// Admin opens on its first tab, and a static page can't be clicked.
vi.mock("react", async (original) => { const react = await original<typeof import("react")>(); return { ...react, useState: (first: unknown) => react.useState(first === "accounts" && tab ? "claude" : first) }; });
vi.mock("@/lib/call", () => ({ useData: (fn: string, args: unknown) => ({ data: args ? answers[fn] : undefined, error: undefined }), useAct: () => ({ busy: false, error: null, act: async () => true }), call: async () => null, refresh: () => {} }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "member", me: { staff: true } }) }));
const { CheckHistory } = await import("./report-technical-extra"), { Benchmarks, SiteContext } = await import("./report-overview-extra"), { Admin } = await import("./admin");
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
beforeEach(() => { for (const k of Object.keys(answers)) delete answers[k]; tab = 0; });

test("check history", () => {
  const one = { uuid: "a", date: 1, pages: 1, checks: { c: "pass" } }, two = { ...one, uuid: "b", date: 2, checks: { c: "fail" } };
  const show = (o: object) => { answers["checks.history"] = { checks: [{ id: "c", area: "seo", title: "Title" }], tests: [one, two], ...o }; return text(<CheckHistory host="a.example" uuid="b" />); };
  expect(show({ more: true })).toContain("There are older tests that aren’t shown.");
  expect(show({ more: false })).not.toContain("older tests");
  // Too large to read even two: it doesn't just disappear.
  expect(show({ tests: [two], more: true })).toContain("There are older tests that aren’t shown.");
  expect(show({ tests: [two], more: false })).toBe("");
});
test("the comparison with other sites", () => {
  const show = (others: { host: string; grade: number }[], cut: boolean) => text(<Benchmarks host="a.example" grade={70} others={others} cut={cut} />), says = "Some older tests aren’t counted here, so a website may be missing.";
  expect(show([{ host: "b.example", grade: 80 }], true)).toContain(says);
  expect(show([{ host: "b.example", grade: 80 }], false)).not.toContain(says);
  expect(show([], true)).toContain(says);
});
test("the grade over time", async () => {
  const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: import("@climbos/engine").Run };
  const show = (more: boolean) => { answers["insights.site"] = { history: [{ uuid: "a", date: 1, score: 70, audience: null }, { uuid: "b", date: 2, score: 74, audience: null }], notes: [], others: [], more, othersMore: false }; return text(<SiteContext run={run} info={{ uuid: "b", date: 2, host: "a.example" } as never} />); };
  expect(show(true)).toContain("The newest full tests of a.example, with the changes your team marked.");
  expect(show(true)).toContain("There are older tests that aren’t shown.");
  expect(show(false)).toContain("Every full test of a.example, with the changes your team marked.");
  expect(show(false)).not.toContain("older tests");
});
test("Admin's counts", () => {
  const show = (more: boolean) => { answers["admin.overview"] = { running: 5, queued: 200, more, money: null }; return text(<Admin />); };
  expect(show(true)).toContain("5 tests running, 200 waiting, and more");
  expect(show(false)).not.toContain("and more");
});
