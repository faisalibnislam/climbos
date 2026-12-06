import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { probeResult, summariseActs } from "../scripts/click-through.mjs";

// "[window] ux" lines as readLog() parses them: a press announced, then nothing more from the probe.
const pressedThenSilent = [{ path: "/app/acme/outreach/campaigns/c1/people", run: "r1", rec: 0, i: 0, n: 0, part: "", done: false, press: "Lead list" }];

describe("click-through", () => {
  it("calls a press a reload only when the window loaded a page again", () => {
    const reloaded = probeResult(pressedThenSilent, "/app/acme/outreach/campaigns/c1/people", true, 0, true);
    expect(reloaded.clicks).toEqual([{ name: "Lead list", result: "reloaded", reloaded: true }]);
    expect(reloaded.broken).toContain("reloaded");
    // A probe that only went quiet (a hidden window's timers barely run) is listed apart, as something to recheck.
    const quiet = probeResult(pressedThenSilent, "/app/acme/outreach/campaigns/c1/people", true, 0, false);
    expect(quiet.clicks).toEqual([{ name: "Lead list", result: "stopped" }]);
    expect(quiet.broken).toContain("went quiet");
    const kinds = summariseActs([quiet]);
    expect(kinds.has("press reloaded the window")).toBe(false);
    expect([...kinds.keys()].some((k) => /went quiet.*recheck/.test(k))).toBe(true);
  });

  it("times a press by the requests it started, and treats a closing layer as closed", () => {
    const probe = readFileSync(join(__dirname, "../scripts/click-probe.js"), "utf8");
    // An earlier press's save or a background reload still running isn't this control's wait.
    expect(probe).toMatch(/\[\.\.\.inflight\]\.filter\(\(\[id\]\) => id > reqBefore\)/);
    expect(probe).not.toMatch(/\[\.\.\.inflight\.values\(\)\]\.reduce/);
    // Base UI marks a layer that is animating out; behind other windows that animation is held.
    expect(probe).toContain('!l.closest("[data-ending-style],[data-closed]")');
  });
});
