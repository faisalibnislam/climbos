import type { createClient } from "@/lib/supabase/server";
import { mustRows } from "@/lib/must";

type Supabase = Awaited<ReturnType<typeof createClient>>;
export type OpenPlanItem = { id: string; title: string; module: string; status: string };

/**
 * Open items from the newest finished audit only. Each audit writes a fresh
 * plan, so older audits would repeat the same items. One query: the audit
 * with its open items embedded.
 */
export async function latestOpenPlanItems(supabase: Supabase, workspaceId: string, limit = 30): Promise<OpenPlanItem[]> {
  const res = await supabase
    .from("site_audits")
    .select("id, plan_items(id, title, module, status)")
    .eq("workspace_id", workspaceId)
    .eq("status", "done")
    .in("plan_items.status", ["suggested", "accepted"])
    .order("started_at", { ascending: false })
    .order("rank", { referencedTable: "plan_items" })
    .limit(limit, { referencedTable: "plan_items" })
    .limit(1);
  const audit = mustRows(res, "your growth plan")[0] as { plan_items: OpenPlanItem[] | null } | undefined;
  return audit?.plan_items ?? [];
}
