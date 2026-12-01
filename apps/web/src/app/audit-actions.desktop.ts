// Desktop twin of audit-actions.ts (docs/stage4-conversion.md, "Actions").
// The site audit reads other websites, so in the window it always goes to the
// background job queue (site_audit; the engine's worker crawls and builds the
// plan), never inline. The original file also loads the push and crawler
// libraries, so setPlanItemStatus is copied here rather than run as is.
import { refresh } from "next/cache";
import { normaliseSiteUrl } from "@climbos/seo";
import { userMessage } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import type { AuditState } from "./audit-actions";

export async function runAudit(_: AuditState, fd: FormData): Promise<AuditState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't run audits. Ask an owner or editor." };

  const url = normaliseSiteUrl(String(fd.get("url") ?? ""));
  if (!url) return { error: "Enter a public website address, like acme.com." };

  const supabase = await createClient();
  const { data: auditId, error: startError } = await supabase.rpc("start_site_audit", { ws: ws.id, site_url: url });
  if (startError || !auditId) return { error: userMessage(startError, "We couldn't start the audit.") };

  const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "site_audit", payload: { audit_id: auditId } });
  if (error || !requestId) {
    await supabase.rpc("fail_site_audit", { audit_id: auditId, message: "We couldn't start the audit. Please try again." });
    refresh();
    return { error: userMessage(error, "We couldn't start the audit.") };
  }
  refresh();
  return { ok: "Audit started.", requestId: String(requestId) };
}

/** Add to my list, Mark done, Not now and Restore on a plan item. */
export async function setPlanItemStatus(_: FormState, fd: FormData): Promise<FormState> {
  const status = String(fd.get("status") ?? "");
  if (!["suggested", "accepted", "dismissed", "done"].includes(status)) return { error: "That isn't a plan status." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_plan_item_status", { item_id: String(fd.get("id") ?? ""), new_status: status });
  if (error) return { error: userMessage(error, "We couldn't change this item. Try again.") };
  refresh();
  return { ok: "Saved." };
}
