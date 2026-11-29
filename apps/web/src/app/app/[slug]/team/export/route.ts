// Owner-only export of a workspace's data as a ZIP of CSV files (Team page).
// Reads with the owner's own session, so row-level security decides what is
// included; secrets (sealed tokens, key hashes) are never selectable.
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { toCsv, zip } from "@/lib/zip";

const TABLES = [
  "companies", "contacts", "contact_consents", "deals", "activities", "suppressions",
  "lead_lists", "lead_imports", "journeys", "journey_steps", "journey_enrollments", "message_receipts",
  "landing_pages", "page_submissions", "outreach_batches", "outreach_items", "content_items",
  "campaigns", "partners", "deliverables", "commissions", "experiments", "experiment_results",
  "feedback", "daily_facts", "ad_accounts", "ad_campaign_drafts", "approvals", "audit_log",
] as const;
const MAX_ROWS = 50_000;
const PAGE = 1000;

export async function GET(_: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role !== "owner") return NextResponse.json({ error: "Only workspace owners can export." }, { status: 403 });
  const supabase = await createClient();
  const files: { name: string; data: string }[] = [];
  for (const table of TABLES) {
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; from < MAX_ROWS; from += PAGE) {
      const { data, error } = await supabase.from(table).select("*").eq("workspace_id", ws.id).range(from, from + PAGE - 1);
      if (error || !data?.length) break;
      rows.push(...(data as Record<string, unknown>[]));
      if (data.length < PAGE) break;
    }
    if (rows.length) files.push({ name: `${table}.csv`, data: toCsv(rows) });
  }
  files.push({
    name: "README.txt",
    data: `climbOS export of "${ws.name}" made ${new Date().toISOString()}.\r\nOne CSV per table, up to ${MAX_ROWS.toLocaleString("en-GB")} rows each. Sign-in tokens and keys are never included.\r\n`,
  });
  const body = zip(files);
  return new NextResponse(body as unknown as BodyInit, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="climbos-${slug}-export.zip"`,
      "cache-control": "no-store",
    },
  });
}
