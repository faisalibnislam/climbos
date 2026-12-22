// What the Delete dialog of a website says before anything goes.
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { deleteText } = await import("./projects");

test("says that a schedule is turned off, only when the website has one", () => {
  const site = (host: string, nextAt: number | null) => ({ host, nextAt });
  expect(deleteText(["a.example"], 1, [site("a.example", null), site("b.example", 5)])).toBe("This deletes 1 test and its report for the whole team, and the problems followed on this website. It can’t be undone.");
  expect(deleteText(["a.example"], 2, [site("a.example", 5)])).toBe("This deletes 2 tests and their reports for the whole team, and the problems followed on this website. Its schedules are turned off. It can’t be undone.");
  expect(deleteText(["a.example", "b.example"], 2, [site("a.example", null), site("b.example", 5)])).toContain("followed on these websites. Their schedules are turned off. It can’t");
  expect(deleteText(["a.example"], 1, undefined)).toContain("Any schedules are turned off.");
});
