// @vitest-environment jsdom
// Find's speed work: the page before the counts, counts only for open filter sections, estimated totals labelled as
// estimates with an exact count on request, and the next page ready before "Load more".
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import { facetsForSections, type SearchRequest } from "@/lib/directory-search";
import { createFakeDirectoryClient, samplePeople, type FakeDirectory } from "@/lib/directory-search-fake";
import { PeopleSearch } from "./people-search";

vi.mock("@/app/manual-run-actions", () => ({ startManualRun: async () => ({ error: "not in tests" }), cancelManualRun: async () => ({}) }));
vi.mock("@/app/leads-enrich-actions", () => ({ addSelectedToList: async () => ({ error: "not in tests" }) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ addPeople: async () => ({ error: "not in tests" }), createCampaignDraft: async () => ({ error: "not in tests" }) }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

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

function setup(fake: FakeDirectory, query = "") {
  function Harness() {
    const [q, setQ] = useState(query);
    return (
      <UIProvider>
        <PeopleSearch ws="ws-1" slug="acme" canEdit client={fake} lists={[]} remaining={null} query={q} onQueryChange={setQ} debounceMs={10} />
      </UIProvider>
    );
  }
  render(<Harness />);
  const counts = () => fake.calls.filter((c) => c.method === "searchCounts").map((c) => c.args[0] as SearchRequest);
  return { counts };
}

const heading = () => screen.getByRole("heading", { level: 2, name: /people|person|Searching|Counting/ });
const rows = () => screen.getAllByRole("row").slice(1);

describe("Find: page first, then counts", () => {
  it("shows the people while the counts are still coming, without moving the table", async () => {
    const fake = createFakeDirectoryClient({ people: samplePeople(60, 5), countsDelayMs: 700 });
    setup(fake);
    await waitFor(() => expect(rows().length).toBe(25));
    expect(heading().textContent).toBe("Counting people");
    expect(screen.getByTestId("counts-progress").textContent).toContain("Counting everyone who matches");
    // The page asked for no counts; the counts came after it, in their own request.
    const order = fake.calls.map((c) => c.method).filter((m) => m === "searchPage" || m === "searchCounts");
    expect(order[0]).toBe("searchPage");
    expect((fake.calls[0].args[0] as SearchRequest).facets).toEqual([]);
    await waitFor(() => expect(heading().textContent).toBe("60 people"), { timeout: 2_000 });
    expect(screen.queryByTestId("counts-progress")).toBeNull();
  });

  it("counts only the open filter sections, and a section's counts when it opens", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(60, 5) });
    const { counts } = setup(fake);
    await waitFor(() => expect(heading().textContent).toBe("60 people"));
    expect(counts()).toHaveLength(1);
    expect(counts()[0].facets).toEqual(["seniority"]);
    const filters = screen.getAllByRole("group", { name: "Filters" })[0];
    await user.click(within(filters).getByRole("button", { name: /Department/ }));
    await waitFor(() => expect(counts()).toHaveLength(2));
    expect(counts()[1].facets).toEqual(["department"]);
    // Its counts show; the seniority counts already there stay.
    const sales = await within(filters).findByText("Sales");
    expect(sales.closest("label")?.textContent).toMatch(/Sales\d/);
    // Closing and opening again asks nothing new.
    await user.click(within(filters).getByRole("button", { name: /Department/ }));
    await user.click(within(filters).getByRole("button", { name: /Department/ }));
    await new Promise((r) => setTimeout(r, 50));
    expect(counts()).toHaveLength(2);
  });

  it("labels an estimated total as an estimate and counts exactly on request", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(260, 5), sampledAbove: 100 });
    const { counts } = setup(fake);
    await waitFor(() => expect(heading().textContent).toBe("About 300 people"));
    expect(screen.getByText(/Estimated from a 1% sample/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Exact count" }));
    await waitFor(() => expect(heading().textContent).toBe("260 people"));
    expect(counts().at(-1)).toMatchObject({ exact: true, facets: [] });
    expect(screen.queryByText(/Estimated from a 1% sample/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Exact count" })).toBeNull();
  });

  it("has the next page ready before Load more", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(60, 5) });
    setup(fake);
    await waitFor(() => expect(heading().textContent).toBe("60 people"));
    await waitFor(() => expect(fake.calls.some((c) => c.method === "searchPage" && (c.args[0] as SearchRequest).cursor === "25")).toBe(true));
    const asked = fake.calls.length;
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(rows().length).toBe(50));
    // Served from the prefetch: no new page request for that cursor.
    expect(fake.calls.slice(asked).filter((c) => c.method === "searchPage" && (c.args[0] as SearchRequest).cursor === "25")).toHaveLength(0);
  });

  it("maps sections to their facets", () => {
    expect(facetsForSections(["titles", "seniority"])).toEqual(["seniority"]);
    expect(facetsForSections(["location", "contact", "distance"])).toEqual(["country", "state", "email_status", "email_class"]);
    expect(facetsForSections([])).toEqual([]);
  });
});
