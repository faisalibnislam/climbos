// @vitest-environment jsdom
// The menu bar's page side (menu.ts): where Go items and other commands lead, which Go item ticks on a page, and what
// the page tells the menu bar it can do.
import { afterEach, describe, expect, it } from "vitest";
import { NAV_SECTIONS } from "@/app/app/[slug]/nav-links";
import { GO_GROUP_STARTS, GO_PATHS, isPageCommand, menuStateFor, pathFor, routeOf } from "./menu";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("menu bar commands", () => {
  it("Go has every page of the sidebar, at the sidebar's paths", () => {
    const sidebar = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href)).sort();
    expect(Object.values(GO_PATHS).sort()).toEqual(sidebar);
  });

  it("Go lists the pages in the sidebar's order and starts its groups where the sidebar does", () => {
    expect(Object.values(GO_PATHS)).toEqual(NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href)));
    const byPath = new Map<string, string>(Object.entries(GO_PATHS).map(([id, path]) => [path, id]));
    expect([...GO_GROUP_STARTS]).toEqual(NAV_SECTIONS.slice(1).map((s) => byPath.get(s.items[0]!.href)));
  });

  it("lead to the workspace's pages", () => {
    expect(pathFor("go.leads", "acme")).toBe("/app/acme/leads");
    expect(pathFor("go.overview", "acme")).toBe("/app/acme");
    expect(pathFor("app.settings", "acme")).toBe("/app/acme/settings/profile");
    expect(pathFor("file.export", "acme")).toBe("/app/acme/leads/export");
    expect(pathFor("edit.search", "acme")).toBeNull();
    expect(pathFor("go.leads", "")).toBeNull();
    expect(isPageCommand("go.leads")).toBe(true);
    expect(isPageCommand("app.quit")).toBe(false);
  });

  it("tick the deepest matching page", () => {
    expect(routeOf("/app/acme")).toEqual({ slug: "acme", route: "go.overview" });
    expect(routeOf("/app/acme/leads/companies/1")).toEqual({ slug: "acme", route: "go.leads" });
    expect(routeOf("/app/acme/calendar")).toEqual({ slug: "acme", route: "go.content" });
    expect(routeOf("/app/acme/settings/team")).toEqual({ slug: "acme", route: null });
    expect(routeOf("/admin/directory")).toBeNull();
  });

  it("say what the page can do", () => {
    const s = menuStateFor("/app/acme/leads", { sidebar: false, theme: "dark" });
    expect(s).toMatchObject({ route: "go.leads", workspace: "acme", sidebar: false, checked: ["view.appearance-dark"] });
    // Nothing to share on this page yet.
    expect(s.disabled).toContain("file.share");
    document.body.innerHTML = '<button data-share-target="">Share…</button>';
    expect(menuStateFor("/app/acme/leads", { sidebar: true, theme: "system" }).disabled).not.toContain("file.share");
    // Outside a workspace there's nowhere to go or add to; no sidebar, no sidebar toggle.
    const admin = menuStateFor("/admin", { sidebar: null, theme: "light" });
    expect(admin.disabled).toEqual(expect.arrayContaining(["go.leads", "file.new-company", "view.sidebar"]));
    expect(admin.route).toBeNull();
  });
});
