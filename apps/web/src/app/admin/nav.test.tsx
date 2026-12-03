// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/devices", redirect: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

import { AdminNav, MAC_ADMIN_NAV, WEB_ADMIN_NAV } from "./nav";

afterEach(cleanup);

describe("Mac Admin nav", () => {
  it("groups the pages into Overview plus five sections", () => {
    expect(MAC_ADMIN_NAV.map((g) => g.label)).toEqual([null, "Team and access", "Data", "Sending", "AI and Macs", "System"]);
    expect(MAC_ADMIN_NAV[0]!.items.map((i) => i.label)).toEqual(["Overview"]);
    const by = Object.fromEntries(MAC_ADMIN_NAV.slice(1).map((g) => [g.label, g.items.map((i) => i.label)]));
    expect(by).toEqual({
      "Team and access": ["Team", "Workspaces", "Audit log"],
      Data: ["Directory", "Data", "Data sources", "Websites"],
      Sending: ["Outreach engine", "Managed sending"],
      "AI and Macs": ["Assistant", "Local AI models", "Devices", "API keys"],
      System: ["Settings", "Platform status"],
    });
  });

  it("leaves out the web-era SaaS pages, which the web console keeps", () => {
    const mac = MAC_ADMIN_NAV.flatMap((g) => g.items.map((i) => i.href));
    expect(mac).not.toContain("/admin/users");
    expect(mac).not.toContain("/admin/demo-requests");
    expect(new Set(mac).size).toBe(mac.length);
    const web = WEB_ADMIN_NAV.flatMap((g) => g.items.map((i) => i.href));
    expect(web).toContain("/admin/users");
    expect(web).toContain("/admin/demo-requests");
  });

  it("renders each section with its heading and marks the page you're on", () => {
    render(<AdminNav groups={MAC_ADMIN_NAV} />);
    const macs = screen.getByRole("group", { name: "AI and Macs" });
    expect(within(macs).getAllByRole("link").map((a) => a.textContent?.trim())).toEqual(["Assistant", "Local AI models", "Devices", "API keys"]);
    expect(within(macs).getByRole("link", { name: "Devices" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByRole("group")).toHaveLength(5);
    expect(screen.getByRole("link", { name: "Back to climbOS" })).toBeTruthy();
  });
});

describe("old links to the hidden pages (Mac)", () => {
  it("Users goes to Team and Demo requests to Overview", async () => {
    const nav = await import("next/navigation");
    const users = (await import("./users/page.desktop")).default;
    const demo = (await import("./demo-requests/page.desktop")).default;
    users();
    demo();
    expect(vi.mocked(nav.redirect).mock.calls).toEqual([["/admin/admins"], ["/admin"]]);
  });
});
