// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseQuery, type Ambiguity, type Chip, type Choice, type PaletteItem, type ParseResult } from "@climbos/leads/search";
import { UIProvider } from "@/components/ui/provider";
import { SmartSearchBox } from "./smart-search-box";

// Leads pages read the address and change it.
let params = new URLSearchParams();
const replace = vi.fn((href: string) => {
  params = new URLSearchParams(href.split("?")[1] ?? "");
});
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push, refresh: () => {} }),
  usePathname: () => "/app/acme/leads/signals",
  useSearchParams: () => params,
}));
// The Mac's engine, faked: meaning for "people who run IT", palette hits.
const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
  let data: unknown = null;
  if (name === "climbos_smart_parse") {
    const r = parseQuery(String(args.q), { page: args.page as "signals" });
    data = r;
  }
  if (name === "climbos_smart_palette") data = { items: palette };
  const p = Promise.resolve({ data, error: null });
  return Object.assign(p, { abortSignal: () => p });
});
let palette: PaletteItem[] = [];
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc }) }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  params = new URLSearchParams();
  replace.mockClear();
});

const titleChip: Chip = { id: "tl", field: "title_like", values: ["Head of IT", "IT Director", "CIO"], labels: ["Head of IT", "IT Director", "CIO"], summary: "IT leadership", span: [0, 17], confidence: 0.9, source: "meaning" };

describe("the smart search box", () => {
  function Box({ result, onChoose, onEdit, onRemove, pending = false }: { result: ParseResult; onChoose?: (a: Ambiguity, c: Choice) => void; onEdit?: (c: Chip, n: Chip) => void; onRemove?: (c: Chip) => void; pending?: boolean }) {
    const [text, setText] = useState(result.text);
    return (
      <UIProvider>
        <SmartSearchBox
          value={text}
          onChange={setText}
          label="Search people"
          placeholder="Try it"
          chips={result.chips}
          keywords={result.keywords}
          ambiguities={result.ambiguities}
          notes={result.notes}
          pending={pending}
          onRemoveChip={onRemove ?? (() => {})}
          onEditChip={onEdit ?? (() => {})}
          onChoose={onChoose ?? (() => {})}
        />
      </UIProvider>
    );
  }

  it("shows how the search was read as filter tags, and the words left for the keyword search", () => {
    render(<Box result={parseQuery("VPs of sales in Germany named Smith", { page: "find" })} />);
    const read = screen.getByRole("group", { name: "How climbOS read your search" });
    expect(within(read).getByRole("button", { name: "Edit Seniority: Vice president" })).toBeTruthy();
    expect(within(read).getByRole("button", { name: "Edit Department: Sales" })).toBeTruthy();
    expect(within(read).getByRole("button", { name: "Edit Country: Germany" })).toBeTruthy();
    expect(read.textContent).toContain("Keywords: “named Smith”");
  });

  it("asks with one-click answers, best guess first", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(<Box result={parseQuery("logistics", { page: "companies" })} onChoose={onChoose} />);
    const ask = screen.getByRole("group", { name: /Did you mean industry = Transportation, Logistics/ });
    const buttons = within(ask).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Industry: Transportation, Logistics, Supply Chain and Storage", "Records that mention “logistics”"]);
    await user.click(buttons[0]!);
    expect(onChoose.mock.calls[0]![1].chips[0].field).toBe("industry");
  });

  it("edits a title expansion by ticking titles off, and removes chips", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onRemove = vi.fn();
    const r = { ...parseQuery("people who run IT", { page: "find" }), chips: [titleChip] };
    render(<Box result={r} onEdit={onEdit} onRemove={onRemove} />);
    await user.click(screen.getByRole("button", { name: "Edit Title like: IT leadership (3 titles)" }));
    await user.click(await screen.findByRole("checkbox", { name: "CIO" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onEdit.mock.calls[0]![1].values).toEqual(["Head of IT", "IT Director"]);
    await user.click(screen.getByRole("button", { name: "Remove Title like: IT leadership (3 titles)" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("shows a progress bar only when reading takes over half a second", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Box result={parseQuery("plumbers", { page: "find" })} pending />);
    expect(screen.queryByRole("progressbar")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    vi.useRealTimers();
  });
});

describe("a Leads list's search box (Signals)", () => {
  it("turns plain language into the page's parameters, keeping the rest, and clears only what it set", async () => {
    const { SmartUrlSearch } = await import("@/app/app/[slug]/leads/smart-url-search");
    const user = userEvent.setup();
    params = new URLSearchParams("verification=verified");
    const view = render(
      <UIProvider>
        <SmartUrlSearch ws="w" page="signals" placeholder="Search signals" label="Search signals" debounceMs={10} />
      </UIProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "Search signals" }), "funding at Acme this month");
    await waitFor(() => expect(replace).toHaveBeenCalled());
    const href = replace.mock.calls.at(-1)![0] as string;
    expect(Object.fromEntries(new URLSearchParams(href.split("?")[1]))).toEqual({ verification: "verified", kind: "funding", since_days: "30", q: "Acme", sq: "funding at Acme this month", sk: "kind,since_days" });
    view.rerender(
      <UIProvider>
        <SmartUrlSearch ws="w" page="signals" placeholder="Search signals" label="Search signals" debounceMs={10} />
      </UIProvider>,
    );
    expect(screen.getByRole("button", { name: "Edit Signal: Funding" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit When: Last 30 days" })).toBeTruthy();
  });
});

describe("⌘K", () => {
  it("groups keyword and meaning results, and offers to search Find", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_LOCAL", "1");
    palette = [
      { kind: "company", id: "c2", title: "Roadrunner Freight", subtitle: "roadrunner.test", score: 0.88, source: "meaning" },
      { kind: "directory", id: "7", title: "Vera Vance", subtitle: "VP Sales · Northwind", rank: 0, source: "keyword" },
    ];
    const hits = [{ kind: "company", id: "c1", title: "Northwind Logistics", subtitle: "northwind.test", parent_id: null }];
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ results: hits }) })));
    const { default: Dialog } = await import("@/app/app/[slug]/command-palette-dialog");
    const user = userEvent.setup();
    render(
      <UIProvider>
        <Dialog slug="acme" workspaceId="w" canEdit workspaces={[]} onClose={() => {}} />
      </UIProvider>,
    );
    await user.type(screen.getByRole("combobox"), "VPs of sales at logistics companies");
    const find = await screen.findByRole("option", { name: /Search “VPs of sales at logistics companies” in Find/ });
    expect(find.textContent).toContain("Seniority: Vice president");
    await waitFor(() => expect(screen.getByRole("option", { name: /Vera Vance/ })).toBeTruthy());
    const list = screen.getByRole("listbox");
    const headings = [...list.querySelectorAll("p")].map((p) => p.textContent);
    expect(headings).toContain("Actions");
    expect(headings).toContain("Directory");
    vi.unstubAllGlobals();
  });
});
