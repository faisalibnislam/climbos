"use server";

// Outreach › Campaigns: make a campaign, write its sequence (with versions to
// test), add people, set its schedule, mailboxes and settings, ask the owner
// to approve it, pause, resume or cancel it. Everything goes through
// row-level security and the database's own checks (outreach_steps_problem,
// outreach_settings_problem, request_outreach_approval); nothing here sends.

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { missingCounts, stepsProblem, type OutreachStep, type OutreachVars } from "@climbos/leads/outreach";
import { settingsProblem, spintaxProblem, type CampaignSettings, type CampaignStep } from "@climbos/outreach";
import { createClient } from "@/lib/supabase/server";
import { userMessage } from "@/lib/db-errors";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import type { JobFormState } from "@/lib/use-job-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string, max = 10_000) => String(fd.get(k) ?? "").slice(0, max);

export type ActionResult = { ok: true } | { ok?: false; error: string };

type Ws = NonNullable<Awaited<ReturnType<typeof workspaceBySlug>>>;

async function editor(slug: string): Promise<{ error: string } | { ws: Ws }> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can change outreach." };
  return { ws };
}

type Supa = Awaited<ReturnType<typeof createClient>>;
type Live = { status: string; settings: Record<string, unknown>; revision: { settings?: Record<string, unknown> } | null };

/** The campaign's status and settings (with any pending changes), to tell a draft from a running campaign. */
async function campaignState(supabase: Supa, ws: string, id: string): Promise<Live | null> {
  const { data } = await supabase.from("outreach_batches").select("status, settings, revision").eq("id", id).eq("workspace_id", ws).maybeSingle();
  return (data as Live | null) ?? null;
}

const running = (c: Live | null) => c?.status === "approved" || c?.status === "sending";

/**
 * A change to a running campaign: saved as part of its pending changes, which go live only once an Owner or Admin
 * approves them (save_outreach_revision). The approved version keeps sending meanwhile.
 */
async function saveRevision(supabase: Supa, id: string, changes: Record<string, unknown>, fallback: string): Promise<ActionResult> {
  const { error } = await supabase.rpc("save_outreach_revision", { b: id, changes });
  if (error) return { error: userMessage(error, fallback) };
  refresh();
  return { ok: true };
}

/** Asks an Owner or Admin to approve a running campaign's pending changes and new people. */
export async function requestCampaignChanges(slug: string, id: string): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_outreach_revision", { b: id });
  if (error) return { error: userMessage(error, "We couldn't ask for approval.") };
  refresh();
  return { ok: true };
}

/** Drops a running campaign's pending changes and the people waiting to be approved. */
export async function discardCampaignChanges(slug: string, id: string): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("discard_outreach_revision", { b: id });
  if (error) return { error: userMessage(error, "We couldn't discard the changes.") };
  refresh();
  return { ok: true };
}

/** Starts an empty campaign and opens it. */
export async function createCampaign(_: FormState, fd: FormData): Promise<FormState> {
  const slug = str(fd, "slug", 100);
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  const name = str(fd, "name", 200).trim() || "New campaign";
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_outreach_campaign", { ws: r.ws.id, name_in: name });
  if (error || !data) return { error: userMessage(error, "We couldn't start the campaign.") };
  redirect(`/app/${r.ws.slug}/outreach/campaigns/${String(data)}/sequence`);
}

/**
 * A new campaign draft for the assistant: the same check and RPC as createCampaign, answered with its id instead of
 * opening it (the assistant writes the sequence next with saveSteps). Nothing is sent: sending needs approval.
 */
export async function createCampaignDraft(slug: string, name: string): Promise<{ id: string } | { error: string }> {
  const r = await editor(String(slug ?? "").slice(0, 100));
  if ("error" in r) return { error: r.error };
  const clean = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "New campaign";
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_outreach_campaign", { ws: r.ws.id, name_in: clean });
  if (error || !data) return { error: userMessage(error, "We couldn't start the campaign.") };
  // The new draft shows in campaign pickers at once, even if adding people to it fails next.
  refresh();
  return { id: String(data) };
}

export async function renameCampaign(slug: string, id: string, name: string): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const clean = name.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 120) return { error: "Give the campaign a name (under 120 characters)." };
  const supabase = await createClient();
  if (running(await campaignState(supabase, r.ws.id, id))) return saveRevision(supabase, id, { name: clean }, "We couldn't rename the campaign.");
  const { data, error } = await supabase.from("outreach_batches").update({ name: clean }).eq("id", id).eq("workspace_id", r.ws.id).select("id");
  if (error) return { error: userMessage(error, "We couldn't rename the campaign.") };
  if (!data?.length) return { error: "This campaign was approved, so its name can't change." };
  return { ok: true };
}

/** Saves the whole sequence. A waiting approval is cancelled by the database (the emails changed). */
export async function saveSteps(slug: string, id: string, steps: CampaignStep[]): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const problem = stepsProblem(steps);
  if (problem) return { error: problem };
  for (const s of steps) {
    for (const t of [s.subject ?? "", s.body, ...(s.variants ?? []).flatMap((v) => [v.subject ?? "", v.body])]) {
      const p = spintaxProblem(t);
      if (p) return { error: p };
    }
  }
  const supabase = await createClient();
  if (running(await campaignState(supabase, r.ws.id, id))) return saveRevision(supabase, id, { steps }, "We couldn't save the emails.");
  const { data, error } = await supabase.from("outreach_batches").update({ steps }).eq("id", id).eq("workspace_id", r.ws.id).select("id");
  if (error) return { error: userMessage(error, "We couldn't save the emails.") };
  if (!data?.length) return { error: "This campaign was approved, so its emails can't change." };
  refresh();
  return { ok: true };
}

/** Saves the settings (schedule, limits, stops, tracking, winner, follow-on sequences), merged with what's there. */
export async function saveSettings(slug: string, id: string, patch: { [K in keyof CampaignSettings]?: CampaignSettings[K] | null }): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const row = await campaignState(supabase, r.ws.id, id);
  if (!row) return { error: "Campaign not found." };
  const live = running(row);
  const next: Record<string, unknown> = { ...((live ? (row.revision?.settings ?? row.settings) : row.settings) ?? {}), ...patch };
  for (const [k, v] of Object.entries(next)) if (v === undefined || v === null) delete next[k];
  const problem = settingsProblem(next);
  if (problem) return { error: problem };
  if (live) return saveRevision(supabase, id, { settings: next }, "We couldn't save the settings.");
  const { data, error } = await supabase.from("outreach_batches").update({ settings: next }).eq("id", id).eq("workspace_id", r.ws.id).select("id");
  if (error) return { error: userMessage(error, "We couldn't save the settings.") };
  if (!data?.length) return { error: "This campaign was approved, so its settings can't change." };
  return { ok: true };
}

/** Which mailboxes send it: null means every mailbox that can send. */
export async function saveMailboxes(slug: string, id: string, ids: string[] | null): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  if (ids && (!ids.every((x) => UUID.test(x)) || ids.length > 200)) return { error: "Pick mailboxes from the list." };
  if (ids && !ids.length) return { error: "Pick at least one mailbox." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("outreach_batches").update({ mailbox_ids: ids }).eq("id", id).eq("workspace_id", r.ws.id).select("id");
  if (error) return { error: userMessage(error, "We couldn't save the mailboxes.") };
  if (!data?.length) return { error: "This campaign was approved, so its mailboxes can't change." };
  return { ok: true };
}

/** Asks the workspace owner to approve the exact people and emails. */
export async function requestCampaignApproval(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editor(str(fd, "slug", 100));
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const [{ data: batch }, { data: people }] = await Promise.all([
    supabase.from("outreach_batches").select("steps").eq("id", id).eq("workspace_id", r.ws.id).maybeSingle(),
    supabase.from("outreach_items").select("vars").eq("batch_id", id).eq("workspace_id", r.ws.id).limit(1000),
  ]);
  if (!batch) return { error: "Campaign not found." };
  const steps = (batch.steps ?? []) as OutreachStep[];
  const problem = stepsProblem(steps);
  if (problem) return { error: problem };
  if (!people?.length) return { error: "Add people first (People tab).", link: `/app/${r.ws.slug}/outreach/campaigns/${id}/people` };
  const missing = Object.entries(missingCounts(steps, people.map((p) => (p.vars ?? {}) as OutreachVars)));
  if (missing.length) {
    const [v, n] = missing[0]!;
    return { error: `${n} ${n === 1 ? "person has" : "people have"} no ${v.replace("_", " ")}. Add a fallback, like {{${v}|there}}, or remove them.` };
  }
  const { error } = await supabase.rpc("request_outreach_approval", { b: id });
  if (error) {
    const message = userMessage(error, "We couldn't send the campaign for approval.");
    if (/Business profile/.test(message)) return { error: message, link: `/app/${r.ws.slug}/settings/business` };
    if (/mailbox/i.test(message)) return { error: message, link: `/app/${r.ws.slug}/outreach/mailboxes` };
    return { error: message };
  }
  refresh();
  return { ok: "Sent to Approvals. Nothing is emailed until an Owner or Admin approves it.", link: `/app/${r.ws.slug}/approvals` };
}

export async function setCampaignPaused(slug: string, id: string, paused: boolean): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_outreach_campaign_paused", { b: id, paused });
  if (error) return { error: userMessage(error, paused ? "We couldn't pause the campaign." : "We couldn't resume the campaign.") };
  refresh();
  return { ok: true };
}

/**
 * A test of the first email, written for the campaign's first person, to the signed-in person's own address
 * (request_outreach_test_send); the engine sends it with the usual rules. Returns the job request to follow.
 */
export async function sendCampaignTest(slug: string, id: string): Promise<{ request: string } | { error: string }> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("request_outreach_test_send", { b: id });
  if (error || typeof data !== "string") return { error: userMessage(error, "We couldn't send the test.") };
  return { request: data };
}

export async function cancelCampaign(slug: string, id: string): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_outreach_batch", { b: id });
  if (error) return { error: userMessage(error, "We couldn't cancel the campaign.") };
  refresh();
  return { ok: true };
}

/** Adds people from a lead list, chosen companies or chosen people. */
export async function addPeople(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editor(str(fd, "slug", 100));
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const list = str(fd, "list_id", 40);
  const companies = str(fd, "company_ids", 40_000).split(",").filter((x) => UUID.test(x));
  const people = str(fd, "contact_ids", 40_000).split(",").filter((x) => UUID.test(x));
  const source = UUID.test(list) ? { list_id: list } : companies.length ? { company_ids: companies } : people.length ? { contact_ids: people } : null;
  if (!source) return { error: "Pick a lead list." };
  const supabase = await createClient();
  const live = running(await campaignState(supabase, r.ws.id, id));
  const { data, error } = await supabase.rpc("add_outreach_people", { b: id, source_in: source, verified_only: fd.get("verified_only") === "on" });
  if (error) return { error: userMessage(error, "We couldn't add those people.") };
  const res = (data ?? {}) as { added?: number; skipped?: number; company_removed?: number; not_a_fit?: number };
  refresh();
  const out = addPeopleResult(res);
  // In a running campaign they wait for an Owner or Admin to approve them.
  return live && out?.ok ? { ok: `${out.ok} They get emails once an Owner or Admin approves them.` } : out;
}

/** What adding people says: how many were added, and why the rest were left out. */
function addPeopleResult(res: { added?: number; skipped?: number; company_removed?: number; not_a_fit?: number }): FormState {
  const added = res.added ?? 0;
  const skipped = res.skipped ?? 0;
  const removed = Math.min(res.company_removed ?? 0, skipped);
  // People (or their company) marked Not a fit are never enrolled.
  const unfit = Math.min(res.not_a_fit ?? 0, skipped);
  const removedNote =
    (removed ? ` ${removed} ${removed === 1 ? "is" : "are"} at a removed company.` : "") + (unfit ? ` ${unfit} ${unfit === 1 ? "is" : "are"} marked Not a fit.` : "");
  if (!added)
    return {
      error: skipped
        ? `No one new could be added. ${skipped} ${skipped === 1 ? "person was" : "people were"} left out: they need a work email that isn't on your do-not-contact list, and can't be in another campaign from the last 90 days.${removedNote}`
        : "No one on that list has a work email yet.",
    };
  return {
    ok: `Added ${added} ${added === 1 ? "person" : "people"}${skipped ? `; ${skipped} left out (no usable work email, do-not-contact, removed company, Not a fit, or in another campaign lately)` : ""}.${unfit ? ` ${unfit} marked Not a fit.` : ""}`,
  };
}

/** Copies a campaign's sequence and settings into a new draft called "… copy" (no people, nothing sent). */
export async function duplicateCampaign(slug: string, id: string): Promise<{ id: string } | { error: string }> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("duplicate_outreach_campaign", { b: id });
  if (error || typeof data !== "string") return { error: userMessage(error, "We couldn't copy this campaign.") };
  refresh();
  return { id: data };
}

/** Archives or brings back a campaign. Archiving a live campaign pauses it; `paused` says so, for Undo. */
export async function archiveCampaign(slug: string, id: string, archived: boolean): Promise<{ ok: true; paused: boolean } | { error: string }> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_outreach_campaign_archived", { b: id, archived });
  if (error) return { error: userMessage(error, archived ? "We couldn't archive this campaign." : "We couldn't bring this campaign back.") };
  refresh();
  return { ok: true, paused: Boolean((data as { paused?: boolean } | null)?.paused) };
}

/** Deletes a draft that never sent. Anything else is archived instead. */
export async function deleteCampaignDraft(slug: string, id: string): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_outreach_campaign_draft", { b: id });
  if (error) return { error: userMessage(error, "We couldn't delete this draft.") };
  refresh();
  return { ok: true };
}

export async function removePerson(slug: string, itemId: string): Promise<ActionResult> {
  const r = await editor(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(itemId)) return { error: "Person not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_outreach_item", { item: itemId });
  if (error) return { error: userMessage(error, "We couldn't remove them.") };
  refresh();
  return { ok: true };
}

/** Writes a personal first line ({{first_line}}) for everyone, in the background. */
export async function writeFirstLines(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await editor(str(fd, "slug", 100));
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "outreach_personalise", payload: { batch_id: id } });
  if (error || !data) return { error: userMessage(error, "We couldn't start writing first lines.") };
  return { ok: "Writing first lines…", requestId: String(data) };
}

/** Pauses (or resumes) all outreach in the workspace. Owners only. */
export async function setWorkspaceOutreachPaused(slug: string, paused: boolean): Promise<ActionResult> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  if (ws.role !== "owner") return { error: "Only an Owner or Admin can pause all outreach." };
  const supabase = await createClient();
  const updated = await supabase.from("outreach_settings").update({ paused }).eq("workspace_id", ws.id).select("workspace_id");
  const { error } = updated.error || updated.data?.length ? updated : await supabase.from("outreach_settings").insert({ workspace_id: ws.id, paused });
  if (error) return { error: "We couldn't save that." };
  return { ok: true };
}
