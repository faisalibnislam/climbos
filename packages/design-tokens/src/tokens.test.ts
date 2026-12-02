import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { entries, OUTPUTS, render, type Tokens } from "./generate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const tokens = JSON.parse(readFileSync(join(here, "tokens.json"), "utf8")) as Tokens;

describe("design tokens", () => {
  it("generated files match tokens.json (run pnpm --filter @climbos/design-tokens build)", () => {
    const files = render(tokens);
    for (const [key, rel] of Object.entries(OUTPUTS) as [keyof typeof OUTPUTS, string][]) {
      expect(readFileSync(join(repo, rel), "utf8"), rel).toBe(files[key]);
    }
  });

  it("globals.css takes its variables from the generated file, not its own copy", () => {
    const globals = readFileSync(join(repo, "apps/web/src/app/globals.css"), "utf8");
    expect(globals).toContain("packages/design-tokens/generated/tokens.css");
    expect(globals).not.toMatch(/^\s*--shell:/m);
    expect(globals).not.toMatch(/@theme inline/);
  });

  it("keeps the scales inside the UI rules", () => {
    // 12px is the most any corner gets.
    for (const [name, v] of entries(tokens.radius)) expect(Number.parseFloat(v), `radius-${name}`).toBeLessThanOrEqual(12);
    // Control heights on the 4px grid, from 28 to the 44px touch target.
    for (const h of tokens.control.heights) expect(h % 4, `control height ${h}`).toBe(0);
    expect(Math.max(...tokens.control.heights)).toBe(44);
    // Motion stays quick: nothing longer than the progress bar's 600ms.
    for (const [name, v] of entries(tokens.motion)) if (name.startsWith("dur-")) expect(Number.parseFloat(v), name).toBeLessThanOrEqual(600);
    // Shadows only on things that float: the four steps and the scrim, the same names light and dark.
    expect(Object.keys(tokens.shadow.dark).every((k) => k in tokens.shadow.light)).toBe(true);
  });

  it("every dark colour has a light one", () => {
    for (const [k] of entries(tokens.color.dark)) expect(tokens.color.light, k).toHaveProperty(k);
  });
});
