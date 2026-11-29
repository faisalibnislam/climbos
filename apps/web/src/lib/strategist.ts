import "server-only";
import { analyseFeedback } from "@climbos/insights";
import type { BriefInput, BriefModule } from "@climbos/plan/ai";
import type { BusinessProfile, PlanItem } from "@climbos/plan";
import type { createClient } from "@/lib/supabase/server";

// Loads what the strategist reads: daily facts, the latest plan, experiments,
// feedback and pending approvals. All reads use the signed-in member's own
// session, so row-level security applies.

type Supabase = Awaited<ReturnType<typeof createClient>>;

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Where each module lives under /app/[slug]. */
export const MODULE_LABELS: Record<BriefModule, string> = {
  plan: "Growth plan",
  measure: "Measure",
  money: "Money",
  experiments: "Experiments",
  insights: "Customer insights",
  approvals: "Approvals",
  calendar: "Content calendar",
};

export async function loadBriefInput(supabase: Supabase, workspaceId: string, now = new Date()): Promise<BriefInput> {
  const since = iso(new Date(now.getTime() - 15 * DAY));
  const feedbackSince = new Date(now.getTime() - 90 * DAY).toISOString();
  const [facts, audit, experiments, feedback, approvals] = await Promise.all([
    supabase.from("daily_facts").select("date, metric, dimension, value").eq("workspace_id", workspaceId).gte("date", since).limit(5000),
    supabase.from("site_audits").select("id").eq("workspace_id", workspaceId).eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("experiments").select("id, name, status, started_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(50),
    supabase.from("feedback").select("id, text, rating, created_at, source").eq("workspace_id", workspaceId).gte("created_at", feedbackSince).order("created_at", { ascending: false }).limit(2000),
    supabase.from("approvals").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "pending"),
  ]);
  const items = audit.data
    ? (await supabase.from("plan_items").select("id, title, status, rank").eq("audit_id", audit.data.id).order("rank")).data ?? []
    : [];

  const rows = feedback.data ?? [];
  const weekAgo = now.getTime() - 7 * DAY;
  const analysis = analyseFeedback(rows.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })));
  const recentIds = new Set(rows.filter((r) => Date.parse(r.created_at) >= weekAgo).map((r) => r.id));
  const recent = analysis.items.filter((i) => recentIds.has(i.id));
  const worst = [...analysis.themes].filter((t) => t.sentiment <= -0.05 && t.count >= 2 && t.negative > 0).sort((a, b) => a.sentiment - b.sentiment || b.count - a.count)[0];

  return {
    now,
    dailyFacts: (facts.data ?? []).map((f) => ({ date: f.date as string, metric: f.metric as string, dimension: (f.dimension as string) ?? "", value: Number(f.value) })),
    planItems: items.map((i) => ({ id: i.id as string, title: i.title as string, status: i.status as BriefInput["planItems"][number]["status"], rank: Number(i.rank) })),
    experiments: (experiments.data ?? []).map((e) => ({ id: e.id as string, name: e.name as string, status: e.status as "draft" | "running" | "stopped", startedAt: e.started_at as string | null })),
    feedback: {
      last7Days: recent.length,
      negativeLast7Days: recent.filter((i) => i.label === "negative").length,
      topComplaint: worst ? { label: worst.label, count: worst.count, negative: worst.negative } : null,
    },
    pendingApprovals: approvals.count ?? 0,
  };
}

type ProfileRow = { website_url: string | null; business_model: string | null; offerings: string | null; customers: string | null; locations: string[] | null; channels: string[] | null; goal: string | null };

export function toBusinessProfile(p: ProfileRow | null): BusinessProfile {
  return {
    websiteUrl: p?.website_url ?? null,
    businessModel: (p?.business_model as BusinessProfile["businessModel"]) ?? null,
    offerings: p?.offerings ?? null,
    customers: p?.customers ?? null,
    locations: p?.locations ?? [],
    channels: p?.channels ?? [],
    goal: p?.goal ?? null,
  };
}

export type PlanItemRow = {
  id: string; key: string; module: string; title: string; why: string; steps: string[]; evidence: PlanItem["evidence"];
  effort: PlanItem["effort"]; impact: PlanItem["impact"]; confidence: PlanItem["confidence"]; cost_credits: number; score: number | string; needs_approval: boolean;
};

export function toPlanItem(r: PlanItemRow): PlanItem {
  return {
    key: r.key, module: r.module as PlanItem["module"], title: r.title, why: r.why, steps: r.steps ?? [], evidence: r.evidence ?? [],
    effort: r.effort, impact: r.impact, confidence: r.confidence, costCredits: r.cost_credits, score: Number(r.score), needsApproval: r.needs_approval,
  };
}
