// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

  const upmerch = (company: Partial<NonNullable<DirectoryPerson["company"]>>): DirectoryPerson => ({
    ...ann,
    company: { id: "d:upmerch.com", name: null, domain: "upmerch.com", industry: null, employees: null, revenue: null, city: null, country: null, ...company },
  });
  const sheet = (p: DirectoryPerson, more: Partial<Parameters<typeof PersonSheet>[0]> = {}) =>
    render(
      <UIProvider>
        <PersonSheet person={p} onOpenChange={() => {}} inLeads={false} canAdd={false} adding={false} onAdd={() => {}} onCompanySearch={() => {}} {...more} />
      </UIProvider>,
    );

  it("shows a company known only by its domain as a domain, with Find company name", () => {
    const find = vi.fn();
    sheet(upmerch({ name: "upmerch.com" }), { onFindCompanyName: find });
    expect(screen.queryByRole("heading", { name: /upmerch\.com/ })?.querySelector(".text-fg-2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find company name" }));
    expect(find).toHaveBeenCalledOnce();
  });

  it("shows the wait while the website is read, and what the last read found", () => {
    sheet(upmerch({}), { onFindCompanyName: () => {}, findingCompanyName: true });
    expect(screen.getByRole("progressbar", { name: "Finding the company name" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find company name" })).toBeNull();
    cleanup();
    sheet(upmerch({ name_checked: { outcome: "nothing", at: "2026-12-06T10:00:00Z" } }), { onFindCompanyName: () => {} });
    expect(screen.getByText(/upmerch\.com's website doesn't give a company name/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find company name" })).toBeNull();
  });

  it("shows a found name as the name, and a guess as a guess", () => {
    sheet(upmerch({ name: "UpMerch", name_source: "site" }), { onFindCompanyName: () => {} });
    expect(screen.getByRole("button", { name: "Find everyone at UpMerch" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find company name" })).toBeNull();
    expect(screen.queryByText("guess")).toBeNull();
    cleanup();
    sheet(upmerch({ name: "UpMerch", name_source: "domain_guess" }));
    expect(screen.getByText("guess")).toBeTruthy();
  });
});
