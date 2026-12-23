import { expect, test, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app", redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
import { rising, stairs } from "@/ui/hill";
import type { Site } from "./projects";
import { hillNews, moved, onHill } from "./websites-hill";

const site = (host: string, o: Partial<Site> = {}) => ({ host, grade: 70, trend: [70], problems: 0, running: false, archived: false, pinned: false, competitor: false, latest: { date: 1 }, ...o }) as unknown as Site;

test("at most five stand on the hill, pinned ones and the newest first, the lowest grade lowest", () => {
  const all = [...Array.from({ length: 8 }, (_, n) => site(`${n}.com`, { grade: 90 - n * 5, latest: { date: n } } as Partial<Site>)), site("pinned.com", { pinned: true, grade: 95, latest: { date: 0 } } as Partial<Site>), site("old.com", { archived: true, latest: { date: 99 } } as Partial<Site>), site("rival.com", { competitor: true, latest: { date: 99 } } as Partial<Site>)];
  expect(onHill(all).map((s) => s.host)).toEqual(["7.com", "6.com", "5.com", "4.com", "pinned.com"]);
});
test("a website without a grade starts at the bottom", () => expect(onHill([site("a.com", { grade: 10 }), site("b.com", { grade: null })]).map((s) => s.host)).toEqual(["b.com", "a.com"]));
test("the news is what runs, then what slipped, then what is open, with one website to open next", () => {
  const down = site("down.com", { trend: [80, 74.4], problems: 2 }), open = site("open.com", { problems: 9 }), run = site("run.com", { running: true });
  expect(hillNews([down, open, run])).toMatchObject({ title: "People are on run.com now", next: { host: "run.com" } });
  expect(hillNews([down, open])).toMatchObject({ title: "down.com slipped 6 points", next: { host: "down.com" } });
  expect(hillNews([open, site("b.com", { problems: 3 })])).toMatchObject({ title: "12 problems to fix", next: { host: "open.com" } });
  expect(hillNews([site("one.com", { problems: 1 })]).title).toBe("One problem to fix");
  expect(hillNews([site("fine.com")])).toMatchObject({ title: "Everything is holding up", next: null });
});
test("a change needs two tests", () => { expect(moved({ trend: [70] })).toBeNull(); expect(moved({ trend: [70.4, 69.6] })).toBe(0); expect(moved({ trend: [60, 71] })).toBe(11); });
test("stairs go up, down and level without a broken corner", () => {
  expect(rising(3, 0.8, 0.4)).toEqual([0.8, 0.6000000000000001, 0.4]); expect(rising(1)).toHaveLength(1);
  const d = stairs([[0, 300], [100, 200], [200, 260], [300, 260]], 30, 400, 320);
  expect(d).toBe("M-9 329V300H70Q100 300 100 270V230Q100 200 130 200H170Q200 200 200 230V230Q200 260 230 260H300H409V329Z"); expect(d).not.toContain("NaN");
});
test("old links to New test go to its own address, and nothing else is passed on", async () => {
  const { default: Page } = await import("../app/(app)/app/page");
  await expect(Page({ searchParams: Promise.resolve({ repeat: "week", evil: "1" }) })).rejects.toThrow("redirect /app/new?repeat=week");
  await expect(Page({ searchParams: Promise.resolve({ evil: "1" }) })).resolves.toBeTruthy();
});
test("a test that hasn’t begun is never called running, and one that waits long asks for a look", () => {
  const at = Date.UTC(2026, 11, 23, 12), wait = (ago: number) => site("wait.com", { running: true, latest: { date: at - ago, status: "queued", uuid: "u1", pair: null } } as unknown as Partial<Site>);
  expect(hillNews([wait(60_000)], at)).toMatchObject({ title: "A test of wait.com is about to start", next: { label: "Open the test", href: "/app/tests/u1" } });
  const late = hillNews([wait(30 * 3_600_000), site("down.com", { trend: [80, 70] })], at);
  expect(late).toMatchObject({ title: "A test of wait.com hasn’t started", next: { label: "See why", href: "/app/tests/u1" } }); expect(late.text).toContain("waiting since");
});
