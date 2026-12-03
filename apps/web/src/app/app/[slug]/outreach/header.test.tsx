// @vitest-environment jsdom
// December audit #38: a campaign is its own page. Its name is the one H1, under an "Outreach / Campaigns"
// breadcrumb, with the campaign's tabs; the Outreach title and tab row step aside there.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/app/fixture/outreach/campaigns" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useParams: () => ({ slug: "fixture" }), useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ requestCampaignApproval: vi.fn(), setCampaignPaused: vi.fn(), cancelCampaign: vi.fn() }));

import { PageHeader } from "@/components/ui/page";
import { CAMPAIGN_PAGE, OutreachHeader } from "./header";
import { CampaignTabs } from "./campaigns/[id]/campaign-header";

afterEach(cleanup);
const HERE = resolve(process.cwd(), "apps/web/src/app/app/[slug]/outreach");
const ID = "3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";

describe("Outreach and campaign headers", () => {
  it("shows the Outreach title and tabs on Outreach's own pages", () => {
    for (const p of ["/app/fixture/outreach/campaigns", "/app/fixture/outreach/unibox", "/app/fixture/outreach/mailboxes", "/app/fixture/outreach/deliverability"]) {
      nav.path = p;
      render(<OutreachHeader />);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Outreach");
      expect(screen.getByRole("navigation", { name: "Outreach" })).toBeTruthy();
      cleanup();
    }
  });

  it("steps aside on every campaign page", () => {
    for (const sub of ["", "/", "/sequence", "/people", "/schedule", "/settings"]) {
      nav.path = `/app/fixture/outreach/campaigns/${ID}${sub}`;
      expect(CAMPAIGN_PAGE.test(nav.path)).toBe(true);
      const { container } = render(<OutreachHeader />);
      expect(container.innerHTML).toBe("");
      cleanup();
    }
  });

  it("the campaign's name is the page title, with the breadcrumb and its own tabs", () => {
    nav.path = `/app/fixture/outreach/campaigns/${ID}/sequence`;
    render(
      <PageHeader
        title="Spring dentists"
        breadcrumb={[
          { label: "Outreach", href: "/app/fixture/outreach/campaigns" },
          { label: "Campaigns", href: "/app/fixture/outreach/campaigns" },
        ]}
        tabs={<CampaignTabs slug="fixture" id={ID} />}
      />,
    );
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Spring dentists"]);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toBe("Outreach/Campaigns");
    const tabs = screen.getByRole("navigation", { name: "Campaign" });
    expect(tabs.querySelector('[aria-current="page"]')?.textContent).toBe("Sequence");
  });

  it("the campaign layout uses that header, with no H2 title of its own", () => {
    const layout = readFileSync(resolve(HERE, "campaigns/[id]/layout.tsx"), "utf8");
    expect(layout).toMatch(/<PageHeader[\s\S]*title=\{c\.name\}/);
    expect(layout).not.toMatch(/<h2\b/);
    const legacy = readFileSync(resolve(HERE, "campaigns/_legacy/legacy-batch.tsx"), "utf8");
    expect(legacy).toMatch(/<h1\b/);
    expect(legacy).not.toMatch(/<h2\b/);
  });
});
