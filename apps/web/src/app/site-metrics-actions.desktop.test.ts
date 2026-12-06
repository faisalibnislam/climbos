import { beforeEach, describe, expect, it, vi } from "vitest";

const engineApi = vi.fn();
const refresh = vi.fn();
vi.mock("@/desktop/data/engine", () => ({ engineApi: (...a: unknown[]) => engineApi(...a) }));
vi.mock("next/cache", () => ({ refresh: () => refresh() }));

beforeEach(() => {
  engineApi.mockReset();
  refresh.mockReset();
});

describe("site vitals in the Mac app", () => {
  it("asks the engine to read link ranks and refreshes when it saved some", async () => {
    const { refreshSiteMetrics, DESKTOP_AS_IS } = await import("./site-metrics-actions.desktop");
    expect(DESKTOP_AS_IS).toEqual(["addCompetitor", "removeCompetitor"]);
    engineApi.mockResolvedValueOnce({ read: 2 });
    expect(await refreshSiteMetrics("acme", { force: true })).toEqual({ read: 2 });
    expect(engineApi).toHaveBeenCalledWith("/__climbos/site-metrics/refresh", { slug: "acme", force: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    engineApi.mockResolvedValueOnce({ read: 0 });
    await refreshSiteMetrics("acme");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says plainly when the engine can't be asked", async () => {
    const { refreshSiteMetrics } = await import("./site-metrics-actions.desktop");
    engineApi.mockRejectedValueOnce(new Error("down"));
    expect(await refreshSiteMetrics("acme")).toEqual({ error: "Couldn't read the sites just now; climbOS tries again next time.", read: 0 });
  });

  it("shows ranks only when the rank file is on this Mac, never real-visitor numbers", async () => {
    const { siteMetricsAvailability } = await import("@/lib/site-metrics.desktop");
    engineApi.mockResolvedValueOnce({ rank: true });
    expect(await siteMetricsAvailability()).toMatchObject({ crux: false, rank: true });
    engineApi.mockRejectedValueOnce(new Error("down"));
    expect(await siteMetricsAvailability()).toMatchObject({ crux: false, rank: false });
  });
});
