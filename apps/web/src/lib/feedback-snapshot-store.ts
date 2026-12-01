import "server-only";
import { fingerprint } from "@/lib/sha256";
import { isMissingDbObject } from "@/lib/missing-db-object";
import { ANALYSIS_ROWS } from "@/lib/insights";
import { selectAll } from "@/lib/supabase/paginate";
import type { createClient } from "@/lib/supabase/server";
import { analysisWindow, buildFeedbackSnapshot, type AnalysedRow, type FeedbackSnapshot, type FeedbackSnapshotRow } from "./feedback-snapshot";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The feedback the analysis reads: the window's newest rows, at most ANALYSIS_ROWS (paged past the API's 1,000-row cap). */
export async function loadAnalysedRows(supabase: Supabase, workspaceId: string, now: Date): Promise<AnalysedRow[]> {
  const { from } = analysisWindow(now);
  return selectAll<AnalysedRow>(
    (start, end) =>
      supabase
        .from("feedback")
        .select("id, text, rating, created_at, source")
        .eq("workspace_id", workspaceId)
        .gte("created_at", from)
        .order("created_at", { ascending: false })
        .order("id")
        .range(start, end),
    { max: ANALYSIS_ROWS },
  );
}

/** The saved snapshot, or null when there is none yet. Throws on a read error. */
export async function readFeedbackSnapshot(supabase: Supabase, workspaceId: string): Promise<FeedbackSnapshotRow | null> {
  const { data, error } = await supabase
    .from("feedback_snapshots")
    .select("computed_at, stale, stale_since, rows, fingerprint, data")
    .eq("workspace_id", workspaceId)
    .maybeSingle<FeedbackSnapshotRow>();
  // Before migration 20261201011000 is applied, the page analyses inline as it used to.
  if (error && isMissingDbObject(error)) return null;
  if (error) throw new Error(`feedback snapshot: ${error.message}`);
  return data;
}

/**
 * Rebuilds the snapshot as the caller (an owner or editor): reads the
 * window's feedback, writes each row's sentiment and themes back, and saves
 * the analysis. Run it in after() so the write that called it answers at once.
 */
export async function refreshFeedbackSnapshot(supabase: Supabase, workspaceId: string, now = new Date()): Promise<FeedbackSnapshotRow> {
  const rows = await loadAnalysedRows(supabase, workspaceId, now);
  return saveFeedbackSnapshot(supabase, workspaceId, rows, now);
}

/** Saves a snapshot built from rows already read (the page builds one inline when there is none yet). */
export async function saveFeedbackSnapshot(supabase: Supabase, workspaceId: string, rows: AnalysedRow[], now: Date, built = buildFeedbackSnapshot(rows, now)): Promise<FeedbackSnapshotRow> {
  const items = built.items.map((i) => ({ id: i.id, sentiment: i.sentiment, themes: i.themes }));
  if (items.length) {
    const { error } = await supabase.rpc("set_feedback_analysis", { ws: workspaceId, rows: items });
    if (error) throw new Error(`set_feedback_analysis: ${error.message}`);
  }
  const row: FeedbackSnapshotRow = {
    computed_at: now.toISOString(),
    stale: false,
    stale_since: null,
    rows: rows.length,
    fingerprint: rows.length ? fingerprint(built.ids) : null,
    data: built.snapshot satisfies FeedbackSnapshot,
  };
  // Saved after the write-back, which doesn't mark it stale; anything newer than this read does.
  const { error } = await supabase
    .from("feedback_snapshots")
    .upsert({ workspace_id: workspaceId, computed_at: row.computed_at, stale: false, rows: row.rows, fingerprint: row.fingerprint, data: row.data }, { onConflict: "workspace_id" });
  if (error) throw new Error(`save feedback snapshot: ${error.message}`);
  return row;
}
