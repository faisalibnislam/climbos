// Desktop twin of ai-actions.ts (docs/stage4-conversion.md, "Actions").
// Same names, arguments and answers. The window reads what each feature
// needs under row-level security, as the server action does, and the model
// call runs in the engine (lib/ai-run-desktop.ts), which charges credits,
// checks the daily cap and records the run that the pages read back.
import { refresh } from "next/cache";
import { analyseFeedback, summaryPrompt, summaryStats } from "@climbos/insights";
import { buildBrief } from "@climbos/plan/ai";
import type { Plan } from "@climbos/plan";
import { runAiTask } from "@/lib/ai-run-desktop";
import { ANALYSIS_ROWS } from "@/lib/insights";
import { fingerprint } from "@/lib/sha256";
import { selectAll } from "@/lib/supabase/paginate";
import { loadBriefInput, toBusinessProfile, toPlanItem, type PlanItemRow } from "@/lib/strategist";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { BriefOutput, HowToOutput, PlanExplainOutput, ThemesOutput } from "./ai-actions";
import type { FormState } from "./actions";

const text = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

// profile: the v2 business profile, read first by toBusinessProfile (lib/strategist.ts).
const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal, profile";
const ITEM_COLUMNS = "id, key, module, title, why, steps, evidence, effort, impact, confidence, cost_credits, score, needs_approval";

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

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
  const result = await runAiTask<PlanExplainOutput>(ws.id, "plan_explain", { target: audit.id, plan, profile: toBusinessProfile(profile) });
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
  const result = await runAiTask<HowToOutput>(ws.id, "plan_howto", { target: (row as PlanItemRow).id, item: toPlanItem(row as PlanItemRow), profile: toBusinessProfile(profile) });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Steps written." };
}

/** "Summarise themes" on Customer insights: the same rows, analysis and target as the server action. */
export async function summariseThemesAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can use AI." };
  const supabase = await createClient();
  const now = new Date();
  const from = `${new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10)}T00:00:00Z`;
  const rows = await selectAll<{ id: string; source: string; rating: number | null; text: string; created_at: string }>(
    (start, end) =>
      supabase
        .from("feedback")
        .select("id, source, rating, text, created_at")
        .eq("workspace_id", ws.id)
        .gte("created_at", from)
        .order("created_at", { ascending: false })
        .order("id")
        .range(start, end),
    { max: ANALYSIS_ROWS },
  );
  if (!rows.length) return { error: "Add some feedback first." };
  const analysis = analyseFeedback(
    rows.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })),
    { range: { from, to: now.toISOString() } },
  );
  if (!analysis.themes.length) return { error: "There aren't enough repeated themes to summarise yet." };
  const themes = analysis.themes.slice(0, 8);
  const context = { total: analysis.sentiment.count, averageSentiment: analysis.sentiment.average, rising: analysis.rising.slice(0, 3) };
  const result = await runAiTask<ThemesOutput>(ws.id, "insights_themes", {
    target: fingerprint(rows.map((r) => r.id)),
    prompt: summaryPrompt(themes, context),
    // Only the theme statistics are trusted numbers; quotes are customer words.
    allowedSource: summaryStats(themes, context),
    maxChars: 900,
    maxSentences: 5,
  });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Summary written." };
}

/** The strategist's weekly brief: the facts and actions are worked out here; the engine's model writes cited points. */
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
  const result = await runAiTask<BriefOutput>(ws.id, "strategist_brief", { target: brief.weekOf, brief, business, goal: profile?.goal ?? null });
  if (!result.ok) return { error: result.error };
  refresh();
  return { ok: "Brief written." };
}
