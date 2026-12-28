// The document types can be started from the API, the MCP and the assistant. New test offers each too.
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { COMING, KINDS, personas, type SubjectType } from "@climbos/engine";
import { TYPE_GROUPS, typeLook, TYPES } from "@/lib/test-types";
import { MORE_SHOWS } from "@/lib/more-words";
import { icons } from "@/ui/icons";

vi.mock("server-only", () => ({}));
const { persona, startInput } = await import("./tests");
const { testType } = await import("./people");

const DOCS = ["deck", "proposal", "onePager", "pressRelease", "jobPost"] as const;
const start = (type: string) => startInput.safeParse({ url: "https://example.com", subject: { type, title: "Larkfield", text: "Words" } }).success;

describe("the document types", () => {
  test("every way in takes them", () => {
    for (const type of DOCS) expect(COMING).not.toContain(type);
    for (const type of DOCS) {
      expect([type, start(type), testType(type)]).toEqual([type, true, type]);
      for (const file of ["../app/api/mcp/route.ts", "./assistant.ts"]) expect(readFileSync(new URL(file, import.meta.url), "utf8")).toContain(`"${type}"`);
    }
    expect(["website", "campaign", "toString"].map(start)).toEqual([false, false, false]);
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

test("the types of phase 6 have a name and an icon, and every way in takes them, New test too", () => {
  const seven = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"] as const;
  for (const type of seven) expect(COMING).not.toContain(type);
  expect(seven.map((t) => typeLook(t).title)).toEqual(["Email sequence", "Product email", "App listing", "Video title and thumbnail", "AI answer", "Brand voice", "Support replies"]);
  for (const type of seven) {
    expect(icons[typeLook(type).icon]).toHaveLength(2);
    expect([type, typeLook(type).icon === "file-lines", start(type), testType(type) === type, TYPES.some((t) => t.id === type)]).toEqual([type, false, true, true, true]);
    expect(typeLook(type).short!.length).toBeLessThanOrEqual(20);
    // The assistant sends what it is told to Claude, so support replies start only where personal details are taken out first.
    for (const file of ["../app/api/mcp/route.ts", "./assistant.ts"]) expect([file, readFileSync(new URL(file, import.meta.url), "utf8").includes(`"${type}", `) || readFileSync(new URL(file, import.meta.url), "utf8").includes(`"${type}"]`)]).toEqual([file, file !== "./assistant.ts" || type !== "support"]);
  }
  // The server says these without React, so it has words of its own.
  for (const type of ["appListing", "youtube"] as const) expect(MORE_SHOWS[type]).toBe(typeLook(type).shows);
});

test("a team can give someone a screen reader", () => {
  expect(persona.safeParse({ ...personas[0], need: "screenReader" }).success).toBe(true);
});

// That each is really taken, with what it needs, is in api-start, writing-start, media-start and ideas-start.
test("every type the engine knows is offered, and none waits", () => {
  expect(COMING).toEqual([]);
  for (const type of (Object.keys(KINDS) as SubjectType[]).filter((t) => t !== "website")) expect([type, testType(type), TYPES.some((t) => t.id === type)]).toEqual([type, type, true]);
});
test("the assistant sends people to New test for them, once they can be started, and names none of them before", async () => {
  const says = async (on: string) => { vi.stubEnv("CLIMBOS_COMING", on); vi.resetModules(); const { SYSTEM } = await import("./assistant"); vi.unstubAllEnvs(); return SYSTEM.includes("Stories, scripts, articles, videos, songs"); };
  expect(await says("1")).toBe(true);
  if (COMING.length) expect(await says("")).toBe(false);
});
