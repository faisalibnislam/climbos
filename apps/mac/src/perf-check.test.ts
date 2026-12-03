import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGETS_FILE, classify, mainPages, overBudget, parseArgs, socketDir, webkitPidsIn } from "../scripts/perf-check.mjs";

describe("perf check", () => {
  it("tells climbOS's processes apart", () => {
    expect(classify("/Applications/climbOS.app/Contents/MacOS/climbos-mac")).toBe("shell");
    // A Node engine (1.0-1.2) would count as "engine", whose budget is 0 since 1.5.00.
    expect(classify("/x/climbOS.app/Contents/MacOS/node --max-semi-space-size=4 /x/Resources/dist-engine/main.mjs")).toBe("engine");
    expect(classify("/x/climbOS.app/Contents/MacOS/node")).toBe("engine");
    expect(classify("next-server (v16.4.6) ")).toBe("interface");
    expect(classify("/x/node /x/dist-engine/duck-child.mjs")).toBe("duckdb");
    expect(classify("/x/src-tauri/target/release/climbos-dirhost")).toBe("duckdb");
    expect(classify("/Applications/climbOS.app/Contents/Resources/postgres/bin/postgres -D /x/postgres")).toBe("postgres");
    expect(classify("postgres: climbos_app climbos [local] idle")).toBe("postgres");
    expect(classify("postgres: checkpointer ")).toBe("postgres");
    expect(classify("/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent")).toBe("webcontent");
    expect(classify("/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU")).toBe("webkit");
  });

  it("counts only the WebKit processes launchd lists for the app", () => {
    const out = [
      "pid/33543 = {",
      "\tendpoints = {",
      "\t\t       0      - \tcom.apple.WebKit.WebContent",
      "\t\t   33743      - \tcom.apple.WebKit.WebContent.F4EC5684-0513-4964-BC2C-F5E011B42EEC",
      "\t\t   33584      - \tcom.apple.WebKit.Networking.F403EF9C-5173-4D20-B923-2874483A3896",
      "\t\t   33582      - \tcom.apple.WebKit.GPU.BDE92471-F03D-4FC8-8CAE-E4B5CB67090B",
      "\t\t   33600      - \tcom.apple.SomethingElse.1234",
      "\t\tcom.apple.WebKit.WebContent.CaptivePortal",
    ].join("\n");
    expect([...webkitPidsIn(out)].sort()).toEqual([33582, 33584, 33743]);
    expect(webkitPidsIn("nothing here").size).toBe(0);
  });

  it("visits every area's first page", () => {
    const pages = mainPages("acme");
    expect(pages.at(-1)).toBe("/app/acme");
    expect(pages).toContain("/app/acme/leads/companies");
    expect(pages).toContain("/admin");
  });

  it("reads its options", () => {
    expect(parseArgs([])).toMatchObject({ app: null, idle: 30, soak: 10, pages: 2, budget: true, keep: false });
    expect(parseArgs(["--soak", "0", "--keep", "--no-budget"])).toMatchObject({ soak: 0, keep: true, budget: false });
  });

  it("names every reading over its budget", () => {
    const budgets = { app: { launchMs: { firstWindow: 1000, ready: 6000 }, idleMB: { total: 500, engine: 300 }, pagesMB: { total: 700 }, soakGrowthMB: { total: 60 } } };
    const ok = { mode: "app", launch: { firstWindow: 600, ready: 4000 }, idle: { total: 480, parts: { engine: 260 } }, pages: { total: 650, parts: {} }, soak: { growth: { total: 20 } } };
    expect(overBudget(ok, budgets)).toEqual([]);
    const bad = { ...ok, launch: { firstWindow: 1500, ready: 4000 }, idle: { total: 520, parts: { engine: 320 } }, soak: { growth: { total: 90 } } };
    expect(overBudget(bad, budgets)).toEqual(["launch firstWindow (ms): 1500 > 1000", "idle total (MB): 520 > 500", "idle engine (MB): 320 > 300", "soak growth total (MB): 90 > 60"]);
    // Only the app's budgets apply.
    expect(overBudget({ ...bad, mode: "other" }, budgets)).toEqual([]);
  });

  it("has the app's budgets: one Rust process, PostgreSQL, the window, and no Node engine or interface process", () => {
    const budgets = JSON.parse(readFileSync(BUDGETS_FILE, "utf8"));
    expect(BUDGETS_FILE).toBe(join(__dirname, "..", "perf-budgets.json"));
    expect(Object.keys(budgets).filter((k) => k !== "about")).toEqual(["app"]);
    expect(budgets.app.idleMB.total).toBeLessThanOrEqual(500);
    expect(budgets.app.idleMB.engine).toBe(0);
    expect(budgets.app.idleMB.interface).toBe(0);
    expect(budgets.app.launchMs.firstWindow).toBeGreaterThan(0);
  });

  it("finds the app's PostgreSQL socket as postgres.rs places it", () => {
    expect(socketDir("/tmp/x")).toBe("/tmp/x/postgres/socket");
    expect(socketDir(`/tmp/${"a".repeat(120)}`)).toMatch(/^\/tmp\/climbos-\d+-[0-9a-f]{10}$/);
  });
});
