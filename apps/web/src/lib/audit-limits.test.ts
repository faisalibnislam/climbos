import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INLINE_AUDIT_MAX_DURATION_S, INLINE_CRAWL_BUDGET_MS, INLINE_PAGESPEED_TIMEOUT_MS } from "./audit-limits";

const page = (path: string) => readFileSync(fileURLToPath(new URL(`../app/app/[slug]/${path}`, import.meta.url)), "utf8");

describe("inline audit limits", () => {
  it("caps PageSpeed at about 15 seconds (owner decision O7)", () => {
    expect(INLINE_PAGESPEED_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it("leaves at least 15 seconds of the function's time to save the result or the failure", () => {
    const longest = Math.max(INLINE_CRAWL_BUDGET_MS, INLINE_PAGESPEED_TIMEOUT_MS);
    expect(INLINE_AUDIT_MAX_DURATION_S * 1000 - longest).toBeGreaterThanOrEqual(15_000);
  });

  it("matches the maxDuration of the pages that run the audit", () => {
    for (const p of ["plan/page.tsx", "plan/[itemId]/page.tsx"]) {
      expect(page(p)).toMatch(new RegExp(`export const maxDuration = ${INLINE_AUDIT_MAX_DURATION_S};`));
    }
  });

  it("is what the inline audit passes to PageSpeed", () => {
    const action = readFileSync(fileURLToPath(new URL("../app/audit-actions.ts", import.meta.url)), "utf8");
    expect(action).toMatch(/pageSpeed\([^)]*timeoutMs: INLINE_PAGESPEED_TIMEOUT_MS/);
  });
});
