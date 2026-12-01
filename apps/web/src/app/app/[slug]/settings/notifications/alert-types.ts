// The alert types the workspace has on (Leads › Scoring › Monitoring and alerts), for each person's
// per-channel choices in Settings › Notifications. Members read intent_settings like everyone else.
import { ALERT_TYPES, cleanAlertRules, type AlertType } from "@climbos/leads/intel";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

/** Every alert type with whether the workspace has it on (all on when it has no rules or can't be read). */
export async function workspaceAlertTypes(slug: string): Promise<{ type: AlertType; on: boolean }[]> {
  const ws = await workspaceBySlug(slug);
  const rules = ws ? (await (await createClient()).from("intent_settings").select("alert_rules").eq("workspace_id", ws.id).maybeSingle()).data?.alert_rules : null;
  const clean = cleanAlertRules(rules);
  return ALERT_TYPES.map((type) => ({ type, on: clean.types[type].on }));
}
