// A shared link serves only the screenshots its visible parts show.
import { describe, expect, test } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { completed, type Run } from "@climbos/engine";
import { mayServe, picturesShown } from "./share-images";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as Run;
const steps = completed(run).flatMap((v) => v.steps.map((s) => s.screenshot));

describe("a shared link's screenshots", () => {
  test("every part shown: every picture may be served", () => {
    expect(picturesShown(run, null)).toBeNull();
    expect(picturesShown(run, ["overview", "findings", "compare", "groups", "visitors", "technical", "questions"])).toBeNull();
  });
  test("visitors hidden: their steps' screenshots aren't served, the findings' own still are", () => {
    const withVisitors = picturesShown(run, ["findings", "visitors"])!, findingsOnly = picturesShown(run, ["findings"])!, technical = picturesShown(run, ["technical"])!;
    expect(steps.every((s) => withVisitors.has(s))).toBe(true);
    expect(findingsOnly.size).toBeGreaterThan(0);
    expect(findingsOnly.size).toBeLessThan(new Set(steps).size);
    expect(technical.size).toBe(0);
  });
  test("a refused name is refused, and the report is read once a minute, not once per picture", async () => {
    let reads = 0;
    const load = async () => { reads++; return { run, parts: ["technical"] }; };
    expect(await mayServe("k1", steps[0]!, load)).toBe(false);
    expect(await mayServe("k1", steps[1]!, load)).toBe(false);
    expect(reads).toBe(1);
    expect(await mayServe("k2", steps[0]!, async () => "all" as const)).toBe(true);
    expect(await mayServe("k3", steps[0]!, async () => null)).toBe(false);
  });
});
