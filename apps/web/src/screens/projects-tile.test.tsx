// Which tests a project's own grade and trend come from.
import { describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("a project's own grades", () => {
  test("are its website tests' grades; page tests keep theirs in the list only", async () => {
    const { websiteGrades } = await import("./projects");
    const tests = [{ uuid: "p1", score: 30, subject: "page" }, { uuid: "s2", score: null, subject: null }, { uuid: "s1", score: 80, subject: null }, { uuid: "old", score: 70 }];
    expect(websiteGrades(tests).map((t) => t.uuid)).toEqual(["s1", "old"]);
  });
});
