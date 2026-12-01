// @vitest-environment jsdom
// Leads › Opportunities: the list's empty, no-results and past-the-end
// states, the address filters, and a control that fails to save saying so.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ slug: "fixture-ws" }),
  usePathname: () => "/app/fixture-ws/leads/opportunities",
}));
const setTaskDone = vi.fn();
vi.mock("@/app/intel-actions", () => ({
  setOpportunityTaskDone: (...a: unknown[]) => setTaskDone(...a),
  setOpportunityStatus: vi.fn(),
  assignOpportunity: vi.fn(),
  saveOpportunityNotes: vi.fn(),
  createOpportunityTask: vi.fn(),
}));

import { OpportunitiesEmpty } from "./empty";
import { oppSqlFilter, readOppFilters, readOppSort, readPage } from "./filters";
import { TaskDone } from "./[id]/controls";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

describe("empty states", () => {
  it("first run: says what makes opportunities appear and offers a way in", () => {
    render(<OpportunitiesEmpty kind="none" slug="fixture-ws" clearHref="/x" refresh={<button type="button">Refresh now</button>} />);
    expect(screen.getByText("No opportunities yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Set your offers" }).getAttribute("href")).toBe("/app/fixture-ws/settings/business#offers");
    expect(screen.getByRole("button", { name: "Refresh now" })).toBeTruthy();
  });
  it("filters with no match offer to clear them; past the last page goes back", () => {
    render(<OpportunitiesEmpty kind="filtered" slug="fixture-ws" clearHref="/app/fixture-ws/leads/opportunities" />);
    expect(screen.getByRole("link", { name: "Clear filters" }).getAttribute("href")).toBe("/app/fixture-ws/leads/opportunities");
    cleanup();
    render(<OpportunitiesEmpty kind="past-end" slug="fixture-ws" clearHref="/first" />);
    expect(screen.getByRole("link", { name: "Back to the first page" }).getAttribute("href")).toBe("/first");
  });
});

describe("filters in the address", () => {
  it("keeps only meaningful values, and defaults to open opportunities by score", () => {
    const sp = new URLSearchParams("status=won&assignee=me&min_score=150&explained=maybe&offer=not-a-uuid&q=Fixture");
    expect(readOppFilters(sp)).toEqual({ status: "won", assignee: "me", q: "Fixture" });
    expect(oppSqlFilter({})).toEqual({ status: "open" });
    expect(readOppSort(new URLSearchParams("sort=bogus"))).toBe("score");
    expect(readPage(new URLSearchParams("page=3"))).toBe(3);
    expect(readPage(new URLSearchParams("page=-1"))).toBe(1);
  });
});

describe("a task's done box", () => {
  it("shows the error and puts the box back when saving fails", async () => {
    setTaskDone.mockResolvedValueOnce({ error: "Task not found." });
    render(<TaskDone slug="fixture-ws" taskId="00000000-0000-0000-0000-000000000001" done={false} label="Fixture task" />);
    const box = screen.getByRole("checkbox");
    await userEvent.click(box);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Task not found."));
    expect(box.getAttribute("aria-checked")).toBe("false");
  });
});
