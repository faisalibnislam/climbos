// The document types can be started from the API, the MCP and the assistant. New test offers each once it has a form (NO_FORM in lib/test-types.ts).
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

describe("the document types", () => {
  test("every way in takes them", () => {
    expect(COMING).toEqual([]);
    for (const type of DOCS) {
      expect([type, start(type), testType(type)]).toEqual([type, true, type]);
      for (const file of ["../app/api/mcp/route.ts", "./assistant.ts"]) expect(readFileSync(new URL(file, import.meta.url), "utf8")).toContain(`"${type}"`);
    }
    expect(["website", "sequence", "toString"].map(start)).toEqual([false, false, false]);
    expect(TYPE_GROUPS.flatMap((g) => g.types.map((t) => t.id)).sort()).toEqual(TYPES.map((t) => t.id).sort());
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
