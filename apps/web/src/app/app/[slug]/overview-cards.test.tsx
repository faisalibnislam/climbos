// @vitest-environment jsdom
// Overview's "Do this next" (overview-cards.tsx DoThisNext, docs/ux-audit-1.5.md finding 3): the top plan item gets
// a Make it happen button that plans a run for that item, with one line saying what it does; an item with a run
// opens that run instead; people who can't edit see no button; the other items show their run's state.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/app/actions", () => ({ decideApproval: async () => undefined, remindApprovers: async () => undefined }));
vi.mock("@/app/run-actions", () => ({ makeItHappen: async () => undefined }));

import { ConfirmProvider } from "@/components/ui/confirm";
import { DoThisNext, GettingStarted } from "./overview-cards";
import { gettingStarted } from "@/lib/getting-started";

afterEach(cleanup);

const ITEMS = [
  { id: "item-1", key: "seo-headings", title: "Fix your page headings", why: "Search engines read headings.", effort: "low" as const },
  { id: "item-2", key: "cro-page-speed", title: "Speed up your slowest page", why: "Slow pages lose visitors.", effort: "medium" as const },
];

describe("Do this next", () => {
  it("puts Make it happen on the top item, for that item, with what it does", () => {
    const { container } = render(
      <ConfirmProvider>
        <DoThisNext slug="clinic" items={ITEMS} canEdit />
      </ConfirmProvider>,
    );
    const button = screen.getByRole("button", { name: /Make it happen/ });
    const form = button.closest("form")!;
    expect((form.querySelector('input[name="item"]') as HTMLInputElement).value).toBe("item-1");
    expect((form.querySelector('input[name="slug"]') as HTMLInputElement).value).toBe("clinic");
    expect(form.querySelector('input[name="rec"]')).toBeNull();
    expect(screen.getByText("climbOS writes the exact change for each page, ready for your web person.")).toBeTruthy();
    // Only the top item gets the button.
    expect(container.querySelectorAll('input[name="item"]')).toHaveLength(1);
  });

  it("opens the item's run when it has one, and shows the other items' runs", () => {
    render(<DoThisNext slug="clinic" items={ITEMS} canEdit runs={{ "item-1": { id: "run-1", status: "running" }, "item-2": { id: "run-2", status: "done" } }} />);
    expect(screen.queryByRole("button", { name: /Make it happen/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Watch" }).getAttribute("href")).toBe("/app/clinic/runs/run-1");
    expect(screen.getByRole("link", { name: /Speed up your slowest page/ }).getAttribute("href")).toBe("/app/clinic/plan/item-2");
  });

  it("shows no button to someone who can't edit, but still links the run", () => {
    const { rerender } = render(<DoThisNext slug="clinic" items={ITEMS} />);
    expect(screen.queryByRole("button", { name: /Make it happen/ })).toBeNull();
    rerender(<DoThisNext slug="clinic" items={ITEMS} runs={{ "item-1": { id: "run-1", status: "done" } }} />);
    expect(screen.getByRole("link", { name: "See what it did" }).getAttribute("href")).toBe("/app/clinic/runs/run-1");
  });

  it("says the plan is clear when nothing is left", () => {
    render(<DoThisNext slug="clinic" items={[]} canEdit />);
    expect(screen.getByText("Your plan is clear")).toBeTruthy();
  });
});

describe("Getting started", () => {
  const b2b = { website_url: "https://acme.test", goal: "More demos", business_model: "b2b", profile: null };
  it("lists the steps with why and one link each, the next one first in line, and counts what's done", () => {
    const steps = gettingStarted("acme", { profile: b2b, siteChecked: false, leads: 3, mailboxes: 0, campaignsSent: 0 });
    render(<GettingStarted steps={steps} />);
    expect(screen.getByText("2 of 5 done")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Getting started" }).getAttribute("aria-valuenow")).toBe("2");
    const connect = screen.getByRole("link", { name: "Connect a mailbox" });
    expect(connect.getAttribute("href")).toBe("/app/acme/outreach/mailboxes");
    expect(connect.className).toContain("text-sage");
    expect(screen.getByText("Emails go out from your own address, one click with Google or Microsoft.")).toBeTruthy();
    // Done steps have no link.
    expect(screen.queryByRole("link", { name: "Find people" })).toBeNull();
  });
  it("disappears once everything is done", () => {
    const steps = gettingStarted("acme", { profile: b2b, siteChecked: true, leads: 1, mailboxes: 1, campaignsSent: 1 });
    const { container } = render(<GettingStarted steps={steps} />);
    expect(container.textContent).toBe("");
  });
});
