// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useEffect, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import { filtersFromQuery, searchBody, type SearchRequest } from "@/lib/directory-search";
import { createFakeDirectoryClient, samplePeople, type FakeDirectory } from "@/lib/directory-search-fake";
import { makeFakeJob } from "./job-view";
import { PeopleSearch } from "./people-search";

// Enrich (the manual run dialog) is a server action; these tests don't start runs.
vi.mock("@/app/manual-run-actions", () => ({ startManualRun: async () => ({ error: "not in tests" }), cancelManualRun: async () => ({}) }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

beforeAll(() => {
  // jsdom lacks a few browser APIs the popups use for positioning and animation.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

const FastJob = makeFakeJob({ stepMs: 30, result: { added: 60, already: 0, skipped: 0, limited: 0 } });

function setup({ query = "", canEdit = true, fake = createFakeDirectoryClient({ people: samplePeople(60, 5) }), debounceMs = 300, pageSize = 25, urlLagMs = 0 }: { query?: string; canEdit?: boolean; fake?: FakeDirectory; debounceMs?: number; pageSize?: number; urlLagMs?: number } = {}) {
  const urls: string[] = [];
  const controls: { go?: (q: string) => void } = {};
  function Harness() {
    const [q, setQ] = useState(query);
    useEffect(() => {
      controls.go = setQ;
    }, []);
    const onQueryChange = useCallback((next: string) => {
      urls.push(next);
      if (urlLagMs) setTimeout(() => setQ(next), urlLagMs);
      else setQ(next);
    }, []);
    return (
      <UIProvider>
        <PeopleSearch ws="ws-1" slug="acme" canEdit={canEdit} client={fake} lists={[{ id: "list-1", name: "Dentists" }]} remaining={null} query={q} onQueryChange={onQueryChange} JobView={FastJob} debounceMs={debounceMs} pageSize={pageSize} />
      </UIProvider>
    );
  }
  render(<Harness />);
  const searches = () => fake.calls.filter((c) => c.method === "search").map((c) => c.args[0] as SearchRequest);
  return { fake, urls, searches, go: (q: string) => act(() => controls.go?.(q)) };
}

const heading = () => screen.getByRole("heading", { level: 2, name: /people|person|Searching/ });
const rows = () => screen.getAllByRole("row").slice(1);

describe("Directory people search", () => {
  it("searches on load and shows the total, rows and facet counts", async () => {
    const { fake } = setup();
    await waitFor(() => expect(heading().textContent).toContain("60 people"));
    expect(rows()).toHaveLength(25);
    const expected = await fake.search(searchBody("ws-1", {}));
    const vp = expected.facets.seniority?.find((b) => b.value === "vp")?.count;
    expect(vp).toBeGreaterThan(0);
    const row = screen.getByRole("checkbox", { name: "Vice president" }).closest("label")!;
    expect(row.textContent).toContain(`Vice president${vp}`);
  });

  it("filters by a facet after the debounce and writes it to the URL", async () => {
    const user = userEvent.setup();
    const { urls, searches } = setup();
    await waitFor(() => expect(heading().textContent).toContain("60 people"));
    await user.click(screen.getByRole("checkbox", { name: "Vice president" }));
    expect(urls).toEqual([]);
    await waitFor(() => expect(urls).toEqual(["seniority=vp"]));
    await waitFor(() => expect(searches().at(-1)?.person).toEqual({ seniority: ["vp"] }));
    await waitFor(() => expect(rows().every((r) => r.textContent?.includes("VP Sales"))).toBe(true));
  });

  it("waits for typing to pause before searching keywords", async () => {
    const user = userEvent.setup();
    const { urls, searches } = setup();
    await waitFor(() => expect(searches()).toHaveLength(1));
    await user.type(screen.getByRole("textbox", { name: /Search people/ }), "acme");
    await waitFor(() => expect(urls).toEqual(["q=acme"]));
    await waitFor(() => expect(searches()).toHaveLength(2));
    expect(searches()[1].keywords).toBe("acme");
  });

  it("keeps what's typed when an older URL update lands after a newer push", async () => {
    const user = userEvent.setup();
    const { urls } = setup({ debounceMs: 20, urlLagMs: 400 });
    await waitFor(() => expect(heading().textContent).toContain("60 people"));
    const box = screen.getByRole("textbox", { name: /Search people/ }) as HTMLInputElement;
    await user.type(box, "marketin");
    await waitFor(() => expect(urls).toEqual(["q=marketin"]));
    await user.type(box, "g director");
    await waitFor(() => expect(urls.at(-1)).toBe("q=marketing+director"));
    // Both URL updates land, the older one first, while the newer is still pending.
    await new Promise((r) => setTimeout(r, 900));
    expect(box.value).toBe("marketing director");
    expect(urls.at(-1)).toBe("q=marketing+director");
  });

  it("adds and removes include and exclude chips", async () => {
    const user = userEvent.setup();
    const { urls } = setup({ debounceMs: 20 });
    await waitFor(() => expect(heading().textContent).toContain("60 people"));
    await user.type(screen.getByRole("combobox", { name: "Job titles to include" }), "CEO{Enter}");
    expect(screen.getByRole("button", { name: "Remove CEO" })).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Exclude some" })[0]);
    await user.type(screen.getByRole("combobox", { name: "Job titles to exclude" }), "Intern{Enter}");
    await waitFor(() => expect(urls.at(-1)).toBe("title=CEO&title_not=Intern"));
    await user.click(screen.getByRole("button", { name: "Remove CEO" }));
    await waitFor(() => expect(urls.at(-1)).toBe("title_not=Intern"));
  });

  it("follows the URL on back and forward", async () => {
    const { searches, go } = setup({ query: "seniority=founder" });
    await waitFor(() => expect(searches().at(-1)?.person).toEqual({ seniority: ["founder"] }));
    expect(screen.getByRole("checkbox", { name: "Founder" }).getAttribute("aria-checked")).toBe("true");
    go("dept=sales&sort=name.asc");
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Sales" }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByRole("checkbox", { name: "Founder" }).getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(searches().at(-1)).toMatchObject({ person: { department: ["sales"] }, sort: { field: "name", dir: "asc" } }));
    expect(screen.getByRole("button", { name: "Sort: Name, A to Z" })).toBeTruthy();
  });

  it("selects all matching and adds them through the background job", async () => {
    const user = userEvent.setup();
    const { fake, searches } = setup({ query: "country=US" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const total = (await fake.search(searchBody("ws-1", filtersFromQuery("country=US")))).total;
    await user.click(screen.getByRole("checkbox", { name: "Select everyone shown" }));
    await user.click(screen.getByRole("button", { name: `Select all ${total} people matching` }));
    const bar = screen.getByRole("region", { name: "Selected people" });
    expect(bar.textContent).toContain(`All ${total} people selected`);
    await user.click(within(bar).getByRole("button", { name: "Add to my leads" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(`Add ${total} people to your leads?`);
    const before = searches().length;
    await user.click(within(dialog).getByRole("button", { name: "Add to my leads" }));
    await waitFor(() => expect(fake.calls.some((c) => c.method === "addMatching")).toBe(true));
    expect(fake.calls.find((c) => c.method === "addMatching")?.args[0]).toEqual({ ws: "ws-1", person: { countries: ["US"] }, max: total });
    // The job panel shows, then the search refreshes when it finishes.
    await waitFor(() => expect(searches().length).toBeGreaterThan(before));
    expect(await screen.findByText("Added 60 people to your leads.")).toBeTruthy();
  });

  it("adds ticked people with the existing add-to-leads call and marks them", async () => {
    const user = userEvent.setup();
    const { fake } = setup();
    await waitFor(() => expect(rows()).toHaveLength(25));
    const open = fake.people.filter((p) => !p.in_workspace).slice(0, 2);
    for (const p of open) await user.click(screen.getAllByRole("checkbox", { name: `Select ${p.full_name}` })[0]);
    const bar = screen.getByRole("region", { name: "Selected people" });
    expect(bar.textContent).toContain("2 selected");
    await user.click(within(bar).getByRole("button", { name: "Add to my leads" }));
    await waitFor(() => expect(fake.calls.find((c) => c.method === "addToLeads")?.args).toEqual(["ws-1", open.map((p) => p.id)]));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Selected people" })).toBeNull());
  });

  it("keeps the selection when loading more", async () => {
    const user = userEvent.setup();
    const { fake } = setup();
    await waitFor(() => expect(rows()).toHaveLength(25));
    const first = fake.people.find((p) => !p.in_workspace)!;
    await user.click(screen.getAllByRole("checkbox", { name: `Select ${first.full_name}` })[0]);
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(rows()).toHaveLength(50));
    expect(screen.getAllByRole("checkbox", { name: `Select ${first.full_name}` })[0].getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("region", { name: "Selected people" }).textContent).toContain("1 selected");
  });

  it("saves the current search and opens it again", async () => {
    const user = userEvent.setup();
    const { fake, urls, go } = setup({ query: "seniority=vp&country=US" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    await user.click(screen.getByRole("button", { name: "Saved searches" }));
    expect(await screen.findByText(/Nothing saved yet/)).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "Save this search" }), "US VPs");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fake.saved).toHaveLength(1));
    expect(fake.saved[0].filters).toEqual({ person: { seniority: ["vp"], countries: ["US"] } });
    await user.keyboard("{Escape}");

    go("");
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Vice president" }).getAttribute("aria-checked")).toBe("false"));
    await user.click(screen.getByRole("button", { name: "Saved searches" }));
    await user.click(await screen.findByRole("button", { name: "US VPs" }));
    await waitFor(() => expect(urls.at(-1)).toBe("seniority=vp&country=US"));
  });

  it("shows a progress bar only once a search takes more than 0.5 s", async () => {
    const fake = createFakeDirectoryClient({ people: samplePeople(30, 2), delayMs: 1_000 });
    setup({ fake });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("progressbar")).toBeNull();
    const bar = await screen.findByRole("progressbar", { name: "Searching the Directory" }, { timeout: 1_000 });
    expect(bar).toBeTruthy();
    expect(screen.getByText(/Matching people to your filters|Counting the results/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull(), { timeout: 2_000 });
    expect(heading().textContent).toContain("30 people");
  });

  it("suggests what to remove when nothing matches", async () => {
    const user = userEvent.setup();
    const { urls } = setup({ query: "q=nobody-at-all&seniority=vp" });
    expect(await screen.findByText("No one matches this search")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove the keywords" }));
    await waitFor(() => expect(urls.at(-1)).toBe("seniority=vp"));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
  });

  it("says the Directory is empty, not what to remove, when it has no people", async () => {
    setup({ query: "q=marketing&seniority=vp", fake: createFakeDirectoryClient({ people: [] }) });
    expect(await screen.findByText("The Directory has no people yet")).toBeTruthy();
    expect(screen.queryByText(/Try removing/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove the keywords" })).toBeNull();
  });

  it("opens the person sheet with their email kind", async () => {
    const user = userEvent.setup();
    const { fake } = setup({ query: "personal_email=1" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const p = fake.people.find((x) => x.email_class === "personal")!;
    await user.click(screen.getAllByRole("button", { name: p.full_name! })[0]);
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Personal")).toBeTruthy();
    expect(within(sheet).getByText(/Outreach to personal emails is limited/)).toBeTruthy();
    expect(within(sheet).getByText(p.company!.name!)).toBeTruthy();
  });

  it("lets viewers search but not select or add", async () => {
    setup({ canEdit: false });
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(screen.queryByRole("checkbox", { name: "Select everyone shown" })).toBeNull();
    expect(screen.getByText(/Viewers can search/)).toBeTruthy();
  });
});
