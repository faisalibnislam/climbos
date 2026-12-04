// @vitest-environment jsdom
// "Export CSV" on a page's own table (form responses, a campaign's people): runs the right export and saves the
// file it returns; an error shows in a toast instead of a download.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";

const actions = vi.hoisted(() => ({
  exportFormResponses: vi.fn(async (..._a: unknown[]): Promise<{ name: string; csv: string } | { error: string }> => ({ name: "acme-launch-responses.csv", csv: "sent_at,email\r\n" })),
  exportCampaignPeople: vi.fn(async (..._a: unknown[]): Promise<{ name: string; csv: string } | { error: string }> => ({ error: "Campaign not found." })),
}));
vi.mock("@/app/export-actions", () => actions);

import { ExportCsvButton } from "./export-csv-button";

const clicks: string[] = [];
beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    clicks.push(this.download);
  };
});
afterEach(cleanup);

describe("ExportCsvButton", () => {
  it("exports a page's form responses and saves the file", async () => {
    render(
      <UIProvider>
        <ExportCsvButton kind="form_responses" slug="acme" id="p1" what="responses" />
      </UIProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    await waitFor(() => expect(clicks).toContain("acme-launch-responses.csv"));
    expect(actions.exportFormResponses).toHaveBeenCalledWith("acme", "p1");
  });

  it("shows the error instead of saving anything", async () => {
    render(
      <UIProvider>
        <ExportCsvButton kind="campaign_people" slug="acme" id="c1" what="people" />
      </UIProvider>,
    );
    const before = clicks.length;
    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    await screen.findByText("Campaign not found.");
    expect(actions.exportCampaignPeople).toHaveBeenCalledWith("acme", "c1");
    expect(clicks.length).toBe(before);
  });
});
