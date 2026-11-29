import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;
export type OpenPlanItem = { id: string; title: string; module: string; status: string };

/**
 * Open items from the newest finished audit only. Each audit writes a fresh
 * plan, so older audits would repeat the same items.
 */
export async function latestOpenPlanItems(supabase: Supabase, workspaceId: string, limit = 30): Promise<OpenPlanItem[]> {
  const { data: audits } = await supabase
    .from("site_audits")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("status", "done")
    .order("started_at", { ascending: false })
    .limit(1);
  const auditId = audits?.[0]?.id as string | undefined;
  if (!auditId) return [];
  const { data } = await supabase
    .from("plan_items")
    .select("id, title, module, status")
    .eq("audit_id", auditId)
    .in("status", ["suggested", "accepted"])
    .order("rank")
    .limit(limit);
  return (data ?? []) as OpenPlanItem[];
}
