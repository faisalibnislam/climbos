import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGETS_FILE, classify, mainPages, overBudget, parseArgs } from "../scripts/perf-check.mjs";

describe("perf check", () => {
  it("tells climbOS's processes apart", () => {
    expect(classify("/Applications/climbOS.app/Contents/MacOS/climbos-mac")).toBe("shell");
    expect(classify("/x/climbOS.app/Contents/MacOS/node --max-semi-space-size=4 /x/Resources/dist-engine/main.mjs")).toBe("engine");
    expect(classify("next-server (v16.4.6) ")).toBe("interface");
    expect(classify("/x/node /x/dist-engine/duck-child.mjs")).toBe("duckdb");
    expect(classify("/x/src-tauri/target/release/climbos-dirhost")).toBe("duckdb");
    expect(classify("/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent")).toBe("webcontent");
    expect(classify("/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU")).toBe("webkit");
  });

  it("visits every area's first page", () => {
    const pages = mainPages("acme");
    expect(pages.at(-1)).toBe("/app/acme");
    expect(pages).toContain("/app/acme/leads/companies");
    expect(pages).toContain("/admin");
  });

  it("reads its options", () => {
    expect(parseArgs([])).toMatchObject({ app: null, idle: 30, soak: 10, pages: 2, budget: true, keep: false });
    expect(parseArgs(["--soak", "0", "--heap", "--no-budget"])).toMatchObject({ soak: 0, heap: true, keep: true, budget: false });
  });

  it("names every reading over its budget", () => {
    const budgets = { app: { launchMs: { firstWindow: 1000, ready: 6000 }, idleMB: { total: 500, engine: 300 }, pagesMB: { total: 700 }, soakGrowthMB: { total: 60 } } };
    const ok = { mode: "app", launch: { firstWindow: 600, ready: 4000 }, idle: { total: 480, parts: { engine: 260 } }, pages: { total: 650, parts: {} }, soak: { growth: { total: 20 } } };
    expect(overBudget(ok, budgets)).toEqual([]);
    const bad = { ...ok, launch: { firstWindow: 1500, ready: 4000 }, idle: { total: 520, parts: { engine: 320 } }, soak: { growth: { total: 90 } } };
    expect(overBudget(bad, budgets)).toEqual(["launch firstWindow (ms): 1500 > 1000", "idle total (MB): 520 > 500", "idle engine (MB): 320 > 300", "soak growth total (MB): 90 > 60"]);
    // The engine-alone run is judged by its own budgets only.
    expect(overBudget({ ...bad, mode: "engine" }, budgets)).toEqual([]);
  });

  it("has budgets for the app and the engine alone", () => {
    const budgets = JSON.parse(readFileSync(BUDGETS_FILE, "utf8"));
    expect(BUDGETS_FILE).toBe(join(__dirname, "..", "perf-budgets.json"));
    for (const mode of ["app", "engine"]) expect(budgets[mode].idleMB.total).toBeGreaterThan(0);
    expect(budgets.app.launchMs.firstWindow).toBeGreaterThan(0);
  });
});
