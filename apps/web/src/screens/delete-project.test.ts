// What the Delete dialog of a website says before anything goes.
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { deleteText } = await import("./projects");

test("says that a schedule is turned off, only when the website has one", () => {
  const site = (host: string, nextAt: number | null) => ({ host, nextAt });
  expect(deleteText(["a.example"], 1, [site("a.example", null), site("b.example", 5)])).toBe("This deletes 1 test and its report for the whole team, and the problems followed on this project, with the notes about it. It can’t be undone.");
  expect(deleteText(["a.example"], 2, [site("a.example", 5)])).toBe("This deletes 2 tests and their reports for the whole team, and the problems followed on this project, with the notes about it. Its schedules are turned off. It can’t be undone.");
  expect(deleteText(["a.example", "b.example"], 2, [site("a.example", null), site("b.example", 5)])).toContain("followed on these projects, with the notes about them. Their schedules are turned off. It can’t");
  expect(deleteText(["a.example"], 1, undefined)).toContain("Any schedules are turned off.");
});
test("says that a watch of the website ends", () => {
  const site = (host: string, watched: boolean) => ({ host, nextAt: 5, watched });
  expect(deleteText(["a.example"], 1, [site("a.example", true)])).toContain("with the notes about it. Its competitor watch and any schedules are turned off. It can’t");
  expect(deleteText(["a.example", "b.example"], 2, [site("a.example", true), site("b.example", false)])).toContain("Their competitor watches and any schedules are turned off.");
  expect(deleteText(["b.example"], 1, [site("a.example", true), site("b.example", false)])).toContain("Its schedules are turned off.");
});
test("names what the Design council loses with it, beside the critics or alone", () => { expect(deleteText(["a.example"], 1, [], ["critics", "council"])).toContain("Its reviews by the marketing critics and the Design council and its business brief are deleted too."); expect(deleteText(["a.example"], 1, [], ["council"])).toContain("Its reviews by the Design council are deleted too."); });
test("names what Marketing critics loses with it, for a team that has it", () => {
  expect(deleteText(["a.example"], 1, [], ["critics"])).toContain("Its reviews by the marketing critics and its business brief are deleted too. It can’t"); expect(deleteText(["a.example"], 1, [])).not.toContain("critics"); expect(deleteText(["a.example"], 1, [], ["voice"])).toContain("So is what Customer voice made for it.");
});
