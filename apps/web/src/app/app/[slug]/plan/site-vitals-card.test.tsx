// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CruxRow, RankRow } from "@climbos/seo/vitals";

const actions = vi.hoisted(() => ({
  refreshSiteMetrics: vi.fn(),
  siteRankStatus: vi.fn(),
  addCompetitor: vi.fn(async () => ({ ok: "Added" })),
  removeCompetitor: vi.fn(async () => ({ ok: "Removed" })),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/app/site-metrics-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { ConfirmProvider } from "@/components/ui/confirm";
import { SiteVitalsCard as Card, type SiteVitalsRow } from "./site-vitals-card";

const SiteVitalsCard = (p: Parameters<typeof Card>[0]) => (
  <ConfirmProvider>
    <Card {...p} />
  </ConfirmProvider>
);

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  actions.refreshSiteMetrics.mockReset();
  actions.refreshSiteMetrics.mockResolvedValue({ read: 2, rankPreparing: null });
  refresh.mockReset();
});
afterEach(cleanup);

const reading = (lcp: number, inp: number) => ({ target: "", scope: "origin" as const, formFactor: "phone" as const, period: null, metrics: { lcp: { p75: lcp, good: 0.8, needsImprovement: 0.1, poor: 0.1 }, inp: { p75: inp, good: 0.7, needsImprovement: 0.2, poor: 0.1 }, cls: { p75: 0.02, good: 0.95, needsImprovement: 0.03, poor: 0.02 } } });
const crux = (lcp: number, inp: number): CruxRow => ({ source: "Chrome UX Report", via: "crux", origin: "", fetchedAt: "", originRecords: { phone: reading(lcp, inp), desktop: null }, urls: [], trend: { phone: null, desktop: null }, notes: [] });
const rank = (r: number): RankRow => ({ source: "Common Crawl", release: "cc-main-2026-sep-oct-nov", level: "domain", rank: { source: "Common Crawl", release: "cc-main-2026-sep-oct-nov", level: "domain", name: "acme.com", rank: r, of: 145_593_231, topPercent: (r / 145_593_231) * 100 }, fetchedAt: "" });
const rows: SiteVitalsRow[] = [
  { domain: "acme.com", own: true, crux: crux(1900, 150), rank: rank(1599) },
  { domain: "rival.com", own: false, crux: crux(4200, 600), rank: null },
];
const props = { slug: "acme", rows, canEdit: true, needsRefresh: false, expectSlow: false, showCrux: true, showRank: true, trend: { phone: [], desktop: [] } };

describe("SiteVitalsCard", () => {
  it("shows each site's p75s, whether it passes, and its link rank", () => {
    render(<SiteVitalsCard {...props} />);
    expect(screen.getByRole("rowheader", { name: /acme\.com/ })).toBeTruthy();
    expect(screen.getByText("1.9 s")).toBeTruthy();
    expect(screen.getByText("4.2 s")).toBeTruthy();
    expect(screen.getByText("Passes")).toBeTruthy();
    expect(screen.getByText("Doesn't pass")).toBeTruthy();
    expect(screen.getByText("#1,599")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop comparing with rival.com" })).toBeTruthy();
    expect(actions.refreshSiteMetrics).not.toHaveBeenCalled();
  });

  it("reads today's numbers once when they're missing, with a progress bar, then refreshes the page", async () => {
    render(<SiteVitalsCard {...props} needsRefresh />);
    expect(screen.getByRole("progressbar")).toBeTruthy();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.refreshSiteMetrics).toHaveBeenCalledTimes(1);
    expect(actions.refreshSiteMetrics).toHaveBeenCalledWith("acme");
  });

  it("follows the one-time rank file download", async () => {
    actions.refreshSiteMetrics.mockResolvedValue({ read: 0, rankPreparing: { percent: 12, detail: "Downloading Common Crawl's rank file: 0.30 of 2.5 GB (once)" } });
    render(<SiteVitalsCard {...props} needsRefresh />);
    expect(await screen.findByText(/Downloading Common Crawl's rank file/)).toBeTruthy();
  });

  it("hides editing for viewers and the CrUX columns when CrUX can't run", async () => {
    render(<SiteVitalsCard {...props} canEdit={false} showCrux={false} />);
    expect(screen.queryByText("1.9 s")).toBeNull();
    expect(screen.queryByRole("button", { name: /Stop comparing/ })).toBeNull();
    expect(screen.queryByPlaceholderText(/Compare with a competitor/)).toBeNull();
    expect(screen.getByText("#1,599")).toBeTruthy();
  });

  it("switches to desktop numbers", async () => {
    render(<SiteVitalsCard {...props} />);
    await userEvent.click(screen.getByRole("radio", { name: "Desktops" }));
    expect(screen.queryByText("1.9 s")).toBeNull();
  });
});
