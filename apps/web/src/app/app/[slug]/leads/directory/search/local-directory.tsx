import { notFound } from "next/navigation";
import { directoryStatus } from "@/lib/directory";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PeopleSearchRoute } from "./people-search-route";

/** The Mac app's Directory page: the people search, with what it needs from the server. */
export async function LocalDirectory({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [status, lists, campaigns] = await Promise.all([
    directoryStatus(ws.id),
    // Only hand-picked lists take new members; saved filters fill themselves.
    supabase.from("lead_lists").select("id, name").eq("workspace_id", ws.id).eq("kind", "static").order("name").limit(200),
    // The person sheet's Add to campaign: campaigns that can still take people, as on People.
    supabase.from("outreach_batches").select("id, name").eq("workspace_id", ws.id).in("status", ["draft", "pending"]).order("created_at", { ascending: false }).limit(50),
  ]);
  if (!status?.enabled) notFound();
  const remaining = status.monthly_cap === null ? null : Math.max(0, status.monthly_cap - status.used_this_month);
  return <PeopleSearchRoute ws={ws.id} slug={slug} canEdit={ws.role !== "viewer"} canPay={ws.role === "owner"} lists={(lists.data ?? []) as { id: string; name: string }[]} campaigns={(campaigns.data ?? []) as { id: string; name: string }[]} remaining={remaining} />;
}
