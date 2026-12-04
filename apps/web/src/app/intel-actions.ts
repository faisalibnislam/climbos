"use server";

// The intelligence engine's actions: signal status, opportunities (status,
// assignee, notes, outreach tasks), offers, topics, the scoring settings
// (Owner and Admins) and "Refresh now". Everything goes through the signed-in
// person's client and the database's own checks (row-level security and the
// functions in supabase/migrations/20261202100000_intelligence.sql), so the
// desktop twin runs most of them as they are.

import { refresh } from "next/cache";
import { cleanAlertFeeds } from "@climbos/leads/intel";
import { alertRulesToStore, cleanAlertRules, cleanMonitor, monitorToStore, offersFromProfile, cleanProfiles, isOpportunityStatus, isSignalStatus, isTopicKind } from "@climbos/leads/intel";
import type { SaveResult } from "@/lib/autosave";
import { createClient } from "@/lib/supabase/server";
import type { JobFormState } from "@/lib/use-job-form";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import { trashOne } from "@/lib/trash";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** The database's own message for a refusal it explains; a plain fallback otherwise. */
function said(error: { message?: string } | null, fallback: string): string {
  const m = error?.message ?? "";
  return /^(Only|Assign|Say what|Give the|At most|Unknown|The four|Each decay|Decay|Bands|Notes are|Weights are|That parent|Signal not found|Opportunity not found|Task not found)/.test(m) ? m : fallback;
}

async function workspace(slug: string): Promise<{ ws: NonNullable<Awaited<ReturnType<typeof workspaceBySlug>>>; error?: undefined } | { ws?: undefined; error: string }> {
  const ws = await workspaceBySlug(slug);
  return ws ? { ws } : { error: "Workspace not found." };
}

const list = (v: FormDataEntryValue | null, max: number, len = 160) =>
  String(v ?? "")
    .split(/[\n,;]/)
    .map((x) => x.trim().slice(0, len))
    .filter((x) => x.length >= 2)
    .slice(0, max);

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

export async function setSignalStatus(slug: string, signalId: string, status: string, note?: string): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(signalId) || !isSignalStatus(status)) return { error: "That signal can't be changed." };
  const { error } = await (await createClient()).rpc("set_signal_status", { signal: signalId, status_in: status, note_in: note?.slice(0, 300) ?? null });
  if (error) return { error: said(error, "We couldn't change the signal.") };
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Tenders and market mentions (intelligence step 2)
// ---------------------------------------------------------------------------

const MATCH_STATUSES = new Set(["new", "saved", "dismissed"]);

export async function setTenderStatus(slug: string, tenderId: string, status: string): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(tenderId) || !MATCH_STATUSES.has(status)) return { error: "That tender can't be changed." };
  const { error } = await (await createClient()).rpc("set_tender_status", { ws: r.ws.id, tender: tenderId, new_status: status });
  if (error) return { error: said(error, "We couldn't change the tender.") };
  refresh();
  return { ok: true };
}

export async function setMarketMentionStatus(slug: string, mentionId: string, status: string): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(mentionId) || !MATCH_STATUSES.has(status)) return { error: "That post can't be changed." };
  const { error } = await (await createClient()).rpc("set_market_mention_status", { mention: mentionId, new_status: status });
  if (error) return { error: said(error, "We couldn't change the post.") };
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

async function updateOpportunity(slug: string, id: string, args: { status_in?: string; assignee_in?: string; notes_in?: string; clear_assignee?: boolean }, refreshPage = true): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(id)) return { error: "Opportunity not found." };
  const { error } = await (await createClient()).rpc("update_opportunity", { opp: id, ...args });
  if (error) return { error: said(error, "We couldn't save the opportunity.") };
  if (refreshPage) refresh();
  return { ok: true };
}

export async function setOpportunityStatus(slug: string, id: string, status: string): Promise<SaveResult> {
  if (!isOpportunityStatus(status)) return { error: "Unknown status." };
  return updateOpportunity(slug, id, { status_in: status });
}

/** Assigns to someone on the team, or nobody (an empty id). */
export async function assignOpportunity(slug: string, id: string, userId: string): Promise<SaveResult> {
  if (userId && !isUuid(userId)) return { error: "Assign it to someone on the team." };
  return updateOpportunity(slug, id, userId ? { assignee_in: userId } : { clear_assignee: true });
}

/** Autosaved notes (the page isn't reloaded for each save). */
export async function saveOpportunityNotes(slug: string, id: string, notes: string): Promise<SaveResult> {
  if (notes.length > 4000) return { error: "Notes are at most 4,000 characters." };
  return updateOpportunity(slug, id, { notes_in: notes }, false);
}

/** "Create outreach task": a task for the team. It never sends anything. */
export async function createOpportunityTask(_: FormState, fd: FormData): Promise<FormState> {
  const r = await workspace(String(fd.get("slug") ?? ""));
  if (!r.ws) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  const contact = String(fd.get("contact") ?? "");
  const assignee = String(fd.get("assignee") ?? "");
  const title = String(fd.get("title") ?? "").trim().slice(0, 200);
  if (!isUuid(id)) return { error: "Opportunity not found." };
  if (title.length < 2) return { error: "Say what the task is." };
  const { error } = await (await createClient()).rpc("create_opportunity_task", {
    opp: id,
    title_in: title,
    contact_in: isUuid(contact) ? contact : null,
    assignee_in: isUuid(assignee) ? assignee : null,
  });
  if (error) return { error: said(error, "We couldn't create the task.") };
  refresh();
  return { ok: "Task created. Nothing was sent." };
}

export async function setOpportunityTaskDone(slug: string, taskId: string, done: boolean): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(taskId)) return { error: "Task not found." };
  const { error } = await (await createClient()).rpc("set_opportunity_task_done", { task: taskId, done });
  if (error) return { error: said(error, "We couldn't update the task.") };
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Offers (Settings › Business profile)
// ---------------------------------------------------------------------------

export type OfferFields = { name: string; problems: string; industries: string; signals: string; buyer_titles: string; price_band: string };

/** Autosaves one field of an offer. */
export async function saveOfferField(slug: string, id: string, field: keyof OfferFields, value: string): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(id)) return { error: "Offer not found." };
  let patch: Record<string, unknown>;
  if (field === "name") {
    const name = value.trim().slice(0, 80);
    if (!name) return { error: "Give the offer a name." };
    patch = { name };
  } else if (field === "problems") patch = { problems: list(value, 10) };
  else if (field === "industries") patch = { industries: list(value, 20, 80) };
  else if (field === "signals") patch = { signals: list(value, 20, 80) };
  else if (field === "buyer_titles") patch = { buyer_titles: list(value, 10, 80) };
  else if (field === "price_band") patch = { price_band: value.replace(/\s+/g, " ").trim().slice(0, 60) || null };
  else return { error: "Unknown field." };
  const { data, error } = await (await createClient()).from("workspace_offers").update(patch).eq("id", id).eq("workspace_id", r.ws.id).select("id");
  if (error || !data?.length) return { error: "We couldn't save the offer." };
  return { ok: true };
}

export async function addOffer(slug: string): Promise<{ id: string } | { error: string }> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { count } = await supabase.from("workspace_offers").select("id", { count: "exact", head: true }).eq("workspace_id", r.ws.id);
  if ((count ?? 0) >= 30) return { error: "At most 30 offers." };
  const { data, error } = await supabase.from("workspace_offers").insert({ workspace_id: r.ws.id, name: "New offer", position: count ?? 0, origin: "manual" }).select("id").single();
  if (error || !data) return { error: "We couldn't add the offer." };
  refresh();
  return { id: data.id as string };
}

export async function deleteOffer(slug: string, id: string): Promise<SaveResult & { undo?: string }> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(id)) return { error: "Offer not found." };
  // To the Trash for 30 days (migration 20261226510000); `undo` is for the toast's Undo.
  const item = await trashOne(await createClient(), r.ws.id, "offer", id);
  if (!item) return { error: "We couldn't remove the offer." };
  refresh();
  return { ok: true, undo: item };
}

/** Adds offers from the business profile's "What you sell" and the intent keywords, skipping names already there. */
export async function importOffers(_: FormState, fd: FormData): Promise<FormState> {
  const r = await workspace(String(fd.get("slug") ?? ""));
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const [profile, settings, existing] = await Promise.all([
    supabase.from("business_profiles").select("offerings").eq("workspace_id", r.ws.id).maybeSingle(),
    supabase.from("intent_settings").select("keywords").eq("workspace_id", r.ws.id).maybeSingle(),
    supabase.from("workspace_offers").select("name").eq("workspace_id", r.ws.id),
  ]);
  const have = new Set((existing.data ?? []).map((o) => String(o.name).toLowerCase()));
  const drafts = offersFromProfile(profile.data?.offerings as string | null, (settings.data?.keywords as string[] | null) ?? []).filter((d) => !have.has(d.name.toLowerCase()));
  if (!drafts.length) return { error: have.size ? "Every offer in your profile is already here." : "Fill in \"What you sell\" above first." };
  const { error } = await supabase.from("workspace_offers").insert(
    drafts.map((d, i) => ({ workspace_id: r.ws.id, name: d.name.slice(0, 80), problems: d.problems, origin: d.origin, position: have.size + i })),
  );
  if (error) return { error: "We couldn't add the offers." };
  refresh();
  return { ok: `Added ${drafts.length} offer${drafts.length === 1 ? "" : "s"}.` };
}

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

export async function saveTopic(_: FormState, fd: FormData): Promise<FormState> {
  const r = await workspace(String(fd.get("slug") ?? ""));
  if (!r.ws) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  const parent = String(fd.get("parent") ?? "");
  const kind = String(fd.get("kind") ?? "");
  if (!isTopicKind(kind)) return { error: "Pick what kind of topic it is." };
  const { error } = await (await createClient()).rpc("save_intent_topic", {
    ws: r.ws.id,
    topic: isUuid(id) ? id : null,
    parent: isUuid(parent) ? parent : null,
    kind_in: kind,
    name_in: String(fd.get("name") ?? ""),
    description_in: String(fd.get("description") ?? "").slice(0, 300),
    keywords_in: list(fd.get("keywords"), 40, 60),
  });
  if (error) return { error: said(error, "We couldn't save the topic.") };
  refresh();
  return { ok: "Saved. Signals are matched again on the next refresh." };
}

export async function archiveTopic(slug: string, id: string, archive = true): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  if (!isUuid(id)) return { error: "Topic not found." };
  const { error } = await (await createClient()).rpc("archive_intent_topic", { topic: id, archive });
  if (error) return { error: said(error, "We couldn't archive the topic.") };
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Scoring settings (Owner and Admins)
// ---------------------------------------------------------------------------

const KIND_KEY = /^[a-z_]{1,40}$/;

export async function saveIntelligenceSettings(_: FormState, fd: FormData): Promise<FormState> {
  const r = await workspace(String(fd.get("slug") ?? ""));
  if (!r.ws) return { error: r.error };
  const num = (k: string) => {
    const v = String(fd.get(k) ?? "").trim();
    return v === "" ? null : Number(v);
  };
  const weights: Record<string, number> = {};
  for (const k of ["fit", "intent", "signal", "timing"]) {
    const v = num(`w_${k}`);
    if (v === null) continue;
    if (!Number.isFinite(v)) return { error: "Weights must be numbers." };
    weights[k] = Math.round(v);
  }
  const profiles: Record<string, number[]> = {};
  for (const [key, value] of fd.entries()) {
    const m = /^decay_([a-z_]+)_(\d)$/.exec(key);
    if (!m || !KIND_KEY.test(m[1]!)) continue;
    const v = String(value).trim();
    if (v === "") continue;
    (profiles[m[1]!] ??= [])[Number(m[2])] = Number(v);
  }
  const cleaned = cleanProfiles(Object.fromEntries(Object.entries(profiles).filter(([, v]) => v.filter((x) => x !== undefined).length === 6)));
  if (Object.keys(cleaned).length !== Object.keys(profiles).length) return { error: "Each decay profile needs six percentages from 100 down to 0 that never rise." };
  const bands: Record<string, number> = {};
  for (const k of ["very_high", "high", "medium", "low"]) {
    const v = num(`band_${k}`);
    if (v !== null) bands[k] = Math.round(v);
  }
  const { error } = await (await createClient()).rpc("save_intelligence_settings", {
    ws: r.ws.id,
    score_weights_in: weights,
    decay_in: cleaned,
    bands_in: bands,
    opportunity_ai_in: fd.get("opportunity_ai") === "on",
  });
  if (error) return { error: said(error, "We couldn't save the scoring settings.") };
  refresh();
  return { ok: "Saved. Every company is scored again on the next refresh." };
}

// ---------------------------------------------------------------------------
// Refresh now
// ---------------------------------------------------------------------------

/** Topics, the four scores and opportunities now, in the background (the rescore job). */
export async function refreshIntelligence(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await workspace(String(fd.get("slug") ?? ""));
  if (!r.ws) return { error: r.error };
  const company = String(fd.get("company") ?? "");
  const { data, error } = await (await createClient()).rpc("enqueue_job", {
    ws: r.ws.id,
    kind: "rescore_companies",
    payload: isUuid(company) ? { company_ids: [company] } : {},
  });
  if (error || !data) return { error: "We couldn't start the refresh." };
  return { requestId: String(data), ok: "Refreshing…" };
}

/**
 * Leads › Scoring › Monitoring and alerts: what the scheduled checks watch, how often, which alerts fire
 * and how strong they must be, and the keywords. Owner and Admins (the database refuses anyone else).
 */
export async function saveMonitoringRules(slug: string, monitor: unknown, alertRules: unknown, keywords: string[]): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  const m = monitorToStore(cleanMonitor(monitor));
  const a = alertRulesToStore(cleanAlertRules(alertRules));
  const kw = (Array.isArray(keywords) ? keywords : []).filter((k): k is string => typeof k === "string").map((k) => k.trim().slice(0, 60)).filter(Boolean).slice(0, 30);
  const { error } = await (await createClient()).rpc("save_monitoring_rules", { ws: r.ws.id, monitor_in: m, alert_rules_in: a, keywords_in: kw });
  if (error) return { error: error.code === "42501" ? "Only the Owner and Admins can change monitoring rules." : error.code === "22023" ? error.message : "We couldn't save the rules." };
  return { ok: true };
}

/**
 * Leads › Scoring › Monitoring and alerts: the team's Google Alerts RSS feeds (1.1.02). Only Google
 * Alerts feed links are kept; the database refuses anything else and anyone but the Owner and Admins.
 */
export async function saveAlertFeeds(slug: string, feeds: string[]): Promise<SaveResult> {
  const r = await workspace(slug);
  if (!r.ws) return { error: r.error };
  const { feeds: clean } = cleanAlertFeeds(Array.isArray(feeds) ? feeds.filter((f): f is string => typeof f === "string").slice(0, 50) : []);
  const { error } = await (await createClient()).rpc("save_alert_feeds", { ws: r.ws.id, feeds_in: clean });
  if (error) return { error: error.code === "42501" ? "Only the Owner and Admins can change the feeds." : error.code === "22023" ? error.message : "We couldn't save the feeds." };
  return { ok: true };
}
