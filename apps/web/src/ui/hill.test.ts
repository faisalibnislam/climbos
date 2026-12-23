import { expect, test, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app", redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
import { rising, stairs } from "./hill";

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
