import { describe, expect, it } from "vitest";
import { foldersOf, matchesPattern, patternOf, segmentOf } from "./route-paths";

describe("desktop route paths", () => {
  it("turns Next folders into route segments", () => {
    expect(segmentOf("leads")).toEqual({ path: "leads" });
    expect(segmentOf("[slug]")).toEqual({ path: "$slug" });
    expect(segmentOf("[...path]")).toEqual({ path: "$", splat: "path" });
    expect(segmentOf("[[...rest]]")).toEqual({ path: "$", splat: "rest" });
    expect(segmentOf("(site)")).toEqual({ id: "(site)" });
    expect(segmentOf("@sidebar")).toBeNull();
    expect(segmentOf("_parts")).toBeNull();
  });

  it("reads a page's folders from its file", () => {
    expect(foldersOf("../app/app/[slug]/settings/team/page.desktop.tsx", "page.desktop.tsx")).toEqual(["app", "[slug]", "settings", "team"]);
    expect(foldersOf("../app/page.desktop.tsx", "page.desktop.tsx")).toEqual([]);
    expect(foldersOf("../app/app/layout.desktop.tsx", "layout.desktop.tsx")).toEqual(["app"]);
    expect(foldersOf("../app/admin/error.tsx", "error.tsx")).toEqual(["admin"]);
  });

  it("gives URL patterns and matches them", () => {
    expect(patternOf(["app", "[slug]", "leads", "companies"])).toBe("/app/:slug/leads/companies");
    expect(patternOf(["(site)"])).toBe("/");
    expect(patternOf(["docs", "[...path]"])).toBe("/docs/*");
    expect(patternOf(["app", "@sidebar"])).toBeNull();
    expect(matchesPattern("/app/:slug/leads/companies", "/app/acme/leads/companies")).toBe(true);
    expect(matchesPattern("/app/:slug/leads/companies", "/app/acme/leads/companies/")).toBe(true);
    expect(matchesPattern("/app/:slug/leads/companies", "/app/acme/leads/companies/123")).toBe(false);
    expect(matchesPattern("/app/:slug", "/app/acme/leads")).toBe(false);
    expect(matchesPattern("/docs/*", "/docs/a/b")).toBe(true);
  });
});
