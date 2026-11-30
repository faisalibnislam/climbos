import "server-only";
import { cache } from "react";
import type { CampaignSettings, CampaignStep } from "@climbos/outreach";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CampaignRow = {
  id: string;
  name: string;
  status: "draft" | "pending" | "approved" | "sending" | "done" | "cancelled";
  engine: "legacy" | "v2";
  steps: CampaignStep[];
  settings: CampaignSettings;
  mailbox_ids: string[] | null;
  paused_at: string | null;
  last_error: string | null;
  variant_state: Record<string, { winner?: string | null } | undefined>;
  approval_id: string | null;
  approved_at: string | null;
  created_at: string;
};

/** One campaign of this workspace (cached per request: the layout and the tab both read it). */
export const loadCampaign = cache(async (slug: string, id: string) => {
  if (!UUID.test(id)) return null;
  const ws = await workspaceBySlug(slug);
  if (!ws) return null;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("outreach_batches")
    .select("id, name, status, engine, steps, settings, mailbox_ids, paused_at, last_error, variant_state, approval_id, approved_at, created_at")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (error) throw new Error("Couldn't load this campaign. Try again.");
  if (!data) return null;
  const c = data as unknown as CampaignRow;
  return { ws, campaign: { ...c, steps: Array.isArray(c.steps) ? c.steps : [], settings: c.settings ?? {}, variant_state: c.variant_state ?? {} } };
});

/** True when the campaign can still be edited (by owners and editors). */
export const editable = (status: CampaignRow["status"], role: string) => role !== "viewer" && (status === "draft" || status === "pending");
