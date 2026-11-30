// The Customer insights analysis, saved as one snapshot row per workspace
// (feedback_snapshots, migration 20261130271000) instead of re-analysing up to
// 5,000 pieces of feedback on every page view. This file is the pure part:
// the window, building the snapshot from rows, and when to rebuild it. The
// reads and writes live in feedback-snapshot-store.ts.

import { analyseFeedback, type FeedbackAnalysis } from "@climbos/insights";

/** What the page shows: the analysis without the per-item list (those go back onto the feedback rows). */
export type FeedbackSnapshot = Omit<FeedbackAnalysis, "items"> & { from: string; to: string };

export type FeedbackSnapshotRow = {
  computed_at: string;
  stale: boolean;
  stale_since: string | null;
  rows: number;
  fingerprint: string | null;
  data: FeedbackSnapshot;
};

export type AnalysedRow = { id: string; text: string; rating: number | string | null; created_at: string; source: string };

/** A stale snapshot is left alone this long, so the write that made it stale can finish rebuilding it. */
export const STALE_GRACE_MS = 30_000;
/** The "rising" window moves with the calendar, so a snapshot is rebuilt at least daily. */
export const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The analysed window: from the first of the month 11 months back, to now. */
export function analysisWindow(now: Date): { from: string; to: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  return { from: `${start.toISOString().slice(0, 10)}T00:00:00Z`, to: now.toISOString() };
}

/** Analyses the rows (newest first) into a snapshot, plus each item's sentiment and themes to write back. */
export function buildFeedbackSnapshot(rows: AnalysedRow[], now: Date): { snapshot: FeedbackSnapshot; items: FeedbackAnalysis["items"]; ids: string[] } {
  const range = analysisWindow(now);
  const { items, ...rest } = analyseFeedback(
    rows.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })),
    { range },
  );
  return { snapshot: { ...rest, ...range }, items, ids: rows.map((r) => r.id) };
}

/**
 * Whether a page view should rebuild the snapshot: there is none, it has
 * been stale for longer than a write takes to rebuild it (feedback changed
 * outside the app's own actions, such as a Livoform import), or it is a day old.
 */
export function needsRefresh(row: Pick<FeedbackSnapshotRow, "computed_at" | "stale" | "stale_since"> | null, now: number): boolean {
  if (!row) return true;
  if (now - Date.parse(row.computed_at) > SNAPSHOT_MAX_AGE_MS) return true;
  if (!row.stale) return false;
  return !row.stale_since || now - Date.parse(row.stale_since) > STALE_GRACE_MS;
}
