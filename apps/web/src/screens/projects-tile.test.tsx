// Which tests a project's own grade and trend come from.
import { describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("a project's own grades", () => {
  test("are its website tests' grades; page tests keep theirs in the list only", async () => {
    const { websiteGrades } = await import("./projects");
    const tests = [{ uuid: "p1", score: 30, subject: "page" }, { uuid: "s2", score: null, subject: null }, { uuid: "again", score: 10, retest: true }, { uuid: "quick", score: 20, kind: "quick" }, { uuid: "s1", score: 80, subject: null }, { uuid: "old", score: 70 }].map((t) => ({ status: "finished", ...t }));
    expect(websiteGrades(tests).map((t) => t.uuid)).toEqual(["s1", "old"]);
    // With nothing but small tests, theirs are what there is.
    expect(websiteGrades(tests.slice(0, 4)).map((t) => t.uuid)).toEqual(["again", "quick"]);
  });
});
