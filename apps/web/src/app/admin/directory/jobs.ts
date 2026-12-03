import { cleanupSummary } from "@climbos/leads/clean";
import type { AdminDirectoryJob } from "@/lib/directory";
import { AI_CLEAN_STAGES } from "./ai-clean-stages";
import { COMPANY_IMPORT_STAGES } from "./company-stages";

// What Admin › Directory says about a job: its name, a one-line summary, and the longer
// details (clean-up counts, notes, the error) that sit behind "Details" in its row.

type Kind = AdminDirectoryJob["kind"];

/** Admin › Data's jobs, on the same queue: their names in Recent jobs. */
const DATA_LABEL: Record<string, string> = {
  data_reimport: "Re-import",
  data_reclean: "Re-clean",
  data_trash: "Move to trash",
  data_restore: "Restore",
  data_empty_trash: "Empty trash",
  data_backup: "Backup",
  data_backup_restore: "Restore backup",
  data_backup_test: "Test restore",
  data_export: "Export",
  data_compact: "Compact",
  data_clear_temp: "Clean up leftovers",
  data_licence_remove: "Licence removal",
  data_retention: "Retention",
  data_housekeeping: "Housekeeping",
};

export const jobLabel = (k: Kind) => JOB_LABEL[k as keyof typeof JOB_LABEL] ?? DATA_LABEL[k] ?? "Job";
export const jobTitle = (k: Kind) => JOB_TITLE[k as keyof typeof JOB_TITLE] ?? DATA_LABEL[k] ?? "Working";

export const JOB_LABEL: Record<Exclude<Kind, `data_${string}`>, string> = {
  directory_import: "Import",
  directory_enrich: "Enrich",
  directory_delete: "Delete",
  directory_rebuild: "Rebuild",
  directory_company_import: "Company import",
  directory_bulk_decide: "Duplicates",
  directory_ai_clean: "AI clean-up",
  directory_unmerge: "Undo merge",
  directory_promote_extras: "Promote kept columns",
  directory_match_recheck: "Re-check duplicates",
  directory_dup_ai: "Duplicates with local AI",
};

export const JOB_TITLE: Record<Exclude<Kind, `data_${string}`>, string> = {
  directory_import: "Importing",
  directory_enrich: "Enriching",
  directory_delete: "Deleting",
  directory_rebuild: "Rebuilding merged records",
  directory_company_import: "Importing companies",
  directory_bulk_decide: "Deciding possible duplicates",
  directory_ai_clean: "Cleaning up",
  directory_unmerge: "Undoing a merge",
  directory_promote_extras: "Promoting job start dates and geo locations kept as extras",
  directory_match_recheck: "Re-checking duplicates with the new rules",
  directory_dup_ai: "Checking possible duplicates with local AI",
};

export const REBUILD_STAGES = ["Merging records", "Writing Parquet", "Building indexes", "Updating linked contacts"];

/** The Mac app's live bars (the web app never shows them). Imports use LiveDirectoryJob's own stages. */
export const JOB_STAGES: Partial<Record<Kind, string[]>> = {
  directory_enrich: ["Looking up the directory", "Checking emails", "Paid lookups", "Saving findings"],
  directory_delete: ["Counting people", "Writing Parquet", "Finishing"],
  directory_rebuild: REBUILD_STAGES,
  directory_company_import: COMPANY_IMPORT_STAGES,
  directory_bulk_decide: ["Checking pairs", "Recording decisions", "Merging records"],
  directory_unmerge: ["Recording the undo", "Splitting records"],
  directory_ai_clean: AI_CLEAN_STAGES,
  directory_promote_extras: ["Looking for kept columns", "Adding values", "Updating people"],
  directory_match_recheck: ["Checking possible duplicates", "Checking past automatic merges", "Checking pairs with local AI"],
  directory_dup_ai: ["Quality check", "Checking pairs with local AI"],
};

export type JobStatusTag = { label: string; tone: "good" | "bad" | "info" | "neutral" };

export function jobStatus(j: Pick<AdminDirectoryJob, "status">): JobStatusTag {
  if (j.status === "done") return { label: "Done", tone: "good" };
  if (j.status === "failed") return { label: "Failed", tone: "bad" };
  if (j.status === "running") return { label: "Running", tone: "info" };
  return { label: "Waiting", tone: "neutral" };
}

const fmt = (v: unknown) => Number(v ?? 0).toLocaleString("en-GB");

/** What the job worked on: its dataset, or the whole directory. */
export function jobTarget(j: AdminDirectoryJob, local: boolean): string {
  if (j.dataset_name) return j.dataset_name;
  if (local && j.payload.dataset_name) return j.payload.dataset_name;
  return j.kind === "directory_import" || j.kind === "directory_delete" ? "Deleted dataset" : j.kind === "directory_company_import" ? "Companies" : j.kind.startsWith("data_") ? "Directory" : "Whole directory";
}

/** One line: what the job did (or is doing). */
export function jobSummary(j: AdminDirectoryJob, local: boolean): string {
  const p = j.progress;
  const n = (k: string) => fmt(p[k]);
  if (local && j.kind === "directory_delete") return `${n("people_removed")} people removed, ${n("people_kept")} also in other datasets kept`;
  if (j.kind === "directory_import") return `${n("rows_read")} rows, ${n("inserted")} new, ${n("merged")} merged, ${n("blocked")} blocked, ${n("invalid")} invalid`;
  if (j.kind === "directory_enrich")
    return `${n("processed")} checked, ${n("valid")} valid, ${n("risky")} risky, ${n("invalid")} invalid, ${n("linkedin_found")} LinkedIn found (${n("searches_used")} of ${fmt(j.payload.linkedin_budget)} searches)`;
  const fallback: Partial<Record<Kind, string>> = {
    directory_rebuild: "Rebuilding merged records",
    directory_bulk_decide: "Merging or separating possible duplicates",
    directory_unmerge: "Undoing a merge from the merge log",
    directory_ai_clean: "Cleaning up with local AI",
    directory_promote_extras: "Promoting kept columns",
    directory_match_recheck: "Re-checking possible duplicates and past automatic merges with the new rules",
    directory_dup_ai: "Checking possible duplicates with local AI while the Mac is idle",
    directory_company_import: "Importing companies",
  };
  return String(p.detail ?? fallback[j.kind] ?? "");
}

/** The Mac app's imports count what the clean-up rules changed (packages/leads/src/clean): "fixed 12,431 email typos, …". */
export function cleanupOf(j: Pick<AdminDirectoryJob, "progress"> | undefined): string {
  const c = (j?.progress as Record<string, unknown> | undefined)?.cleaned;
  return c && typeof c === "object" ? cleanupSummary(c as Record<string, number>) : "";
}

/**
 * The import's note says where its rejected rows were written ("98 rejected rows listed in /…/rejects/<id>.csv").
 * The row shows "Show 98 rejected rows" (revealed in Finder) instead of the path; any other note stays as it is.
 */
export function splitNote(note: unknown): { rejects: string | null; note: string | null } {
  if (typeof note !== "string" || !note.trim()) return { rejects: null, note: null };
  const m = note.match(/^\s*([\d.,]+[kKmM]?) rejected rows? listed in \S.*$/);
  if (m) return { rejects: m[1]!, note: null };
  return { rejects: null, note };
}

/** The lines behind "Details": the long clean-up text, notes, attempts, the full error. */
export function jobDetails(j: AdminDirectoryJob, local: boolean, o: { note?: boolean } = {}): string[] {
  const p = j.progress;
  const out: string[] = [];
  const clean = local && j.kind === "directory_import" ? cleanupOf(j) : "";
  if (clean) out.push(`Clean-up: ${clean}`);
  const { note } = splitNote(p.note);
  if (note && o.note !== false) out.push(note);
  if (p.stopped_early) out.push("Stopped at its time limit: start it again to carry on.");
  if (j.kind === "directory_enrich") {
    out.push(`Asked to check up to ${fmt(j.payload.max_people)} people${j.payload.recheck ? ", people checked before included" : ""}.`);
  }
  if (j.attempts > 1) out.push(`Attempt ${j.attempts}.`);
  if (j.error) out.push(j.error);
  return out;
}
