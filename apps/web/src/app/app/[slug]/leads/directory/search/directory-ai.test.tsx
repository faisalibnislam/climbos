// @vitest-environment jsdom
// The Directory's lead finding from the business profile: suggested searches (rules and the local model),
// the Best fit order with its reasons and the plain-order switch, and the Can reach filter.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import { directoryProfileAi, profileTargets, type DirectoryProfileAi } from "@climbos/leads/business-profile";
import type { SearchRequest } from "@/lib/directory-search";
import { createFakeDirectoryClient, samplePeople } from "@/lib/directory-search-fake";
import { noDirectoryAi, type DirectoryAiClient } from "@/lib/directory-ai";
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
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const profile = directoryProfileAi(
  profileTargets({
    profile: {
      oneLiner: "Route planning for delivery fleets",
      icp: { industries: ["Logistics"], countries: ["Canada"], roles: [{ title: "Operations Director", seniority: "director", department: "operations" }, { title: "Head of Marketing", seniority: null, department: null }] },
    },
  }),
)!;

function setup({ profileAi = profile, ai = noDirectoryAi, query = "" }: { profileAi?: DirectoryProfileAi | null; ai?: DirectoryAiClient; query?: string } = {}) {
  const fake = createFakeDirectoryClient({ people: samplePeople(60, 5) });
  const urls: string[] = [];
  function Harness() {
    const [q, setQ] = useState(query);
    const onQueryChange = useCallback((next: string) => {
      urls.push(next);
      setQ(next);
    }, []);
    return (
      <UIProvider>
        <PeopleSearch ws="ws-1" slug="acme" canEdit client={fake} lists={[]} remaining={null} query={q} onQueryChange={onQueryChange} debounceMs={20} pageSize={25} profileAi={profileAi} ai={ai} />
      </UIProvider>
    );
  }
  render(<Harness />);
  const searches = () => fake.calls.filter((c) => c.method === "searchPage").map((c) => c.args[0] as SearchRequest).filter((r) => !r.cursor);
  return { fake, urls, searches };
}

const rows = () => screen.getAllByRole("row").slice(1);
const loaded = () => waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /60 people/ })).toBeTruthy());

describe("suggested searches", () => {
  it("shows the rules' searches with why, and one click applies the filters", async () => {
    const user = userEvent.setup();
    const { urls } = setup();
    const box = await screen.findByRole("region", { name: "Suggested searches" }).catch(() => screen.getByLabelText("Suggested searches"));
    const first = await within(box).findByRole("button", { name: /Operations Director in Logistics/ });
    expect(first.textContent).toContain("From your profile: buyer role Operations Director · industry Logistics · Canada");
    expect(within(box).getAllByRole("button").length).toBeGreaterThanOrEqual(2);
    await user.click(first);
    await waitFor(() => expect(urls.at(-1)).toBe("title=Operations+Director&country=CA&industry=Transportation%2C+Logistics%2C+Supply+Chain+and+Storage"));
    // A search is set: the suggestions step aside.
    await waitFor(() => expect(screen.queryByLabelText("Suggested searches")).toBeNull());
  });

  it("nudges to fill the profile instead of making searches up", async () => {
    setup({ profileAi: null });
    expect((await screen.findByTestId("suggestions-nudge")).textContent).toBe("Add who you sell to in your business profile to get suggested searches.");
    expect(screen.queryByLabelText("Suggested searches")).toBeNull();
  });

  it("uses the local model's picks and keeps them for this profile version", async () => {
    const suggest = vi.fn(async () => ({ source: "model" as const, model: "qwen3.5-2b", ms: 900, searches: [
      { facts: ["role:1", "industry:0"], title: "Head of Marketing in logistics" },
      { facts: ["role:0", "country:0"], title: "Operations Directors in Canada" },
    ] }));
    const ai: DirectoryAiClient = { available: true, suggest, meaning: async () => null };
    setup({ ai });
    expect(await screen.findByRole("button", { name: /Head of Marketing in logistics/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Operations Directors in Canada/ }).textContent).toContain("From your profile: buyer role Operations Director · Canada");
    expect(suggest).toHaveBeenCalledTimes(1);
    cleanup();
    setup({ ai });
    expect(await screen.findByRole("button", { name: /Head of Marketing in logistics/ })).toBeTruthy();
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it("falls back to the rules when the model's answer isn't usable", async () => {
    const ai: DirectoryAiClient = { available: true, suggest: async () => ({ source: "none", model: null, ms: 0, searches: [] }), meaning: async () => null };
    setup({ ai });
    expect(await screen.findByRole("button", { name: /Operations Director in Logistics/ })).toBeTruthy();
  });
});

describe("Best fit order", () => {
  it("puts the best fits first on each page with a reason, and switches back to the plain order", async () => {
    const user = userEvent.setup();
    setup();
    await loaded();
    await waitFor(() => expect(rows()[0]!.textContent).toContain("Buyer you target: Operations Director"));
    // Rows with nothing in common with the buyers come last on the page.
    const matched = rows().map((r) => /Buyer you target|Matches your buyers/.test(r.textContent ?? ""));
    expect(matched.indexOf(false)).toBeGreaterThan(0);
    expect(matched.slice(matched.indexOf(false)).some(Boolean)).toBe(false);
    expect(screen.getByRole("button", { name: "Sort: Best fit" })).toBeTruthy();
    const fitOrder = rows().map((r) => r.textContent);
    await user.click(screen.getByRole("button", { name: "Sort: Best fit" }));
    await user.click(await screen.findByRole("menuitem", { name: "Best match (plain order)" }));
    await waitFor(() => expect(screen.queryAllByTestId("fit-reason")).toHaveLength(0));
    expect(rows().map((r) => r.textContent)).not.toEqual(fitOrder);
    expect(window.localStorage.getItem("climbos:directory-fit-order:ws-1")).toBe("0");
    await user.click(screen.getByRole("button", { name: /^Sort: / }));
    await user.click(await screen.findByRole("menuitem", { name: "Best fit for your buyers" }));
    await waitFor(() => expect(screen.getAllByTestId("fit-reason").length).toBeGreaterThan(0));
    expect(window.localStorage.getItem("climbos:directory-fit-order:ws-1")).toBe("1");
  });

  it("asks e5 once for the page's distinct values and shows the page when it answers", async () => {
    const meaning = vi.fn(async (_ws: string, sets: { anchors: string[]; texts: string[] }[]) => ({ ms: 40, sets: sets.map((s) => ({ best: s.texts.map(() => ({ i: 0, score: 0.8 })) })) }));
    const ai: DirectoryAiClient = { available: true, suggest: async () => null, meaning };
    setup({ ai });
    await loaded();
    await waitFor(() => expect(rows().length).toBe(25));
    expect(meaning).toHaveBeenCalledTimes(1);
    const [, sets] = meaning.mock.calls[0]!;
    expect(sets[0]!.anchors).toEqual(["Operations Director", "Head of Marketing"]);
    expect(new Set(sets[0]!.texts).size).toBe(sets[0]!.texts.length);
    await waitFor(() => expect(screen.getByText(/sorted by fit in 0\.\d\d s/)).toBeTruthy());
  });

  it("goes plain when the profile has nothing to score by", async () => {
    setup({ profileAi: null });
    await loaded();
    expect(screen.getByRole("button", { name: "Sort: Best match" })).toBeTruthy();
    expect(screen.queryAllByTestId("fit-reason")).toHaveLength(0);
  });
});

describe("Can reach", () => {
  it("filters to people with every way ticked", async () => {
    const user = userEvent.setup();
    const { urls, searches } = setup({ profileAi: null });
    await loaded();
    await user.click(screen.getByRole("button", { name: /^Can reach/ }));
    const group = await screen.findByRole("group", { name: "Can reach by" });
    await user.click(within(group).getByRole("checkbox", { name: "Has phone" }));
    await user.click(within(group).getByRole("checkbox", { name: "Has LinkedIn" }));
    expect(screen.getByText("Only people with all of these.")).toBeTruthy();
    await waitFor(() => expect(urls.at(-1)).toBe("has_phone=1&has_linkedin=1"));
    await waitFor(() => expect(searches().at(-1)?.person).toEqual({ hasPhone: true, hasLinkedin: true }));
    await act(async () => {});
    for (const r of rows()) expect(r.textContent).not.toContain("No phone");
  });
});
