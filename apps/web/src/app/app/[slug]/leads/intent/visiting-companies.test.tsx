// @vitest-environment jsdom
// Companies visiting your website on Leads › Intent: each company with why it's suggested (pages and how often) and
// one-click "Add company to leads"; added companies link to the lead; viewers only read. Fixture values only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  addSiteCompanyToLeads: vi.fn(async (_id: string) => ({ ok: true as const, companyId: "33333333-3333-3333-3333-333333333333" })),
  dismissSiteCompany: vi.fn(async (_id: string) => ({ ok: true as const })),
}));
vi.mock("@/app/site-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

import { UIProvider } from "@/components/ui";
import { VisitingCompaniesList, whySuggested, type VisitingCompany } from "./visiting-companies";

afterEach(() => {
  cleanup();
  actions.addSiteCompanyToLeads.mockClear();
  actions.dismissSiteCompany.mockClear();
});

const company = (o: Partial<VisitingCompany> = {}): VisitingCompany => ({
  id: "11111111-1111-1111-1111-111111111111",
  domain: "globex.test",
  name: "Globex Fixture",
  kind: "business",
  first_seen_at: "2026-12-01T09:00:00Z",
  last_seen_at: "2026-12-06T09:00:00Z",
  views: 7,
  seconds: 300,
  days: 3,
  kinds: ["pricing", "other"],
  pages: [
    { path: "/pricing", page_kind: "pricing", views: 4, days: 3 },
    { path: "/blog/x", page_kind: "other", views: 3, days: 1 },
  ],
  company_id: null,
  company_name: null,
  ...o,
});

describe("why suggested", () => {
  it("names the strongest pages and how often", () => {
    expect(whySuggested(company())).toBe("7 page views on 3 days: /pricing (pricing, 4 views), /blog/x (other pages, 3 views)");
    expect(whySuggested(company({ views: 1, days: 1, pages: [] }))).toBe("1 page view on 1 day");
  });
});

describe("the list", () => {
  it("adds a company to leads in one click and then links to it", async () => {
    render(
      <UIProvider>
        <VisitingCompaniesList slug="fixture" companies={[company()]} canEdit />
      </UIProvider>,
    );
    expect(screen.getByText(/Why suggested: 7 page views on 3 days/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add company to leads" }));
    await waitFor(() => expect(actions.addSiteCompanyToLeads).toHaveBeenCalledWith("11111111-1111-1111-1111-111111111111"));
    const link = (await screen.findByRole("link", { name: "In your leads" })) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/app/fixture/leads/companies/33333333-3333-3333-3333-333333333333");
  });

  it("hides a company, shows the database's refusal, and gives viewers no buttons", async () => {
    actions.addSiteCompanyToLeads.mockResolvedValueOnce({ error: "That domain belongs to a mail or internet provider, not a company." } as never);
    const { unmount } = render(
      <UIProvider>
        <VisitingCompaniesList slug="fixture" companies={[company(), company({ id: "22222222-2222-2222-2222-222222222222", name: "Initech Fixture", domain: "initech.test" })]} canEdit />
      </UIProvider>,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Add company to leads" })[0]!);
    expect(await screen.findByText(/belongs to a mail or internet provider/)).toBeTruthy();
    await waitFor(() => expect((screen.getAllByRole("button", { name: "Hide" })[1] as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByRole("button", { name: "Hide" })[1]!);
    await waitFor(() => expect(actions.dismissSiteCompany).toHaveBeenCalledWith("22222222-2222-2222-2222-222222222222"));
    await waitFor(() => expect(screen.queryByText("Initech Fixture")).toBeNull());
    unmount();
    render(
      <UIProvider>
        <VisitingCompaniesList slug="fixture" companies={[company()]} canEdit={false} />
      </UIProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
