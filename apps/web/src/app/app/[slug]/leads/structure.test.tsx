// @vitest-environment jsdom
// The Leads structure after the UX audit (owner decisions 2026-12-02): seven tabs with Intent
// and Tenders as Signals views (old addresses redirect), the company page's six groups (old
// ?tab= links land in the right group), the Leads settings section nav, and People's Add to
// list and Add to campaign. Server actions and navigation are stubbed.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const nav = vi.hoisted(() => ({ path: "/app/acme/leads/signals", redirect: vi.fn((to: string) => to) }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "acme" }),
  usePathname: () => nav.path,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: nav.redirect,
}));
const actions = vi.hoisted(() => ({
  addSelectedToList: vi.fn(async () => ({ ok: 'Added 2 to "Leeds dentists".' })),
  addPeople: vi.fn(async () => ({ ok: "Added 2 people." })),
  createCampaignDraft: vi.fn(async () => ({ id: "b-new" })),
}));
vi.mock("@/app/leads-enrich-actions", () => ({ addSelectedToList: actions.addSelectedToList }));
vi.mock("@/app/outreach-campaign-actions", () => ({ addPeople: actions.addPeople, createCampaignDraft: actions.createCampaignDraft }));
vi.mock("@/app/manual-run-actions", () => ({ startManualRun: vi.fn(async () => ({ requestId: "r" })), cancelManualRun: vi.fn() }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "idle" }) }));

import { LeadsTabs } from "./tabs";
import { SIGNAL_VIEWS, viewOf } from "./signals/views";
import OldIntent from "./intent/page";
import OldTenders from "./tenders/page";
import { COMPANY_GROUPS, groupOf, readTab, tabHref } from "./companies/[id]/company-shared";
import { LeadsSettingsNav, sectionMatches } from "./settings/settings-nav";
import { PeopleSelectionBar } from "@/components/leads/people-selection-bar";
import { SelectRow } from "@/components/manual-run/selection";
import { UIProvider } from "@/components/ui";

afterEach(cleanup);

describe("Leads tabs", () => {
  it("are seven, with People next to Companies and no Intent or Tenders tab", () => {
    nav.path = "/app/acme/leads/signals";
    render(<LeadsTabs />);
    const links = screen.getAllByRole("link").map((a) => a.textContent);
    expect(links).toEqual(["Find", "Companies", "People", "Lists", "Opportunities", "Signals", "Pipeline"]);
    expect(screen.getByRole("link", { name: "Signals" }).getAttribute("aria-current")).toBeTruthy();
  });

  it("Signals stays lit on the old Intent and Tenders addresses", () => {
    nav.path = "/app/acme/leads/intent";
    render(<LeadsTabs />);
    expect(screen.getByRole("link", { name: "Signals" }).getAttribute("aria-current")).toBeTruthy();
  });

  it("Signals has Intent and Tenders among its views", () => {
    expect(SIGNAL_VIEWS.map((v) => v.label)).toEqual(["Signals", "Intent", "Tenders", "Mentions", "Alerts"]);
    expect(viewOf({ view: "tenders" })).toBe("tenders");
    expect(viewOf({ view: "nonsense" })).toBe("signals");
  });

  it("old Intent and Tenders addresses redirect to the Signals views with their filters", async () => {
    await OldIntent({ params: Promise.resolve({ slug: "acme" }), searchParams: Promise.resolve({ band: "hot", sort: "opportunity" }) });
    expect(nav.redirect).toHaveBeenLastCalledWith("/app/acme/leads/signals?band=hot&sort=opportunity&view=intent");
    await OldTenders({ params: Promise.resolve({ slug: "acme" }), searchParams: Promise.resolve({}) });
    expect(nav.redirect).toHaveBeenLastCalledWith("/app/acme/leads/signals?view=tenders");
  });
});

describe("Company page groups", () => {
  it("six tabs hold every section, and old ?tab= links land in the right group", () => {
    expect(COMPANY_GROUPS.map((g) => g.label)).toEqual(["Overview", "People", "Signals and intent", "Company data", "Deals", "History"]);
    const all = COMPANY_GROUPS.flatMap((g) => g.tabs);
    for (const old of ["overview", "data", "contacts", "technologies", "infrastructure", "financials", "digital", "intent", "signals", "opportunities", "history"]) expect(all, old).toContain(old);
    expect(groupOf(readTab("technologies")).label).toBe("Company data");
    expect(groupOf(readTab("opportunities")).label).toBe("Signals and intent");
    expect(groupOf(readTab("contacts")).label).toBe("People");
    expect(readTab("people")).toBe("contacts");
    expect(readTab("intel")).toBe("intent");
    expect(readTab("nope")).toBe("overview");
    expect(tabHref("/app/acme/leads", "c1", "deals")).toBe("/app/acme/leads/companies/c1?tab=deals");
  });
});

describe("Leads settings nav", () => {
  it("search hides the sections without the words; the links jump to a section", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    Element.prototype.scrollTo = scroll as never;
    // The page itself scrolls in the app (no scrolling box around the sections): the bar scrolls the window.
    window.scrollTo = scroll as never;
    render(
      <LeadsSettingsNav
        nav={[
          { id: "s-scoring", label: "Lead scoring" },
          { id: "s-alerts", label: "Monitoring and alerts" },
        ]}
      >
        <div id="s-scoring" data-settings-section data-keywords="fit score">
          Lead scoring targets
        </div>
        <div id="s-alerts" data-settings-section data-keywords="alerts">
          Alerts and digest time
        </div>
      </LeadsSettingsNav>,
    );
    await userEvent.type(screen.getByRole("textbox", { name: "Search Leads settings" }), "digest");
    await waitFor(() => expect((document.getElementById("s-scoring") as HTMLElement).style.display).toBe("none"));
    expect((document.getElementById("s-alerts") as HTMLElement).style.display).toBe("");
    expect(screen.getByText("1 section")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Lead scoring" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Monitoring and alerts" }));
    expect(scroll).toHaveBeenCalled();
    expect(sectionMatches("Fit score targets", "score fit")).toBe(true);
    expect(sectionMatches("Fit score targets", "alerts")).toBe(false);
  });
});

describe("People: Add to list and Add to campaign", () => {
  const setup = async () => {
    render(
      <UIProvider>
        <SelectRow scope="people" id="p1" value="p1" label="Amelia Brown" />
        <SelectRow scope="people" id="p2" value="p2" label="Leo Evans" />
        <PeopleSelectionBar slug="acme" canPay total={2} lists={["Leeds dentists"]} campaigns={[{ id: "b-1", name: "Leeds accountants" }]} />
      </UIProvider>,
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Amelia Brown" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Leo Evans" }));
  };

  it("adds the ticked people themselves to a list", async () => {
    await setup();
    expect(screen.getByRole("button", { name: /Enrich/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Add to list/ }));
    expect(await screen.findByText("People go on the list themselves, with or without a company.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Leeds dentists" }));
    await waitFor(() => expect(actions.addSelectedToList).toHaveBeenCalled());
    const fd = (actions.addSelectedToList.mock.calls[0] as unknown[])[1] as unknown as FormData;
    expect(fd.get("contact_ids")).toBe("p1,p2");
    expect(fd.get("list_name")).toBe("Leeds dentists");
  });

  it("adds them to an existing campaign, or a new draft", async () => {
    await setup();
    await userEvent.click(screen.getByRole("button", { name: /Add to campaign/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Leeds accountants" }));
    await waitFor(() => expect(actions.addPeople).toHaveBeenCalledTimes(1));
    let fd = (actions.addPeople.mock.calls[0] as unknown[])[1] as unknown as FormData;
    expect([fd.get("batch_id"), fd.get("contact_ids")]).toEqual(["b-1", "p1,p2"]);

    await userEvent.click(screen.getByRole("button", { name: /Add to campaign/ }));
    await userEvent.type(await screen.findByRole("textbox", { name: /new campaign/i }), "Spring outreach");
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
    });
    await waitFor(() => expect(actions.createCampaignDraft).toHaveBeenCalledWith("acme", "Spring outreach"));
    await waitFor(() => expect(actions.addPeople).toHaveBeenCalledTimes(2));
    fd = (actions.addPeople.mock.calls[1] as unknown[])[1] as unknown as FormData;
    expect(fd.get("batch_id")).toBe("b-new");
  });
});
