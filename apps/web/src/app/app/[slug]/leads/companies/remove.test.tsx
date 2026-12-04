// @vitest-environment jsdom
// Remove from list, Remove from Companies and Restore on Leads › Companies: the bulk bar button, its right-click
// menu item and the row "⋯" menu pick the view's removal, send the ticked rows (or all matching), and the result
// toast's Undo puts them back. No confirm dialog. Server actions are stubbed.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  removeFromCompanies: vi.fn(async () => ({ ok: "Removed 1 company from Companies.", undo: "batch-1", count: 1 })),
  removeFromList: vi.fn(async () => ({ ok: 'Took 1 company out of "Picked".', undo: "batch-2", count: 1 })),
  restoreToCompanies: vi.fn(async () => ({ ok: "Restored 1 company to Companies.", count: 1 })),
  undoRemoval: vi.fn(async () => ({ ok: "Put back 1 company.", count: 1 })),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/app/company-remove-actions", () => actions);
vi.mock("@/components/ui/toast", async (orig) => ({ ...(await orig<typeof import("@/components/ui/toast")>()), toast }));
vi.mock("@/app/manual-run-actions", () => ({ startManualRun: vi.fn(async () => ({ requestId: "r" })), cancelManualRun: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), useParams: () => ({ slug: "fixture" }), usePathname: () => "/app/fixture/leads/companies" }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "waiting", status: "queued", retrying: false, progress: null }) }));
vi.mock("@/app/leads-actions", () => ({ addCompany: vi.fn() }));
const marks = vi.hoisted(() => ({ setOwner: vi.fn(), setLeadStatus: vi.fn(async () => ({ ok: "Lead status: Customer", total: 1 })), tagRecords: vi.fn(), createTag: vi.fn(), updateTag: vi.fn(), deleteTag: vi.fn() }));
vi.mock("@/app/lead-marks-actions", () => marks);
vi.mock("@/app/leads-enrich-actions", () => ({ saveFilterList: vi.fn(), addSelectedToList: vi.fn(async () => ({ ok: "Added" })) }));

import { CompanyRowMenu } from "./menus";
import { BulkBar, RowCheck, SelectAll } from "./bulk-bar";
import { removeLabel } from "./remove-actions";
import { UIProvider } from "@/components/ui";
import { MarksProvider } from "@/components/leads/lead-marks";

afterEach(cleanup);
beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockClear());
  toast.mockClear();
});

const LIST = { kind: "list", id: "list-1", name: "Picked" } as const;

function bar(view: Parameters<typeof BulkBar>[0]["view"], total = 1, query = "") {
  return render(
    <UIProvider>
      <SelectAll />
      <RowCheck id="c-1" label="Fixture Smile" />
      <BulkBar slug="fixture" total={total} query={query} lists={[]} view={view} />
    </UIProvider>,
  );
}

describe("the view picks the removal", () => {
  it("a hand-picked list removes from the list; All companies and saved filters remove from Companies; Removed restores", () => {
    expect(removeLabel(LIST)).toBe("Remove from list");
    expect(removeLabel({ kind: "all" })).toBe("Remove from Companies");
    expect(removeLabel({ kind: "filter", id: "f", name: "Leeds" })).toBe("Remove from Companies");
    expect(removeLabel({ kind: "removed" })).toBe("Restore");
  });
});

describe("bulk bar", () => {
  it("Remove from list takes the ticked rows out of the list, with no confirm, and Undo puts them back", async () => {
    bar(LIST);
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Fixture Smile" }));
    await userEvent.click(await screen.findByRole("button", { name: "Remove from list" }));
    await waitFor(() => expect(actions.removeFromList).toHaveBeenCalledWith("fixture", "list-1", { ids: ["c-1"] }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [title, opts] = toast.mock.calls[0] as unknown as [string, { action?: { label: string; onClick: () => void } }];
    expect(title).toBe('Took 1 company out of "Picked".');
    expect(opts.action?.label).toBe("Undo");
    opts.action!.onClick();
    await waitFor(() => expect(actions.undoRemoval).toHaveBeenCalledWith("fixture", "batch-2"));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith("Put back 1 company.", { tone: "success" }));
    // The removed rows leave the selection.
    await waitFor(() => expect(screen.queryByText("1 selected")).toBeNull());
  });

  it("Remove from Companies works on all N matching, sent as the page's filters", async () => {
    bar({ kind: "all" }, 250, "city=Leeds");
    await userEvent.click(screen.getByRole("checkbox", { name: "Select every company on this page" }));
    await userEvent.click(await screen.findByRole("button", { name: "Select all 250 matching" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove from Companies" }));
    await waitFor(() => expect(actions.removeFromCompanies).toHaveBeenCalledWith("fixture", { query: "city=Leeds" }));
  });

  it("Restore in the Removed view", async () => {
    bar({ kind: "removed" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Fixture Smile" }));
    await userEvent.click(await screen.findByRole("button", { name: "Restore" }));
    await waitFor(() => expect(actions.restoreToCompanies).toHaveBeenCalledWith("fixture", { ids: ["c-1"] }));
    const [, opts] = toast.mock.calls[0] as unknown as [string, { action?: unknown }];
    expect(opts.action).toBeUndefined();
  });
});

describe("row menu", () => {
  it("offers the view's removal", async () => {
    render(<CompanyRowMenu slug="fixture" id="c-9" name="Fixture Dental" enriched={false} canEdit view={{ kind: "all" }} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Fixture Dental" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from Companies" }));
    await waitFor(() => expect(actions.removeFromCompanies).toHaveBeenCalledWith("fixture", { ids: ["c-9"] }));
  });

  it("in a hand-picked list it's Remove from list; people who can't edit see none", async () => {
    render(<CompanyRowMenu slug="fixture" id="c-9" name="Fixture Dental" enriched={false} canEdit view={LIST} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Fixture Dental" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from list" }));
    await waitFor(() => expect(actions.removeFromList).toHaveBeenCalledWith("fixture", "list-1", { ids: ["c-9"] }));
    cleanup();
    render(<CompanyRowMenu slug="fixture" id="c-9" name="Fixture Dental" enriched={false} canEdit={false} view={LIST} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Fixture Dental" }));
    await screen.findByRole("menuitem", { name: "Open" });
    expect(screen.queryByRole("menuitem", { name: /Remove/ })).toBeNull();
  });

  it("sets the owner, lead status and tags from the row", async () => {
    render(
      <MarksProvider value={{ slug: "fixture", me: "u1", members: [{ id: "u1", name: "Ada" }], tags: [] }}>
        <CompanyRowMenu slug="fixture" id="c-9" name="Fixture Dental" enriched={false} canEdit view={{ kind: "all" }} marks={{ owner: null, status: "new", tags: [] }} />
      </MarksProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for Fixture Dental" }));
    expect(await screen.findByRole("menuitem", { name: "Owner…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Tags…" })).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "Lead status…" }));
    expect(await screen.findByText("Lead status of Fixture Dental")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Customer" }));
    await waitFor(() => expect(marks.setLeadStatus).toHaveBeenCalledWith("fixture", { kind: "company", ids: ["c-9"] }, "customer"));
  });
});
