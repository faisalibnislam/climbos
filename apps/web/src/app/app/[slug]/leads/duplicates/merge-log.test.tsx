// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui";
import { undoSummary, type UndoResult } from "@/lib/merge-log";
import { MergeLog, type MergeLogEntry } from "./merge-log";

// Leads › Duplicates › Merge log: entries, Undo after the app's own dialog says what comes back, and the
// result saying what came back and which newer values stayed.

vi.mock("next/navigation", () => ({ usePathname: () => "/app/acme/leads/duplicates", useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/duplicates-actions", () => ({
  undoMerge: vi.fn(async () => ({ ok: "2 companies back, with 1 person and 1 deal. Undo Me keeps its newer phone: it changed after the merge." })),
}));
import { undoMerge } from "@/app/duplicates-actions";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

const day = 86_400_000;
const entry = (over: Partial<MergeLogEntry>): MergeLogEntry => ({
  id: "11111111-1111-4111-8111-111111111111",
  kind: "companies",
  keep_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  keep_name: "Undo Me",
  merged_ids: ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
  merged_names: ["Undo Me Ltd", "Undo Me Limited"],
  moved: { "public.contacts": 1, "public.deals": 1 },
  merged_by: "u1",
  merged_by_name: "Mia Member",
  merged_at: new Date().toISOString(),
  undo_until: new Date(Date.now() + 30 * day).toISOString(),
  undone_at: null,
  undone_by: null,
  undone_by_name: null,
  undo_result: null,
  ...over,
});

describe("the workspace merge log", () => {
  it("shows who merged what into what, and Undo only while it's possible and for people who can merge", async () => {
    const entries = [
      entry({}),
      entry({ id: "22222222-2222-4222-8222-222222222222", undone_at: new Date().toISOString(), undone_by_name: "Olive Owner" }),
      entry({ id: "33333333-3333-4333-8333-333333333333", undo_until: new Date(Date.now() - day).toISOString() }),
    ];
    const { rerender } = render(
      <UIProvider>
        <MergeLog slug="acme" kind="companies" entries={entries} canEdit />
      </UIProvider>,
    );
    expect(screen.getAllByText("Undo Me Ltd, Undo Me Limited")).toHaveLength(3);
    expect(screen.getAllByText(/1 person and 1 deal moved/).length).toBe(3);
    expect(screen.getByText(/Undone by Olive Owner/)).toBeTruthy();
    expect(screen.getByText(/Undo ended/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    rerender(
      <UIProvider>
        <MergeLog slug="acme" kind="companies" entries={entries} canEdit={false} />
      </UIProvider>,
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("asks in the app's own dialog what comes back, then says what came back", async () => {
    const native = vi.spyOn(window, "confirm");
    render(
      <UIProvider>
        <MergeLog slug="acme" kind="companies" entries={[entry({})]} canEdit />
      </UIProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    const d = await screen.findByRole("alertdialog");
    expect(within(d).getByText("Undo the merge into Undo Me?")).toBeTruthy();
    expect(d.textContent).toContain("Undo Me Ltd and Undo Me Limited come back as separate companies, as they were, with their 1 person and 1 deal");
    expect(d.textContent).toContain("Anything changed since the merge stays as it is now");
    await userEvent.click(within(d).getByRole("button", { name: "Undo merge" }));
    expect(await screen.findByText(/keeps its newer phone/)).toBeTruthy();
    expect(undoMerge).toHaveBeenCalledWith("acme", "11111111-1111-4111-8111-111111111111");
    expect(native).not.toHaveBeenCalled();
  });

  it("words the result: what came back, newer values kept, what stayed and the notes", () => {
    const r: UndoResult = {
      restored: 1,
      links_back: { "public.contacts": 2, "public.activities": 0 },
      rows_back: { "public.lead_list_members": 1 },
      kept_newer: ["phone", "lat", "lon"],
      not_back: { "public.deals": 1 },
      notes: ["Kim stays unsubscribed: a merged record had unsubscribed. Change it on their page if that was wrong."],
    };
    expect(undoSummary("companies", r, "Acme")).toBe(
      "1 company back, with 2 people and 1 list entry. Acme keeps its newer phone and location: they changed after the merge. 1 deal stayed where it is: changed or removed since the merge. Kim stays unsubscribed: a merged record had unsubscribed. Change it on their page if that was wrong.",
    );
  });
});
