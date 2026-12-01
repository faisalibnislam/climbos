// Desktop twin of outreach-actions.ts (docs/stage4-conversion.md, "Actions").
// The batch, settings and per-person actions only use the signed-in person's
// client, so the original code runs in the window. requestBatchApproval is
// written out here: on the server it reads the platform switch for managed
// sending through the service role, which the window doesn't have. Old-style
// batches go out only from the workspace's own Gmail or Outlook: climbOS
// managed mailboxes send campaigns (outreach-campaign-actions.ts), and the old
// OpenOutreach bridge isn't used by the Mac app.
import { refresh } from "next/cache";
import { missingCounts, stepsProblem, type OutreachStep, type OutreachVars } from "@climbos/leads/outreach";
import { userMessage } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

export const DESKTOP_AS_IS = [
  "disconnectMailbox",
  "saveOutreachSettings",
  "createBatch",
  "saveBatch",
  "cancelBatch",
  "deleteBatch",
  "removeFromBatch",
  "stopRecipient",
  "editOutreachEmail",
  "removeOutreachPerson",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string, max = 10_000) => String(fd.get(k) ?? "").slice(0, max);

export async function requestBatchApproval(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(str(fd, "slug", 100));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't change outreach. Ask an owner or editor." };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Batch not found." };
  const supabase = await createClient();
  const [{ data: batch }, { data: people }] = await Promise.all([
    supabase.from("outreach_batches").select("steps").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("outreach_items").select("vars").eq("batch_id", id).eq("workspace_id", ws.id).limit(500),
  ]);
  if (!batch) return { error: "Batch not found." };
  const steps = (batch.steps ?? []) as OutreachStep[];
  const problem = stepsProblem(steps);
  if (problem) return { error: problem };
  const missing = Object.entries(missingCounts(steps, (people ?? []).map((p) => (p.vars ?? {}) as OutreachVars)));
  if (missing.length) {
    const [v, n] = missing[0]!;
    return { error: `${n} ${n === 1 ? "person has" : "people have"} no ${v.replace("_", " ")}. Add a fallback, like {{${v}|there}}, or remove them.` };
  }
  // Old-style batches can only go out from a connected mailbox in the Mac app (managed mailboxes send campaigns).
  const { data: sending } = await supabase.rpc("outreach_sending", { ws: ws.id });
  if ((sending as { mode?: string } | null)?.mode !== "own") {
    return { error: "Connect your Gmail or Outlook first, then send the batch for approval.", link: `/app/${ws.slug}/outreach/mailboxes` };
  }
  const { error } = await supabase.rpc("request_outreach_approval", { b: id });
  if (error) {
    // The postal address comes from the business profile: point there.
    const message = userMessage(error, "We couldn't send the batch for approval.");
    if (/Business profile/.test(message)) return { error: message, link: `/app/${ws.slug}/settings/business` };
    return { error: message };
  }
  refresh();
  return { ok: "Sent to Approvals. Nothing is emailed until the workspace owner approves it.", link: `/app/${ws.slug}/approvals` };
}
