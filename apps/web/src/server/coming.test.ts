// A type whose start doesn't exist yet is known by its words and offered nowhere: not in New test, the API, the MCP or the assistant.
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { COMING, personas, type SubjectType } from "@climbos/engine";
import { TYPE_GROUPS, typeLook, TYPES } from "@/lib/test-types";
import { icons } from "@/ui/icons";

vi.mock("server-only", () => ({}));
const { persona, startInput } = await import("./tests");
const { testType } = await import("./people");

const DOCS = ["deck", "proposal", "onePager", "pressRelease", "jobPost"] as const;
const start = (type: string) => startInput.safeParse({ url: "https://example.com", subject: { type, title: "Larkfield", text: "Words" } }).success;

describe("types that are coming", () => {
  test("no way in takes one", () => {
    for (const type of COMING) {
      expect([type, start(type), testType(type)]).toEqual([type, false, undefined]);
      expect(TYPES.map((t) => t.id)).not.toContain(type);
      expect(TYPE_GROUPS.flatMap((g) => g.types.map((t) => t.id))).not.toContain(type);
      for (const file of ["../app/api/mcp/route.ts", "./assistant.ts"]) expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toContain(`"${type}"`);
    }
    expect([start("page"), testType("page")]).toEqual([true, "page"]);
  });

  test("each has its name, icon and a note that fits", () => {
    expect(DOCS.map((t) => typeLook(t).title)).toEqual(["Deck", "Proposal", "One-pager", "Press release", "Job post"]);
    for (const type of DOCS as readonly SubjectType[]) {
      const look = typeLook(type);
      expect(icons[look.icon]).toHaveLength(2);
      expect(look.icon).not.toBe("file-lines");
      expect(look.short!.length).toBeLessThanOrEqual(20);
    }
  });
});

test("a team can give someone a screen reader", () => {
  expect(persona.safeParse({ ...personas[0], need: "screenReader" }).success).toBe(true);
});
