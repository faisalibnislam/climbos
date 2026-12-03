// @vitest-environment jsdom
// Admin › Data sources: every button and link on the page has a name a screen reader can say (docs/ux-audit-1.5.md,
// finding 17: the click-through found twelve buttons without one, the twelve key forms' "Save key", folded away in
// closed panels where the window reads no text). The whole list is rendered with fixture data, open and closed, as
// an Owner or Admin and as someone who can only look, with a key saved and without, and a run going. Buttons that
// repeat on every row also say which source they are for.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdminSecret, PlatformSetting } from "@/lib/admin";
import type { DataSourcesData, SourceRun } from "@/lib/data-sources";
import { DATA_SOURCES } from "@/lib/data-sources";
import type { RankFileState } from "@/lib/rank-file";

const actions = vi.hoisted(() => ({
  saveSetting: vi.fn(async () => ({ ok: "Saved." })),
  setMentionCap: vi.fn(async () => ({ ok: "Saved." })),
  runSourceNow: vi.fn(async () => ({ error: "unset" })),
  sourceRuns: vi.fn(async () => []),
  addSecret: vi.fn(async () => ({ ok: "Saved." })),
  rotateSecret: vi.fn(async () => ({ ok: "Saved." })),
}));
vi.mock("@/app/admin-actions", () => actions);
vi.mock("@/app/admin/rank-file-actions", () => ({ rankFileState: vi.fn(async () => ({ available: true, switchOn: true, status: { state: "missing" } })) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/admin/sources", useSearchParams: () => new URLSearchParams() }));

import { ConfirmProvider } from "@/components/ui/confirm";
import { SourcesView } from "./sources-view";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(() => cleanup());

const now = new Date().toISOString();
const data: DataSourcesData = {
  status: [{ source: "ted", last_run_at: now, last_ok_at: now, last_error: "TED didn't answer", usage: {}, requests_today: 3, requests_month: 40 }],
  searches: [{ provider: "serper", purpose: "mentions", n: 12 }],
  spend: [{ provider: "dataforseo", requests: 10, cost_usd: 1.5, credits: 0 }],
  mention_caps: [
    { workspace_id: "w1", name: "Acme", slug: "acme", cap: 20, used_today: 4 },
    { workspace_id: "w2", name: "Smile Dental", slug: "smile", cap: 10, used_today: 0 },
  ],
};
const keyed = DATA_SOURCES.filter((s) => s.key);
const secrets: AdminSecret[] = keyed.slice(0, 2).map((s, i) => ({ id: `k${i}`, provider: s.key!.provider, label: "Data sources", last4: "abcd", added_by_email: null, created_at: now, rotated_at: null, active: true }));
const settingsRows: PlatformSetting[] = [{ key: "dataforseo_monthly_cap_usd", value: 25, updated_by_email: null, updated_at: now }];
const runs: SourceRun[] = [
  { id: "00000000-0000-4000-8000-000000000001", task: "tender_watch", source: "ted", status: "running", stage: "Reading TED", detail: "TED is asked once a second", percent: 25, error: null, created_at: now, started_at: now, finished_at: null, updated_at: now },
];
const rankFile: RankFileState = { available: true, switchOn: true, status: { state: "downloading", release: "r", percent: 16, detail: "Downloading", updatedAt: now, startedAt: now }, team: [] };

/** Buttons and links with no name: what a screen reader would announce as just "button". */
function nameless(): string[] {
  const blank = (name: string) => name.trim() === "";
  return (["button", "switch", "link", "tab", "checkbox", "menuitem"] as const).flatMap((role) =>
    screen.queryAllByRole(role, { name: blank }).map((el) => `${role}: ${el.outerHTML.slice(0, 160)}`),
  );
}

function renderView(canChange: boolean) {
  render(
    <ConfirmProvider>
      <SourcesView data={data} settingsRows={settingsRows} secrets={secrets} canChange={canChange} runs={runs} rankFile={rankFile} />
    </ConfirmProvider>,
  );
}

describe("Admin › Data sources", () => {
  it.each([
    ["an Owner or Admin", true],
    ["someone who can only look", false],
  ])("names every button and link for %s", async (_who, canChange) => {
    renderView(canChange);
    await act(async () => {});
    expect(screen.getAllByRole("switch").length).toBeGreaterThan(10);
    expect(nameless()).toEqual([]);

    // Folded panels (hidden="until-found") draw nothing, so the window reads no text from what's inside: every
    // button there carries its own name.
    const folded = [...document.querySelectorAll<HTMLElement>("[hidden] button, [hidden] a[href], [hidden] [role=button]")];
    expect(folded.filter((b) => !b.getAttribute("aria-label")?.trim()).map((b) => b.outerHTML.slice(0, 160))).toEqual([]);

    // Open every disclosure (keys, cost and terms): their forms' buttons need names too.
    for (const trigger of screen.getAllByRole("button", { expanded: false })) fireEvent.click(trigger);
    await act(async () => {});
    expect(nameless()).toEqual([]);

    // A search that hides everything shows the clear button.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search data sources" }), { target: { value: "zzzz nothing" } });
    await act(async () => {});
    expect(nameless()).toEqual([]);
  });

  it("says which source each repeated button is for", async () => {
    renderView(true);
    await act(async () => {});
    const saved = new Set(secrets.map((x) => x.provider));
    for (const src of keyed) {
      const verb = saved.has(src.key!.provider) ? "Replace" : "Add";
      expect(screen.getByRole("button", { name: `${verb} the key for ${src.name}` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Save key for ${src.name}`, hidden: true })).toBeTruthy();
    }
    for (const src of DATA_SOURCES) expect(screen.getByRole("button", { name: `Cost, limits and terms for ${src.name}` })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Run now for / }).length).toBeGreaterThan(5);
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
    expect(names.filter((n) => n === "Add the key" || n === "Save key" || n === "Run now" || n === "Cost, limits and terms")).toEqual([]);
  });

  it("says what each switch and number field is for", async () => {
    renderView(true);
    await act(async () => {});
    for (const s of DATA_SOURCES.filter((x) => x.switchKey)) expect(screen.getByRole("switch", { name: `${s.name} on` })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "DataForSEO monthly cap in dollars" })).toBeTruthy();
  });
});
