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
  /** A running campaign's changes waiting for an Owner or Admin (gap G7); the approved version keeps sending. */
  revision: { name?: string; steps?: CampaignStep[]; settings?: CampaignSettings } | null;
  revision_approval_id: string | null;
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
    .select("id, name, status, engine, steps, settings, mailbox_ids, paused_at, last_error, variant_state, approval_id, approved_at, revision, revision_approval_id, created_at")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (error) throw new Error("Couldn't load this campaign. Try again.");
  if (!data) return null;
  const c = data as unknown as CampaignRow;
  return { ws, campaign: { ...c, steps: Array.isArray(c.steps) ? c.steps : [], settings: c.settings ?? {}, variant_state: c.variant_state ?? {} } };
});

/** True while the campaign is approved and sending (paused or not). */
export const isRunning = (status: CampaignRow["status"]) => status === "approved" || status === "sending";

/**
 * True when the campaign can be changed (by owners and editors): a draft directly, a running campaign as changes
 * that wait for an Owner or Admin's approval while the approved version keeps sending.
 */
export const editable = (status: CampaignRow["status"], role: string) => role !== "viewer" && (status === "draft" || status === "pending" || isRunning(status));

/** What the editors show: the campaign with its pending changes on top. */
export function withChanges<T extends Pick<CampaignRow, "name" | "steps" | "settings" | "revision">>(c: T): T {
  const r = c.revision;
  if (!r) return c;
  return { ...c, name: r.name ?? c.name, steps: Array.isArray(r.steps) ? r.steps : c.steps, settings: r.settings ?? c.settings };
}
