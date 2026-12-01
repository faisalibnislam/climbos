import { describe, expect, it, vi } from "vitest";
import { analysisWindow, buildFeedbackSnapshot, needsRefresh, SNAPSHOT_MAX_AGE_MS, STALE_GRACE_MS, type AnalysedRow } from "./feedback-snapshot";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/sha256", () => ({ fingerprint: (ids: string[]) => `fp:${[...ids].sort().join(",")}` }));

const now = new Date("2026-11-30T12:00:00Z");
const row = (id: string, text: string, day: string, rating: number | null = null): AnalysedRow => ({ id, text, rating, created_at: `${day}T10:00:00Z`, source: "review" });
const rows = [
  row("a", "The delivery was slow and the box was damaged", "2026-11-28", 2),
  row("b", "Slow delivery again, the box arrived damaged", "2026-11-20", 1),
  row("c", "Lovely coffee and friendly staff", "2026-10-02", 5),
  row("d", "Friendly staff, lovely coffee, will come back", "2026-09-15", 5),
];

describe("analysisWindow", () => {
  it("starts on the first of the month 11 months back", () => {
    expect(analysisWindow(now)).toEqual({ from: "2025-12-01T00:00:00Z", to: "2026-11-30T12:00:00.000Z" });
  });
});

describe("buildFeedbackSnapshot", () => {
  it("keeps the page's analysis and hands the per-row results back separately", () => {
    const { snapshot, items, ids } = buildFeedbackSnapshot(rows, now);
    expect(ids).toEqual(["a", "b", "c", "d"]);
    expect(snapshot.from).toBe("2025-12-01T00:00:00Z");
    expect(snapshot.sentiment.count).toBe(4);
    expect(snapshot).not.toHaveProperty("items");
    expect(snapshot.bySentiment).toHaveLength(12);
    expect(snapshot.themes.length).toBeGreaterThan(0);
    expect(items.map((i) => i.id).sort()).toEqual(["a", "b", "c", "d"]);
    // Serializable as the jsonb column.
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it("builds an empty snapshot from no rows", () => {
    const { snapshot, items } = buildFeedbackSnapshot([], now);
    expect(snapshot.sentiment.count).toBe(0);
    expect(snapshot.themes).toEqual([]);
    expect(items).toEqual([]);
  });
});

describe("needsRefresh", () => {
  const t = now.getTime();
  const at = (msAgo: number) => new Date(t - msAgo).toISOString();
  it("rebuilds a missing, day-old or long-stale snapshot", () => {
    expect(needsRefresh(null, t)).toBe(true);
    expect(needsRefresh({ computed_at: at(SNAPSHOT_MAX_AGE_MS + 1), stale: false, stale_since: null }, t)).toBe(true);
    expect(needsRefresh({ computed_at: at(60_000), stale: true, stale_since: at(STALE_GRACE_MS + 1) }, t)).toBe(true);
  });

  it("leaves a fresh one, and one a write is still rebuilding", () => {
    expect(needsRefresh({ computed_at: at(60_000), stale: false, stale_since: null }, t)).toBe(false);
    expect(needsRefresh({ computed_at: at(60_000), stale: true, stale_since: at(1_000) }, t)).toBe(false);
  });
});

describe("saveFeedbackSnapshot", () => {
  it("writes each row's result back, then saves the snapshot as fresh", async () => {
    const { saveFeedbackSnapshot } = await import("./feedback-snapshot-store");
    const calls: string[] = [];
    const upsert = vi.fn<(row: Record<string, unknown>, opts: unknown) => Promise<{ error: null }>>(async () => {
      calls.push("upsert");
      return { error: null };
    });
    const supabase = {
      rpc: vi.fn(async (name: string) => {
        calls.push(name);
        return { error: null };
      }),
      from: vi.fn(() => ({ upsert })),
    };
    const saved = await saveFeedbackSnapshot(supabase as never, "ws-1", rows, now);
    expect(calls).toEqual(["set_feedback_analysis", "upsert"]);
    const [payload, opts] = upsert.mock.calls[0]!;
    expect(opts).toEqual({ onConflict: "workspace_id" });
    expect(payload).toMatchObject({ workspace_id: "ws-1", stale: false, rows: 4, fingerprint: "fp:a,b,c,d" });
    expect(saved).toMatchObject({ rows: 4, stale: false, fingerprint: "fp:a,b,c,d" });
  });

  it("throws when the write-back fails, so nothing stale is saved as fresh", async () => {
    const { saveFeedbackSnapshot } = await import("./feedback-snapshot-store");
    const upsert = vi.fn();
    const supabase = { rpc: vi.fn(async () => ({ error: { message: "nope" } })), from: vi.fn(() => ({ upsert })) };
    await expect(saveFeedbackSnapshot(supabase as never, "ws-1", rows, now)).rejects.toThrow(/set_feedback_analysis/);
    expect(upsert).not.toHaveBeenCalled();
  });
});
