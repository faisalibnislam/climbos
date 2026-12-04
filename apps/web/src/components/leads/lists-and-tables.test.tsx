// @vitest-environment jsdom
// People lists and table basics (docs/audit-basics-2026-12.md items 5 and 13): People's bulk bar on a list of
// people has Remove from list with Undo; Columns saves what a person hides; a list's name renames itself as it is
// typed; column headers sort both ways; the pager has First, Previous and Next; Last contacted reads plainly.
// Server actions are stubbed.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const actions = vi.hoisted(() => ({
  removePeopleFromList: vi.fn(async () => ({ ok: 'Took 2 people out of "Founders".', undo: "batch-1", count: 2 })),
  undoPeopleListRemoval: vi.fn(async () => ({ ok: "Put back 2 people.", count: 2 })),
  renameList: vi.fn(async () => ({ ok: true })),
  emailList: vi.fn(async () => ({ href: "/app/acme/outreach/campaigns/b-1/people?list=l-1" })),
  setTableColumns: vi.fn(async () => ({ ok: true })),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/app/list-actions", () => actions);
vi.mock("@/components/ui/toast", async (orig) => ({ ...(await orig<typeof import("@/components/ui/toast")>()), toast }));
vi.mock("@/app/leads-enrich-actions", () => ({ addSelectedToList: vi.fn(async () => ({ ok: "Added" })) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ addPeople: vi.fn(), createCampaignDraft: vi.fn() }));
vi.mock("@/app/manual-run-actions", () => ({ startManualRun: vi.fn(async () => ({ requestId: "r" })), cancelManualRun: vi.fn() }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "idle" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), useParams: () => ({ slug: "acme" }), usePathname: () => "/app/acme/leads/contacts", useSearchParams: () => new URLSearchParams() }));

import { PeopleSelectionBar } from "./people-selection-bar";
import { ColumnChooser } from "./column-chooser";
import { Pager, SortHeader, contactedText, hiddenColumns } from "./table-basics";
import { ListName, RENAME_LIST_EVENT } from "@/app/app/[slug]/leads/lists/list-name";
import { SelectRow } from "@/components/manual-run/selection";
import { UIProvider } from "@/components/ui";
import { pageLinks, peopleFilter, readSortDir, sortChanges, withParams } from "@/lib/leads-filters";

afterEach(cleanup);
beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockClear());
  toast.mockClear();
});

describe("People on a list of people", () => {
  const setup = (list: { id: string; name: string } | null) => {
    render(
      <UIProvider>
        <SelectRow scope="people" id="p1" value="p1" label="Amelia Brown" />
        <SelectRow scope="people" id="p2" value="p2" label="Leo Evans" />
        <PeopleSelectionBar slug="acme" canPay total={2} lists={["Founders"]} campaigns={[]} list={list} />
      </UIProvider>,
    );
  };

  it("takes the ticked people out, with no confirm, and Undo puts them back", async () => {
    setup({ id: "l-1", name: "Founders" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Amelia Brown" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Leo Evans" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove from list" }));
    await waitFor(() => expect(actions.removePeopleFromList).toHaveBeenCalledWith("acme", "l-1", ["p1", "p2"]));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [text, opts] = toast.mock.calls[0] as unknown as [string, { action?: { label: string; onClick: () => void } }];
    expect(text).toBe('Took 2 people out of "Founders".');
    expect(opts.action?.label).toBe("Undo");
    act(() => opts.action!.onClick());
    await waitFor(() => expect(actions.undoPeopleListRemoval).toHaveBeenCalledWith("acme", "batch-1"));
  });

  it("offers Remove from list only on a list", async () => {
    setup(null);
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Amelia Brown" }));
    expect(screen.queryByRole("button", { name: "Remove from list" })).toBeNull();
    expect(screen.getByRole("button", { name: /Add to list/ })).toBeTruthy();
  });
});

describe("Columns", () => {
  it("saves the columns a person hides as they tick, and keeps the first column", async () => {
    render(
      <UIProvider>
        <ColumnChooser table="people" hidden={["consent"]} />
      </UIProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: /Columns/ }));
    expect(screen.queryByRole("checkbox", { name: "Name" })).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Permission" }) as HTMLElement).getAttribute("aria-checked")).toBe("false");
    await userEvent.click(screen.getByRole("checkbox", { name: "Intent" }));
    await waitFor(() => expect(actions.setTableColumns).toHaveBeenCalledWith("people", ["consent", "intent"]));
    await userEvent.click(screen.getByRole("checkbox", { name: "Permission" }));
    await waitFor(() => expect(actions.setTableColumns).toHaveBeenLastCalledWith("people", ["intent"]));
  });

  it("reads only known columns from what's stored", () => {
    expect(hiddenColumns({ people: ["intent", "nope", 3, "intent"], companies: ["tools"] }, "people")).toEqual(["intent"]);
    expect(hiddenColumns(null, "companies")).toEqual([]);
  });
});

describe("Renaming a list", () => {
  it("turns the name into a field that saves itself as it is typed", async () => {
    render(
      <UIProvider>
        <ListName slug="acme" id="l-1" name="Founders" href="/app/acme/leads/contacts?list=l-1" canEdit />
      </UIProvider>,
    );
    expect(screen.getByRole("link", { name: "Founders" }).getAttribute("href")).toBe("/app/acme/leads/contacts?list=l-1");
    act(() => {
      window.dispatchEvent(new CustomEvent(RENAME_LIST_EVENT, { detail: "l-1" }));
    });
    const field = await screen.findByRole("textbox", { name: "List name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Founders to call");
    await waitFor(() => expect(actions.renameList).toHaveBeenLastCalledWith("acme", "l-1", "Founders to call"), { timeout: 3000 });
  });
});

describe("sorting, paging and last contacted", () => {
  it("a header sorts by its column, and again the other way", () => {
    const base = "/app/acme/leads/contacts";
    const sp = { q: "cto", page: "3" };
    expect(withParams(base, sp, { page: null, ...sortChanges("name", "asc", "new") })).toBe(`${base}?q=cto&sort=name`);
    expect(withParams(base, sp, { page: null, ...sortChanges("name", "desc", "new") })).toBe(`${base}?q=cto&sort=name&dir=desc`);
    expect(withParams(base, sp, { page: null, ...sortChanges("new", "desc", "new") })).toBe(`${base}?q=cto`);
    expect(readSortDir({ sort: "name" }, "name")).toBe("asc");
    expect(readSortDir({ sort: "contacted" }, "contacted")).toBe("desc");
    expect(readSortDir({ dir: "asc" }, "contacted")).toBe("asc");
    render(<SortHeader label="Name" href="/x?sort=name&dir=desc" active dir="asc" />);
    expect(screen.getByRole("link", { name: /Name, sorted ascending/ }).getAttribute("href")).toBe("/x?sort=name&dir=desc");
  });

  it("pages with First, Previous and Next, keeping the view", () => {
    const base = "/app/acme/leads/companies";
    const links = pageLinks(base, { sort: "name", page: "3" }, 3, 1000);
    expect(links).toEqual({ first: `${base}?sort=name`, prev: `${base}?sort=name&page=2`, next: `${base}?sort=name&page=4`, label: "Page 3 of 10" });
    expect(pageLinks(base, {}, 1, 80)).toBeNull();
    expect(pageLinks(base, {}, 10, 1000)!.next).toBeNull();
    render(<Pager links={pageLinks(base, {}, 2, 250)} />);
    expect(screen.getByRole("link", { name: "Previous" }).getAttribute("href")).toBe(base);
    expect(screen.getByRole("link", { name: "Next" }).getAttribute("href")).toBe(`${base}?page=3`);
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
  });

  it("People's address reads Last contacted and a list of people", () => {
    const { f, tags } = peopleFilter({ contacted: "over30d", list: "00000000-0000-4000-8000-000000000001" });
    expect(f).toEqual({ contacted: "over30d", saved_list: "00000000-0000-4000-8000-000000000001" });
    expect(tags).toEqual([{ key: "contacted", label: "Last contacted: not in the last 30 days" }]);
    expect(peopleFilter({ contacted: "soon", list: "nope" }).f).toEqual({});
  });

  it("says plainly when someone was last contacted", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    expect(contactedText(null, now)).toBeNull();
    expect(contactedText("2026-12-04T08:00:00Z", now)).toBe("Today");
    expect(contactedText("2026-12-03T08:00:00Z", now)).toBe("Yesterday");
    expect(contactedText("2026-11-29T12:00:00Z", now)).toBe("5 days ago");
    expect(contactedText("2026-11-01T12:00:00Z", now)).toBe("4 weeks ago");
    expect(contactedText("2026-06-01T12:00:00Z", now)).toBe("1 Jun 2026");
  });
});
