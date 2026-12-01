// @vitest-environment jsdom
// "From your profile": the business profile's who buys as each page's default
// chips (Companies: one click adds the industry as the page's filter; Find:
// applied as chips when the search opens with nothing, exclusions as "not"
// chips), offered again only when not in force. Fixture data only.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { profileSearchChips, profileTargets } from "@climbos/leads/business-profile";

let params = new URLSearchParams();
const replace = vi.fn((href: string) => {
  params = new URLSearchParams(href.split("?")[1] ?? "");
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: () => {} }),
  usePathname: () => "/app/acme/leads/companies",
  useSearchParams: () => params,
}));
const rpc = vi.fn(() => Object.assign(Promise.resolve({ data: null, error: null }), { abortSignal: () => Promise.resolve({ data: null, error: null }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc }) }));

import { SmartUrlSearch } from "@/app/app/[slug]/leads/smart-url-search";
import { FindSmartBar } from "@/app/app/[slug]/leads/directory/search/smart-bar";
import { UIProvider } from "@/components/ui/provider";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(() => {
  cleanup();
  params = new URLSearchParams();
  replace.mockClear();
});

const TARGETS = profileTargets({
  profile: {
    icp: { industries: ["Logistics"], countries: ["Canada", "UK"], roles: [{ title: "Operations Director", seniority: "director", department: "operations" }], techUses: ["Shopify"] },
    exclusions: { industries: ["Casinos"], companies: ["Fixture Rival Ltd"] },
  },
});
const smart = { parse: async () => null, palette: async () => null } as never;

describe("From your profile", () => {
  it("Companies: offers who buys as chips; a click adds the page's own filter", async () => {
    render(
      <UIProvider>
        <SmartUrlSearch ws="ws-1" page="companies" placeholder="Search" label="Search companies" smart={smart} profile={profileSearchChips(TARGETS, "companies")} debounceMs={0} />
      </UIProvider>,
    );
    const row = screen.getByTestId("profile-search-chips");
    expect(row.textContent).toContain("From your profile:");
    expect(row.textContent).toContain("+ Industry: Logistics");
    expect(row.textContent).toContain("+ Uses: Shopify");
    await userEvent.click(screen.getByRole("button", { name: "+ Industry: Logistics" }));
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(params.get("category")).toBe("Logistics");
  });

  it("Find: opens with the profile's chips, countries as ISO codes and exclusions as not filters", async () => {
    const onCommit = vi.fn();
    render(
      <UIProvider>
        <FindSmartBar ws="ws-1" filters={{}} onFilters={vi.fn()} onCommit={onCommit} smart={smart} profile={profileSearchChips(TARGETS, "find")} />
      </UIProvider>,
    );
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    const f = onCommit.mock.calls[0]![0];
    expect(f.person.countries).toEqual(["CA", "GB"]);
    expect(f.person.titles.include).toEqual(["Operations Director"]);
    expect(f.company.industries.exclude.length).toBe(1);
    expect(f.company.names.exclude).toEqual(["Fixture Rival Ltd"]);
    expect(f.smart.chips.length).toBeGreaterThan(3);
  });

  it("Find with filters already set: nothing applied by itself, the chips are offered", async () => {
    const onCommit = vi.fn();
    render(
      <UIProvider>
        <FindSmartBar ws="ws-1" filters={{ person: { countries: ["US"] } }} onFilters={vi.fn()} onCommit={onCommit} smart={smart} profile={profileSearchChips(TARGETS, "find")} />
      </UIProvider>,
    );
    expect(screen.getByTestId("profile-search-chips").textContent).toContain("Not industry: Casinos");
    expect(onCommit).not.toHaveBeenCalled();
  });
});
