import { beforeEach, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/call", () => ({ useData: () => at, useAct: () => ({ busy: false, error: null, act: async () => true }), call: async () => null, refresh: () => {} }));
vi.mock("./app", () => ({ useApp: () => ({ team: "t1" }) }));
const { PublicLinks } = await import("./settings-public");
const link = (n: number, more: object = {}) => ({ id: `r${n}`, kind: "report", title: `Problem ${n}`, on: "shop.com", url: `https://climbos.test/r/${n}`, by: "Ann", at: Date.UTC(2026, 11, 24), some: false, ...more });
const page = () => renderToStaticMarkup(<PublicLinks />);
beforeEach(() => { at.data = undefined; at.error = undefined; });

test("says what is public, on which website, by whom, and how to stop it", () => {
  at.data = { more: false, links: [link(1, { some: true }), link(2, { kind: "study", title: null, by: null })] }; const html = page();
  expect(html).toContain('href="/app/tests/r1"'); expect(html).toContain("shop.com · Only some parts · Shared"); expect(html).toContain("by Ann");
  expect(html).toContain('href="/app/studies/r2"'); expect(html).toContain(">shop.com</a>"); expect(html).toContain("All audiences");
  expect(html.match(/Stop sharing…/g)).toHaveLength(2); expect(html).toContain("Copy link");
});
test("shows five, and the rest when asked", () => {
  at.data = { more: false, links: [1, 2, 3, 4, 5, 6, 7].map((n) => link(n)) }; const html = page();
  expect(html).toContain("Problem 5"); expect(html).not.toContain("Problem 6"); expect(html).toContain("Show all 7");
});
test("with nothing shared it says so, and while it looks it says that", () => {
  expect(page()).toContain("Looking for shared reports"); at.data = { more: false, links: [] }; expect(page()).toContain("Nothing is public.");
});
test("says which links ask for a password, and until when each works", () => {
  const access = (last: object | null, password = false) => ({ access: { password, last, download: false } });
  at.data = { more: false, links: [link(1, access({ day: "2027-01-31", zone: "UTC", over: false }, true)), link(2, access({ day: "2026-12-01", zone: "UTC", over: true }))] }; const html = page();
  expect(html).toMatch(/Password · Until [^·]*2027 · Shared/); expect(html).toMatch(/Off since [^·]*2026 ended · Shared/);
});
test("a design review is named as the council's and leads to its own page", () => {
  at.data = { more: false, links: [link(1, { kind: "council" }), link(2, { kind: "review" })] }; const html = page();
  expect(html).toContain('href="/app/council/reviews/r1"'); expect(html).toContain("Review by the Design council"); expect(html).toContain('href="/app/critics/reviews/r2"'); expect(html.match(/Review by the marketing critics/g)).toHaveLength(1);
});
