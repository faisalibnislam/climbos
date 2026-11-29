"use server";

import { refresh } from "next/cache";
import { analyseFeedback, summaryPrompt } from "@climbos/insights";
import { buildBrief, explainPlan, howToDo, summariseWithModel, writeNarrative, type Brief, type BriefPoint } from "@climbos/plan/ai";
import type { Plan } from "@climbos/plan";
import { fingerprint, runAi } from "@/lib/ai";
import { isOwnKeyProvider, last4, OWN_KEY_PROVIDERS, verifyAiKey } from "@/lib/ai-features";
import { ANALYSIS_ROWS } from "@/lib/insights";
import { seal } from "@/lib/secrets";
import { loadBriefInput, toBusinessProfile, toPlanItem, type PlanItemRow } from "@/lib/strategist";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

// Server actions for the AI growth strategist. Every run goes through runAi
// (src/lib/ai.ts): it charges credits (or uses the workspace's own key),
// checks the daily cap and records the run. Nothing here changes the site,
// sends anything or spends money; actions that would still go through Approvals.

const text = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal";
const ITEM_COLUMNS = "id, key, module, title, why, steps, evidence, effort, impact, confidence, cost_credits, score, needs_approval";

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

async function owned(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role === "owner" ? ws : null;
}

export type PlanExplainOutput = { summary: string | null; items: Record<string, string> };
export type HowToOutput = { steps: string[] };
export type ThemesOutput = { text: string };
export type BriefOutput = { brief: Brief; points: BriefPoint[] };

/** "Explain this plan": friendlier wording for the plan's intro and each item's why. */
export async function explainPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can use AI." };
  const supabase = await createClient();
  const auditId = text(fd, "audit", 60);
  const [{ data: audit }, { data: profile }] = await Promise.all([
    supabase.from("site_audits").select("id, plan_summary, finished_at").eq("workspace_id", ws.id).eq("id", auditId).eq("status", "done").maybeSingle(),
    supabase.from("business_profiles").select(PROFILE_COLUMNS).eq("workspace_id", ws.id).maybeSingle(),
  ]);
  if (!audit) return { error: "Run an audit first." };
  const { data: rows } = await supabase.from("plan_items").select(ITEM_COLUMNS).eq("audit_id", audit.id).order("rank");
  const items = ((rows ?? []) as PlanItemRow[]).map(toPlanItem);
  if (!items.length) return { error: "This plan has no items to explain." };
  const plan: Plan = { generatedAt: audit.finished_at ?? new Date().toISOString(), summary: audit.plan_summary ?? "", items, notes: [] };
  const businessProfile = toBusinessProfile(profile);

  const result = await runAi<PlanExplainOutput>({
    supabase,
    workspaceId: ws.id,
    feature: "plan_explain",
    target: audit.id,
    call: async (model) => {
      const r = await explainPlan(plan, businessProfile, model);
      if (!r.usedAi) return { ok: false, reason: r.rejected.map((x) => `${x.target}: ${x.reasons.join("; ")}`).join(" | ") || "no rewrites passed", usage: r.usage };
      const accepted = new Set(r.accepted);
      return {
        ok: true,
        usage: r.usage,
        output: {
          summary: accepted.has("summary") ? r.plan.summary : null,
          items: Object.fromEntries(r.plan.items.filter((i) => accepted.has(i.key)).map((i) => [i.key, i.why])),
        },
      };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Plan explained." };
}

/** "How do I do this?" for one plan item. */
export async function howToAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can use AI." };
  const supabase = await createClient();
  const [{ data: row }, { data: profile }] = await Promise.all([
    supabase.from("plan_items").select(ITEM_COLUMNS).eq("workspace_id", ws.id).eq("id", text(fd, "item", 60)).maybeSingle(),
    supabase.from("business_profiles").select(PROFILE_COLUMNS).eq("workspace_id", ws.id).maybeSingle(),
  ]);
  if (!row) return { error: "That plan item wasn't found." };
  const item = toPlanItem(row as PlanItemRow);
  const businessProfile = toBusinessProfile(profile);

  const result = await runAi<HowToOutput>({
    supabase,
    workspaceId: ws.id,
    feature: "plan_howto",
    target: (row as PlanItemRow).id,
    call: async (model) => {
      const r = await howToDo(item, businessProfile, model);
      return r.usedAi ? { ok: true, output: { steps: r.steps }, usage: r.usage } : { ok: false, reason: r.rejected.map((x) => x.reasons.join("; ")).join(" | ") || "no steps passed", usage: r.usage };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Steps written." };
}

/** Loads the feedback the insights page analyses, newest first. */
async function feedbackRows(supabase: Awaited<ReturnType<typeof createClient>>, workspaceId: string, now: Date) {
  const from = `${new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10)}T00:00:00Z`;
  const { data } = await supabase
    .from("feedback")
    .select("id, source, rating, text, created_at")
    .eq("workspace_id", workspaceId)
    .gte("created_at", from)
    .order("created_at", { ascending: false })
    .limit(ANALYSIS_ROWS);
  return { rows: data ?? [], from };
}

/** "Summarise themes" on Customer insights. */
export async function summariseThemesAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can use AI." };
  const supabase = await createClient();
  const now = new Date();
  const { rows, from } = await feedbackRows(supabase, ws.id, now);
  if (!rows.length) return { error: "Add some feedback first." };
  const analysis = analyseFeedback(
    rows.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })),
    { range: { from, to: now.toISOString() } },
  );
  if (!analysis.themes.length) return { error: "There aren't enough repeated themes to summarise yet." };
  const prompt = summaryPrompt(analysis.themes.slice(0, 8), { total: analysis.sentiment.count, averageSentiment: analysis.sentiment.average, rising: analysis.rising.slice(0, 3) });

  const result = await runAi<ThemesOutput>({
    supabase,
    workspaceId: ws.id,
    feature: "insights_themes",
    target: fingerprint(rows.map((r) => r.id)),
    call: async (model) => {
      const r = await summariseWithModel(model, { prompt, maxChars: 900, maxSentences: 5 });
      return r.text ? { ok: true, output: { text: r.text }, usage: r.usage } : { ok: false, reason: r.reasons.join("; "), usage: r.usage };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Summary written." };
}

/** The strategist's weekly brief: code computes the facts and actions; the model writes cited points. */
export async function strategistBriefAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can use AI." };
  const supabase = await createClient();
  const [input, { data: profile }] = await Promise.all([
    loadBriefInput(supabase, ws.id),
    supabase.from("business_profiles").select(PROFILE_COLUMNS).eq("workspace_id", ws.id).maybeSingle(),
  ]);
  const brief = buildBrief(input);
  if (!brief.facts.length) return { error: "There are no numbers to write about yet. Connect a source or run an audit first." };
  const business = [profile?.offerings, profile?.customers].filter(Boolean).join(" for ") || null;

  const result = await runAi<BriefOutput>({
    supabase,
    workspaceId: ws.id,
    feature: "strategist_brief",
    target: brief.weekOf,
    call: async (model) => {
      const r = await writeNarrative(brief, { business, goal: profile?.goal ?? null }, model);
      return r.points.length ? { ok: true, output: { brief, points: r.points }, usage: r.usage } : { ok: false, reason: r.rejected.map((x) => x.reasons.join("; ")).join(" | ") || "no points passed", usage: r.usage };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Brief written." };
}

// ---------------------------------------------------------------------------
// Settings (owners only)
// ---------------------------------------------------------------------------

/** Saves the workspace's own AI key after checking it with one free request. */
export async function saveAiKeyAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await owned(fd);
  if (!ws) return { error: "Only owners can change AI settings." };
  const provider = text(fd, "provider", 40);
  if (!isOwnKeyProvider(provider)) return { error: "Choose a provider." };
  const key = String(fd.get("key") ?? "").trim();
  const problem = await verifyAiKey(provider, key);
  if (problem) return { error: problem };
  let sealed: string;
  try {
    sealed = seal(key);
  } catch (e) {
    console.error("[ai] seal failed", e instanceof Error ? e.message : e);
    return { error: "Keys can't be stored on this server yet (CONNECTIONS_KEY isn't set)." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_ai_key", { ws: ws.id, provider_in: provider, label: OWN_KEY_PROVIDERS[provider].label, secret: sealed, last4: last4(key) });
  if (error) return { error: error.message };
  refresh();
  return { ok: "Key saved. AI now runs on your own key and uses no credits." };
}

export async function removeAiKeyAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await owned(fd);
  if (!ws) return { error: "Only owners can change AI settings." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_ai_key", { ws: ws.id });
  if (error) return { error: error.message };
  refresh();
  return { ok: "Key removed. AI now uses included credits." };
}

export async function setAiCapAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await owned(fd);
  if (!ws) return { error: "Only owners can change AI settings." };
  const raw = text(fd, "cap", 10);
  const cap = raw === "" ? null : Number(raw);
  if (cap !== null && (!Number.isInteger(cap) || cap < 0 || cap > 100_000)) return { error: "Use a whole number from 0 to 100,000, or leave it empty for the default." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_ai_daily_cap", { ws: ws.id, cap });
  if (error) return { error: error.message };
  refresh();
  return { ok: cap === null ? "Daily limit reset to the default." : `Daily limit set to ${cap.toLocaleString("en-GB")} credits.` };
}
