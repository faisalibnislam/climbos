// @vitest-environment jsdom
// The UX audit's changes on Leads › Companies and the campaign header:
// one Enrich (the manual run dialog) in the row menu and the bulk bar, no old
// "Find people and emails"; emails shown whole, breaking only at the @; tags
// that never wrap; and the campaign header's clearer Cancel and approval
// button. Server actions and job requests are stubbed.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const manual = vi.hoisted(() => ({
  startManualRun: vi.fn(async () => ({ requestId: "est-1" })),
  cancelManualRun: vi.fn(async () => ({ ok: "Cancelling…" })),
}));
vi.mock("@/app/manual-run-actions", () => manual);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), useParams: () => ({ slug: "fixture" }), usePathname: () => "/app/fixture/leads/companies" }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "waiting", status: "queued", retrying: false, progress: null }) }));
vi.mock("@/app/leads-actions", () => ({ addCompany: vi.fn() }));
vi.mock("@/app/lead-marks-actions", () => ({ setOwner: vi.fn(), setLeadStatus: vi.fn(), tagRecords: vi.fn(), createTag: vi.fn(), updateTag: vi.fn(), deleteTag: vi.fn() }));
vi.mock("@/app/company-remove-actions", () => ({ removeFromCompanies: vi.fn(), removeFromList: vi.fn(), restoreToCompanies: vi.fn(), undoRemoval: vi.fn() }));
vi.mock("@/app/leads-enrich-actions", () => ({ saveFilterList: vi.fn(), addSelectedToList: vi.fn(async () => ({ ok: "Added" })) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ requestCampaignApproval: vi.fn(async () => undefined), setCampaignPaused: vi.fn(), cancelCampaign: vi.fn() }));

import { CompanyRowMenu } from "./menus";
import { BulkBar, RowCheck } from "./bulk-bar";
import { EmailText } from "@/components/ui/copy-value";
import { Pill, UIProvider } from "@/components/ui";
import { CampaignActions } from "../../outreach/campaigns/[id]/campaign-header";

afterEach(cleanup);

describe("Companies: one Enrich", () => {
  it("the row menu offers Enrich and Check buying intent, and Enrich opens the manual run dialog", async () => {
    render(<CompanyRowMenu slug="fixture" id="c-1" name="Fixture Smile" enriched={false} canEdit canPay />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Fixture Smile" }));
    expect(await screen.findByRole("menuitem", { name: "Enrich" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Check buying intent" })).toBeTruthy();
    expect(screen.queryByText(/Find people and emails/)).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Enrich" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Enrich: Fixture Smile")).toBeTruthy();
    await waitFor(() => expect(manual.startManualRun).toHaveBeenCalledWith(expect.objectContaining({ kind: "enrich", target: { company_ids: ["c-1"] }, dryRun: true })));
  });

  it("an enriched company says Re-enrich", async () => {
    render(<CompanyRowMenu slug="fixture" id="c-1" name="Fixture Smile" enriched canEdit />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Fixture Smile" }));
    expect(await screen.findByRole("menuitem", { name: "Re-enrich" })).toBeTruthy();
  });

  it("the bulk bar has Enrich, Check buying intent and Add to list, and no old Find people and emails", async () => {
    render(
      <UIProvider>
        <RowCheck id="c-1" label="Fixture Smile" />
        <BulkBar slug="fixture" total={1} query="" lists={[]} />
      </UIProvider>,
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Fixture Smile" }));
    expect(await screen.findByText("1 selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Enrich/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check buying intent" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Add to list/ })).toBeTruthy();
    expect(screen.queryByText(/Find people and emails/)).toBeNull();
  });
});

describe("Nothing hidden, nothing wrapped badly", () => {
  it("shows the whole email and lets it break only at the @", () => {
    const { container } = render(<EmailText email="amelia.brown@harbour-builders4.example" keep />);
    expect(container.textContent).toBe("amelia.brown@harbour-builders4.example");
    expect(container.querySelector("wbr")).toBeTruthy();
    const halves = container.querySelectorAll(".whitespace-nowrap");
    expect([...halves].map((h) => h.textContent)).toEqual(["amelia.brown", "@harbour-builders4.example"]);
  });

  it("outside tables a half may still wrap in a narrow box instead of spilling out", () => {
    const { container } = render(<EmailText email="amelia.brown@harbour-builders4.example" />);
    expect(container.querySelectorAll(".whitespace-nowrap").length).toBe(0);
    expect(container.querySelectorAll(".inline-block").length).toBe(2);
  });

  it("tags never wrap onto a second line", () => {
    render(<Pill>No consent yet</Pill>);
    expect(screen.getByText("No consent yet").className).toContain("whitespace-nowrap");
  });
});

describe("Campaign header", () => {
  it("names what Cancel does and says why Send for approval is off", () => {
    render(
      <UIProvider>
        <CampaignActions slug="fixture" id="b-1" status="draft" paused={false} hasSteps={false} />
      </UIProvider>,
    );
    expect(screen.getByRole("button", { name: "Cancel campaign" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send for approval" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Write the first email to send it for approval.")).toBeTruthy();
  });

  it("drops the hint once the campaign has an email", () => {
    render(
      <UIProvider>
        <CampaignActions slug="fixture" id="b-1" status="draft" paused={false} hasSteps />
      </UIProvider>,
    );
    expect((screen.getByRole("button", { name: "Send for approval" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("Write the first email to send it for approval.")).toBeNull();
  });
});
