"use server";

import { refresh } from "next/cache";
import { analyseFeedback, summaryPrompt, summaryStats } from "@climbos/insights";
import { buildBrief, explainPlan, howToDo, summariseWithModel, writeNarrative, type Brief, type BriefPoint } from "@climbos/plan/ai";
import type { Plan } from "@climbos/plan";
import { fingerprint, runAi } from "@/lib/ai";
import { providerFailed } from "@/lib/ai-features";
import { ANALYSIS_ROWS } from "@/lib/insights";
import { selectAll } from "@/lib/supabase/paginate";
import { loadBriefInput, toBusinessProfile, toPlanItem, type PlanItemRow } from "@/lib/strategist";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

// Server actions for the AI growth strategist. Every run goes through runAi
// (src/lib/ai.ts): it charges credits (or uses the workspace's own key),
// checks the daily cap and records the run. Nothing here changes the site,
// sends anything or spends money; actions that would still go through Approvals.

const text = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

// profile: the v2 business profile, read first by toBusinessProfile (lib/strategist.ts).
const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal, profile";
const ITEM_COLUMNS = "id, key, module, title, why, steps, evidence, effort, impact, confidence, cost_credits, score, needs_approval";

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

export type PlanExplainOutput = { summary: string | null; items: Record<string, string> };
export type HowToOutput = { steps: string[] };
export type ThemesOutput = { text: string };
export type BriefOutput = { brief: Brief; points: BriefPoint[] };

/** "Explain this plan": friendlier wording for the plan's intro and each item's why. */
export async function explainPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can use AI." };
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
      if (!r.usedAi) {
        const reason = r.rejected.map((x) => `${x.target}: ${x.reasons.join("; ")}`).join(" | ") || "no rewrites passed";
        return { ok: false, reason, usage: r.usage, failure: providerFailed(reason) ? "provider_error" : "rejected" };
      }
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
  if (!ws) return { error: "Only people on the team can use AI." };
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
      if (r.usedAi) return { ok: true, output: { steps: r.steps }, usage: r.usage };
      const reason = r.rejected.map((x) => x.reasons.join("; ")).join(" | ") || "no steps passed";
      return { ok: false, reason, usage: r.usage, failure: providerFailed(reason) ? "provider_error" : "rejected" };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Steps written." };
}

/** Loads the feedback the insights page analyses, newest first. */
async function feedbackRows(supabase: Awaited<ReturnType<typeof createClient>>, workspaceId: string, now: Date) {
  const from = `${new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10)}T00:00:00Z`;
  // Same rows, in the same order, as the insights page (paged past the API's row cap).
  const rows = await selectAll(
    (start, end) =>
      supabase
        .from("feedback")
        .select("id, source, rating, text, created_at")
        .eq("workspace_id", workspaceId)
        .gte("created_at", from)
        .order("created_at", { ascending: false })
        .order("id")
        .range(start, end),
    { max: ANALYSIS_ROWS },
  );
  return { rows, from };
}

/** "Summarise themes" on Customer insights. */
export async function summariseThemesAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can use AI." };
  const supabase = await createClient();
  const now = new Date();
  const { rows, from } = await feedbackRows(supabase, ws.id, now);
  if (!rows.length) return { error: "Add some feedback first." };
  const analysis = analyseFeedback(
    rows.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })),
    { range: { from, to: now.toISOString() } },
  );
  if (!analysis.themes.length) return { error: "There aren't enough repeated themes to summarise yet." };
  const themes = analysis.themes.slice(0, 8);
  const context = { total: analysis.sentiment.count, averageSentiment: analysis.sentiment.average, rising: analysis.rising.slice(0, 3) };
  const prompt = summaryPrompt(themes, context);
  // Only the theme statistics are trusted numbers; quotes are customer words.
  const allowedSource = summaryStats(themes, context);

  const result = await runAi<ThemesOutput>({
    supabase,
    workspaceId: ws.id,
    feature: "insights_themes",
    target: fingerprint(rows.map((r) => r.id)),
    call: async (model) => {
      const r = await summariseWithModel(model, { prompt, allowedSource, maxChars: 900, maxSentences: 5 });
      if (r.text) return { ok: true, output: { text: r.text }, usage: r.usage };
      const reason = r.reasons.join("; ");
      return { ok: false, reason, usage: r.usage, failure: providerFailed(reason) ? "provider_error" : "rejected" };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Summary written." };
}

/** The strategist's weekly brief: code computes the facts and actions; the model writes cited points. */
export async function strategistBriefAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can use AI." };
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
      if (r.points.length) return { ok: true, output: { brief, points: r.points }, usage: r.usage };
      const reason = r.rejected.map((x) => x.reasons.join("; ")).join(" | ") || "no points passed";
      return { ok: false, reason, usage: r.usage, failure: providerFailed(reason) ? "provider_error" : "rejected" };
    },
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Brief written." };
}
