"use server";

// Outreach: how mail goes out (the owner's own Gmail or Outlook, connected with
// one click; climbOS managed sending only while the platform setting
// outreach_managed_enabled is on, which it is not by default), outreach settings, and batches
// (build from a list, write the emails, ask the owner to approve, cancel).
// Sending itself only happens in the worker, and only for batches the owner
// approved. Nothing here shows or takes anything technical.

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { MAX_STEPS, missingCounts, replySubject, stepsProblem, type OutreachStep, type OutreachVars } from "@climbos/leads/outreach";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import { userMessage } from "@/lib/db-errors";
import { managedOutreachEnabled } from "@/lib/outreach-managed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string, max = 10_000) => String(fd.get(k) ?? "").slice(0, max);

async function member(slug: string, need: "editor" | "owner") {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (need === "owner" && ws.role !== "owner") return { error: "Only the workspace owner can change this." as const };
  if (need === "editor" && ws.role === "viewer") return { error: "Viewers can't change outreach. Ask an owner or editor." as const };
  return { ws };
}

// ---------- the sending mailbox ----------

/** Disconnects the owner's mailbox. Waiting approval requests expire (who the mail is from changed). */
export async function disconnectMailbox(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "owner");
  if ("error" in r) return;
  const supabase = await createClient();
  await supabase.rpc("disconnect_outreach_mailbox", { ws: r.ws.id });
  refresh();
}

// ---------- settings ----------

export async function saveOutreachSettings(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "owner");
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const { data: sending } = await supabase.rpc("outreach_sending", { ws: r.ws.id });
  const max = Number((sending as { daily_max?: number } | null)?.daily_max ?? 100);
  const limit = Number(str(fd, "daily_limit", 10));
  if (!Number.isInteger(limit) || limit < 1 || limit > max) return { error: `Pick a daily limit from 1 to ${max}.` };
  const values = { daily_limit: limit, paused: fd.get("paused") === "on" };
  // Update, or insert the first time (an upsert would also need UPDATE on workspace_id).
  const updated = await supabase.from("outreach_settings").update(values).eq("workspace_id", r.ws.id).select("workspace_id");
  const { error } = updated.error || updated.data?.length ? updated : await supabase.from("outreach_settings").insert({ workspace_id: r.ws.id, ...values });
  if (error) {
    console.error("[outreach] settings", error.message);
    return { error: "We couldn't save the settings." };
  }
  refresh();
  return { ok: "Saved." };
}

// ---------- batches ----------

export async function createBatch(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const list = str(fd, "list_id", 40);
  if (!UUID.test(list)) return { error: "Pick a lead list." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_outreach_batch", {
    ws: r.ws.id,
    name_in: str(fd, "name", 120).trim(),
    list_in: list,
    verified_only: fd.get("include_unverified") !== "on",
  });
  if (error || !data) return { error: userMessage(error, "We couldn't build the batch.") };
  redirect(`/app/${r.ws.slug}/outreach/campaigns/${String(data)}`);
}

/**
 * The sequence from the step editor: the first email (subject_0, body_0), then
 * follow-ups 1..4 (delay_n, business_n, subject_n, body_n). Empty follow-ups
 * are dropped; a follow-up subject left empty (or the default "Re: <first
 * subject>") replies in the first email's thread.
 */
function stepsFrom(fd: FormData): OutreachStep[] {
  const first = str(fd, "subject_0", 200).trim();
  const steps: OutreachStep[] = [{ subject: first, body: str(fd, "body_0", 5000).replace(/\r\n/g, "\n").trim() }];
  for (let n = 1; n < MAX_STEPS; n++) {
    const body = str(fd, `body_${n}`, 5000).replace(/\r\n/g, "\n").trim();
    if (!body) continue;
    const subject = str(fd, `subject_${n}`, 200).trim();
    const step: OutreachStep = { body, delay_days: Number(str(fd, `delay_${n}`, 4)), business_days: fd.get(`business_${n}`) === "on" };
    if (subject && subject !== replySubject(first)) step.subject = subject;
    steps.push(step);
  }
  return steps;
}

export async function saveBatch(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Batch not found." };
  const name = str(fd, "name", 120).trim();
  if (!name) return { error: "Give the batch a name." };
  const steps = stepsFrom(fd);
  const problem = stepsProblem(steps);
  if (problem) return { error: problem };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("outreach_batches")
    .update({ name, steps })
    .eq("id", id)
    .eq("workspace_id", r.ws.id)
    .select("id");
  if (error) return { error: userMessage(error, "We couldn't save the batch.") };
  if (!data?.length) return { error: "This batch can't be changed any more." };
  refresh();
  return { ok: "Saved." };
}

export async function requestBatchApproval(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Batch not found." };
  const supabase = await createClient();
  const [{ data: batch }, { data: people }] = await Promise.all([
    supabase.from("outreach_batches").select("steps").eq("id", id).eq("workspace_id", r.ws.id).maybeSingle(),
    supabase.from("outreach_items").select("vars").eq("batch_id", id).eq("workspace_id", r.ws.id).limit(500),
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
  // With managed sending switched off, a batch can only go out from a connected mailbox.
  if (!(await managedOutreachEnabled())) {
    const { data: sending } = await supabase.rpc("outreach_sending", { ws: r.ws.id });
    if ((sending as { mode?: string } | null)?.mode !== "own") {
      return { error: "Connect your Gmail or Outlook first, then send the batch for approval.", link: `/app/${r.ws.slug}/outreach/mailboxes` };
    }
  }
  const { error } = await supabase.rpc("request_outreach_approval", { b: id });
  if (error) {
    // The postal address comes from the business profile: point there.
    const message = userMessage(error, "We couldn't send the batch for approval.");
    if (/Business profile/.test(message)) return { error: message, link: `/app/${r.ws.slug}/settings/business` };
    return { error: message };
  }
  refresh();
  return { ok: "Sent to Approvals. Nothing is emailed until the workspace owner approves it.", link: `/app/${r.ws.slug}/approvals` };
}

export async function cancelBatch(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return;
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.rpc("cancel_outreach_batch", { b: id });
  refresh();
}

export async function deleteBatch(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return;
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("outreach_batches").delete().eq("id", id).eq("workspace_id", r.ws.id);
  redirect(`/app/${r.ws.slug}/outreach/campaigns`);
}

export async function removeFromBatch(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return;
  const id = str(fd, "item_id", 40);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("outreach_items").delete().eq("id", id).eq("workspace_id", r.ws.id);
  refresh();
}

/** Stops one person's sequence (approved batches; drafts use removeFromBatch). */
export async function stopRecipient(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "item_id", 40);
  if (!UUID.test(id)) return { error: "Not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("stop_outreach_item", { item: id });
  if (error) return { error: userMessage(error, "We couldn't stop this person's emails.") };
  refresh();
  return { ok: "Stopped." };
}

// ---------- one person's email (Approvals and the batch page) ----------

/** Edits one person's own first email. A waiting request is renewed with the change (set_outreach_item_message). */
export async function editOutreachEmail(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "item_id", 40);
  if (!UUID.test(id)) return { error: "Email not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_outreach_item_message", {
    item: id,
    subject_in: str(fd, "subject", 200).trim(),
    body_in: str(fd, "body", 5000).replace(/\r\n/g, "\n").trim(),
  });
  if (error) return { error: userMessage(error, "We couldn't save the email.") };
  refresh();
  return { ok: "Saved." };
}

/** Takes one person out of a batch; a waiting request is renewed for the rest. */
export async function removeOutreachPerson(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "item_id", 40);
  if (!UUID.test(id)) return { error: "Email not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_outreach_item", { item: id });
  if (error) return { error: userMessage(error, "We couldn't remove them.") };
  refresh();
  return { ok: "Removed." };
}
