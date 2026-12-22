import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, test, vi } from "vitest";
import type { Args, Result } from "@climbos/cloud/client";
import { KINDS } from "@climbos/engine";
import { direct } from "@/server/actions";
import { MOST, NAME, PROBLEMS, logged, READS_WHAT, SOURCES, type Origin, type Provider, type Taken } from "./connect";

vi.mock("server-only", () => ({}));

const all = Object.keys(NAME) as Provider[];

describe("the accounts a team can connect", () => {
  test("every type that can be filled from one is a real type", () => {
    for (const [type, from] of Object.entries(SOURCES)) { expect(Object.hasOwn(KINDS, type), type).toBe(true); expect(all).toContain(from); }
    expect(SOURCES.website).toBeUndefined();
  });
  test("each says what is read, and that nothing is changed", () => {
    expect(READS_WHAT.gmail.never).toBe("climbOS can’t send, delete or change anything in your mailbox.");
    for (const p of all) { expect(READS_WHAT[p].reads).toHaveLength(3); expect(READS_WHAT[p].never).toMatch(/^climbOS can’t /); }
    for (const p of ["googleAds", "meta"] as const) expect(READS_WHAT[p].never).toContain("never reads what it cost");
    // Every number the results read is named before anyone connects.
    expect(READS_WHAT.googleAds.reads[2]).toMatch(/shown.*clicked.*conversions/);
    expect(READS_WHAT.meta.reads[2]).toMatch(/shown.*clicked.*engagements/);
  });
  test("a redirect may carry only these problems", () => {
    expect(Object.keys(PROBLEMS)).toEqual(["cancelled", "provider", "session", "forbidden", "slow_down", "expired", "other_person", "no_permission", "full", "off", "offline", "failed"]);
  });
  test("a link that was used already doesn't say that nothing was connected: a page loaded twice may have connected it the first time", () => {
    expect(PROBLEMS.expired).toBe("That link was used already or took too long. If the account isn’t listed below, connect it again.");
  });
  test("an import has the shape the cloud answers with", () => {
    expectTypeOf<Result<"web", "gmail.take">>().toExtend<Taken>(); expectTypeOf<Taken>().toExtend<Result<"web", "gmail.take">>();
    expectTypeOf<Result<"web", "googleAds.take">>().toExtend<Taken>(); expectTypeOf<Taken>().toExtend<Result<"web", "googleAds.take">>();
    expectTypeOf<Result<"web", "meta.takePost">>().toExtend<Taken>(); expectTypeOf<Taken>().toExtend<Result<"web", "meta.takePost">>();
    expectTypeOf<Args<"web", "origins.remember">["origin"]>().toEqualTypeOf<Origin>();
  });
  test("a browser may call every connection function but the one that finishes a sign-in", () => {
    const here = direct.filter((f) => /^(connections|gmail|googleAds|meta|origins)\./.test(f));
    expect(here).toHaveLength(22);
    expect(here).not.toContain("connections.finish");
  });
  test("History says what happened to a connection in words, and leaves every other line alone", () => {
    const codes = ["connect", "disconnect", "disconnectElsewhere", "revokeUnconfirmed"];
    for (const p of all) {
      const said = codes.map((c) => logged(`connections.${c} ${p}`));
      for (const line of said) { expect(line).toContain(p === "meta" ? "Meta" : p === "gmail" ? "Gmail" : "Google Ads"); expect(line).not.toContain("connections."); }
      expect(new Set(said).size).toBe(codes.length);
    }
    expect(logged("connections.disconnectElsewhere meta")).toBe("The Meta account was disconnected, because someone disconnected the same account somewhere else on climbOS");
    expect(logged("connections.switch gmail off")).toBe("Switched Gmail connections off");
    expect(logged("connections.cleared gmail refused")).toBe("Cleared an ended Gmail account from the list after 30 days. Google had ended climbOS’s access");
    expect(logged("connections.cleared meta expired")).toBe("Cleared an ended Meta account from the list after 30 days. climbOS’s access had run out");
    for (const other of ["connections.cleared gmail", "connections.connect gmail refused", "Left the team", "connections.connect tiktok", "connections.toString meta", "connections.connect toString"]) expect(logged(other)).toBe(other);
  });
});
test("the most accounts of a kind is the cloud's number", () => {
  const cloud = readFileSync(new URL("../../../cloud/convex/providers.ts", import.meta.url), "utf8");
  expect(Number(/MOST_PER_PROVIDER = (\d+)/.exec(cloud)?.[1])).toBe(MOST);
  expect(PROBLEMS.full).toBe(`A team can connect ${MOST} accounts of each kind. Disconnect one first.`);
});
