// @vitest-environment jsdom
// Leads › People's "Select all N matching": Add to list, Remove from list and Enrich send the page's search params so
// the server works out everyone matching (like Companies), instead of the ticked page. Server actions are stubbed.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const actions = vi.hoisted(() => ({
  removePeopleFromList: vi.fn(async () => ({ ok: "Took them out.", count: 2 })),
  removeMatchingPeopleFromList: vi.fn(async () => ({ ok: 'Took 40 people out of "Founders".', undo: "batch-9", count: 40 })),
  undoPeopleListRemoval: vi.fn(async () => ({ ok: "Put back 40 people.", count: 40 })),
}));
const enrich = vi.hoisted(() => ({ addSelectedToList: vi.fn(async (_: unknown, fd: FormData) => ({ ok: `Added ${fd.get("people_query") ? 40 : 2} to "Founders".` })) }));
const runs = vi.hoisted(() => ({ startManualRun: vi.fn(async () => ({ requestId: "est-1" })), cancelManualRun: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
const QUERY = "roles=founder&list=l-1";
vi.mock("@/app/list-actions", () => actions);
vi.mock("@/components/ui/toast", async (orig) => ({ ...(await orig<typeof import("@/components/ui/toast")>()), toast }));
vi.mock("@/app/leads-enrich-actions", () => enrich);
vi.mock("@/app/outreach-campaign-actions", () => ({ addPeople: vi.fn(), createCampaignDraft: vi.fn() }));
vi.mock("@/app/lead-marks-actions", () => ({ setOwner: vi.fn(), setLeadStatus: vi.fn(), tagRecords: vi.fn(), createTag: vi.fn(), updateTag: vi.fn(), deleteTag: vi.fn() }));
vi.mock("@/app/manual-run-actions", () => runs);
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "idle" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), useParams: () => ({ slug: "acme" }), usePathname: () => "/app/acme/leads/contacts", useSearchParams: () => new URLSearchParams(QUERY) }));

import { PeopleSelectionBar } from "./people-selection-bar";
import { SelectRow, clearPicked } from "@/components/manual-run/selection";
import { UIProvider } from "@/components/ui";

afterEach(() => {
  clearPicked("people");
  cleanup();
});
beforeEach(() => {
  [...Object.values(actions), ...Object.values(enrich), ...Object.values(runs)].forEach((f) => f.mockClear());
  toast.mockClear();
});

const setup = async (allMatching: boolean) => {
  render(
    <UIProvider>
      <SelectRow scope="people" id="p1" value="p1" label="Amelia Brown" />
      <SelectRow scope="people" id="p2" value="p2" label="Leo Evans" />
      <PeopleSelectionBar slug="acme" canPay total={40} lists={["Founders"]} campaigns={[]} list={{ id: "l-1", name: "Founders" }} />
    </UIProvider>,
  );
  await userEvent.click(screen.getByRole("checkbox", { name: "Select Amelia Brown" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Select Leo Evans" }));
  if (allMatching) await userEvent.click(screen.getByRole("button", { name: "Select all 40 matching" }));
};

describe("People: Select all N matching", () => {
  it("Remove from list takes everyone matching on the server, with Undo", async () => {
    await setup(true);
    expect(screen.getByText("All 40 matching selected")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Remove from list" }));
    await waitFor(() => expect(actions.removeMatchingPeopleFromList).toHaveBeenCalledWith("acme", "l-1", QUERY));
    expect(actions.removePeopleFromList).not.toHaveBeenCalled();
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [text, opts] = toast.mock.calls[0] as unknown as [string, { action?: { label: string } }];
    expect(text).toBe('Took 40 people out of "Founders".');
    expect(opts.action?.label).toBe("Undo");
  });

  it("Add to list sends the page's search, not the ticked page", async () => {
    await setup(true);
    await userEvent.click(screen.getByRole("button", { name: /Add to list/ }));
    expect(await screen.findByText("Add 40 people to a list")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Founders" }));
    await waitFor(() => expect(enrich.addSelectedToList).toHaveBeenCalled());
    const fd = enrich.addSelectedToList.mock.calls[0]![1] as FormData;
    expect([fd.get("people_query"), fd.get("contact_ids"), fd.get("list_name")]).toEqual([QUERY, null, "Founders"]);
  });

  it("Enrich runs on all matching through the server's filter", async () => {
    await setup(true);
    await userEvent.click(screen.getByRole("button", { name: /Enrich/ }));
    await waitFor(() => expect(runs.startManualRun).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true, target: { people_query: QUERY } })));
  });

  it("ticked rows still send their ids", async () => {
    await setup(false);
    await userEvent.click(screen.getByRole("button", { name: /Enrich/ }));
    await waitFor(() => expect(runs.startManualRun).toHaveBeenCalledWith(expect.objectContaining({ target: { contact_ids: ["p1", "p2"] } })));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Remove from list" }));
    await waitFor(() => expect(actions.removePeopleFromList).toHaveBeenCalledWith("acme", "l-1", ["p1", "p2"]));
  });
});
