// @vitest-environment jsdom
// A manual run that ends while its dialog is closed (every run on more than 10 records goes to the background, and
// any run can be hidden) reloads the page, and tells Find which Directory people changed (docs/action-results.md).
// Before, only the dialog refreshed, and only while it stayed open.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DATA_CHANGED_EVENT, type DataChange } from "@/lib/data-changed";

const refresh = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), useParams: () => ({ slug: "fixture" }) }));
vi.mock("@/app/manual-run-actions", () => ({ cancelManualRun: async () => ({}) }));
vi.mock("@/lib/supabase/client", () => {
  const query = (table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      in: () => q,
      gte: () => q,
      order: () => q,
      limit: async () => ({ data: db.rows }),
      maybeSingle: async () => ({ data: table === "workspaces" ? { id: "ws-1" } : null }),
    };
    return q;
  };
  return { createClient: () => ({ from: query }) };
});

import { ManualRunsPanel } from "./manual-runs-panel";

beforeAll(() => {
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(() => {
  cleanup();
  refresh.mockReset();
});

const row = (status: string, result: unknown = null) => ({
  id: "run-1",
  kind: "directory_enrich_now",
  status,
  payload: { person_ids: [7, 8] },
  progress: status === "running" ? { stage: "Checking emails", detail: "1 of 2 people", percent: 40 } : null,
  result,
  error: null,
  attempts: 1,
  created_at: new Date().toISOString(),
  finished_at: status === "done" ? new Date().toISOString() : null,
  cancel_requested_at: null,
});

describe("Manual runs panel", () => {
  it("reloads the page and announces the changed people when a run it follows ends", async () => {
    const changes: DataChange[] = [];
    const on = (e: Event) => changes.push((e as CustomEvent<DataChange>).detail);
    window.addEventListener(DATA_CHANGED_EVENT, on);
    db.rows = [row("running")];
    render(<ManualRunsPanel />);
    expect(await screen.findByText(/\(Directory\): 2 records/)).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();

    db.rows = [row("done", { kind: "enrich", message: "Enrichment done: 2 updated.", touched: { directory_person_ids: [7, 8] }, items: [] })];
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    expect(changes).toContainEqual({ source: "manual-run", directoryPersonIds: [7, 8] });

    // Later polls of the same finished run don't reload again.
    window.dispatchEvent(new CustomEvent("climbos:manual-run"));
    await new Promise((r) => setTimeout(r, 300));
    expect(refresh).toHaveBeenCalledTimes(1);
    window.removeEventListener(DATA_CHANGED_EVENT, on);
  });

  it("a run that fails part-way reloads too (what it saved before failing shows)", async () => {
    db.rows = [row("running")];
    render(<ManualRunsPanel />);
    await screen.findByText(/\(Directory\)/);
    db.rows = [{ ...row("failed"), error: "The mail server stopped answering." }];
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), { timeout: 5_000 });
  });
});
