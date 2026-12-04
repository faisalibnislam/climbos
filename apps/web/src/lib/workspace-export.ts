// A workspace's data as a ZIP of CSV files (Settings › Danger zone, owners).
// Reads with the owner's own session, so row-level security decides what is
// included; secrets (sealed tokens, key hashes) are never selectable. The web
// app serves it from /app/[slug]/team/export; the desktop app builds it in the
// window and saves it (app/app/[slug]/settings/danger/page.desktop.tsx).
import type { SupabaseClient } from "@supabase/supabase-js";
import { toCsv, zip } from "@/lib/zip";

export const EXPORT_TABLES = [
  "companies", "contacts", "contact_consents", "deals", "activities", "suppressions",
  "tags", "company_tags", "contact_tags",
  "lead_lists", "lead_list_members", "lead_list_people", "lead_imports", "opportunities", "company_signals", "outreach_threads", "outreach_messages", "journeys", "journey_steps", "journey_enrollments", "message_receipts",
  "landing_pages", "page_submissions", "outreach_batches", "outreach_items", "content_items",
  "campaigns", "partners", "deliverables", "commissions", "experiments", "experiment_results",
  "feedback", "daily_facts", "ad_accounts", "ad_campaign_drafts", "approvals", "audit_log",
] as const;
export const EXPORT_MAX_ROWS = 50_000;
const PAGE = 1000;

/** The ZIP's bytes. `onTable` reports progress (table index, of how many). */
export async function buildWorkspaceExport(
  supabase: SupabaseClient,
  ws: { id: string; name: string },
  onTable?: (done: number, total: number, table: string) => void,
): Promise<Uint8Array> {
  const files: { name: string; data: string }[] = [];
  for (const [i, table] of EXPORT_TABLES.entries()) {
    onTable?.(i, EXPORT_TABLES.length, table);
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; from < EXPORT_MAX_ROWS; from += PAGE) {
      const { data, error } = await supabase.from(table).select("*").eq("workspace_id", ws.id).range(from, from + PAGE - 1);
      if (error || !data?.length) break;
      rows.push(...(data as Record<string, unknown>[]));
      if (data.length < PAGE) break;
    }
    if (rows.length) files.push({ name: `${table}.csv`, data: toCsv(rows) });
  }
  files.push({
    name: "README.txt",
    data: `climbOS export of "${ws.name}" made ${new Date().toISOString()}.\r\nOne CSV per table, up to ${EXPORT_MAX_ROWS.toLocaleString("en-GB")} rows each. Sign-in tokens and keys are never included.\r\n`,
  });
  return zip(files);
}
