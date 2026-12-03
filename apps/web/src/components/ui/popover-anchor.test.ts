// December audit #34: Companies › Filters opened beside its button, on the right, because Base UI's popover
// default lets a popup that is too tall for the space below or above fall back to the trigger's side.
// Every popover that opens from a trigger now stays under (or over) it, inside the window, and scrolls.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { triggerCollision } from "./styles";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

describe("popovers open from their trigger", () => {
  it("never fall back to the trigger's left or right side", () => {
    expect(triggerCollision).toEqual({ side: "flip", align: "shift", fallbackAxisSide: "none" });
  });

  it("every trigger popover uses the shared rule (a popover pinned to its own anchor may differ)", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of sources(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/<Popover\.Positioner\b[^>]*>/g)) {
        if (/\banchor=/.test(m[0])) continue;
        seen++;
        if (!m[0].includes("collisionAvoidance={triggerCollision}")) missing.push(`${file.slice(SRC.length)}: ${m[0]}`);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(10);
    expect(missing).toEqual([]);
  });

  it("the Filters popover sits under its button, starting at its left edge, and scrolls inside the window", () => {
    const text = readFileSync(join(SRC, "app/app/[slug]/leads/toolbar.tsx"), "utf8");
    const positioner = text.match(/<Popover\.Positioner\b[^>]*>/)?.[0] ?? "";
    expect(positioner).toContain('side="bottom"');
    expect(positioner).toContain('align="start"');
    expect(text).toMatch(/max-h-\[min\(var\(--available-height\),80vh\)\][^`]*overflow-y-auto/);
  });
});
