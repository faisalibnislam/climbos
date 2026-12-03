// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import { emailStatusLabel, type DirectoryPerson } from "@/lib/directory-search";
import { PersonSheet } from "./person-sheet";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

const ann: DirectoryPerson = {
  id: 1,
  full_name: "Ann Lee",
  job_title: null,
  seniority: null,
  department: null,
  linkedin_url: null,
  city: null,
  state: null,
  country: "US",
  email: "ann.lee@annco.com",
  email_masked: null,
  email_status: "valid",
  email_class: "work",
  has_email: true,
  has_phone: false,
  other_emails: ["ann.lee@gmail.com", "ann@blocked.com"],
  other_email_statuses: { "ann.lee@gmail.com": "invalid", "ann@blocked.com": "unverified" },
  company: null,
  sources: 3,
  updated_at: null,
  in_workspace: false,
};

describe("PersonSheet", () => {
  it("shows every other email with its own check result and copy button", () => {
    render(
      <UIProvider>
        <PersonSheet person={ann} onOpenChange={() => {}} inLeads={false} canAdd={false} adding={false} onAdd={() => {}} onCompanySearch={() => {}} />
      </UIProvider>,
    );
    const gmail = screen.getByText("ann.lee@gmail.com").closest("[data-other-email]") as HTMLElement;
    expect(gmail.textContent).toContain(emailStatusLabel("invalid"));
    const blocked = screen.getByText("ann@blocked.com").closest("[data-other-email]") as HTMLElement;
    expect(blocked.textContent).toContain(emailStatusLabel("unverified"));
    expect(screen.getAllByRole("button", { name: /copy/i }).length).toBeGreaterThanOrEqual(3);
  });
});
