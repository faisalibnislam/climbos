import { formatReasons, parseReasons } from "@climbos/leads/intent";
import "server-only";
import { audienceCountOf, audienceJson, checklistRecipe, currentOffer, planItemFacts, planItemPlaybook, recipeFor, type AdsOverview, type ConnectionProvider, type FeedbackItem, type FeedbackQuery, type LandingPageSummary, type DealSummary, type PlanContext, type PlanData, type PlanFacts, type Recipe } from "@climbos/runs";
import { fillPlan } from "@climbos/runs/ai";
import type { AdvisorModule } from "@climbos/plan/advisor";
import { aiAccess, runAi } from "@/lib/ai";
import { providerFailed } from "@/lib/ai-features";
import type { createClient } from "@/lib/supabase/server";
import { moneyPlanData, pagesPlanData } from "@/lib/runs-pages";
import { loadProfileTargets } from "@/lib/business-profile-targets";

// "Make it happen" on the web: the workspace facts and read-only lookups the
// planner works from (with the member's own session, so row-level security
// applies), and the planner's AI call through runAi (credits, caps, refunds).

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type RecRow = {
  id: string;
  title: string;
  why: string;
  steps: string[];
  module: string;
  playbook_key: string | null;
  status: string;
  /** Ask climbOS: the question it answers. Empty for a growth plan item's row. */
  question_id: string | null;
  /** A growth plan item's row (Make it happen on the plan; migration 20261224100000_plan_item_runs.sql). */
  plan_item_id?: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRecipe = Recipe<any>;

/** The recipe for a recommendation: its playbook's, or a checklist of its own steps. */
export function recipeForRec(rec: Pick<RecRow, "playbook_key" | "title" | "steps" | "module">): { key: string; recipe: AnyRecipe } {
  const own = recipeFor(rec.playbook_key);
  if (own && rec.playbook_key) return { key: rec.playbook_key, recipe: own };
  return { key: "custom", recipe: checklistRecipe({ key: "custom", title: rec.title, steps: rec.steps, module: (rec.module as AdvisorModule) ?? "plan" }) };
}

/** The advisor_recommendations columns a run reads (plan_item_id: a growth plan item's row). */
export const REC_COLUMNS = "id, title, why, steps, module, playbook_key, status, question_id, plan_item_id";
const PLAN_ITEM_FACT_COLUMNS = "id, key, title, steps, evidence";

/**
 * The recommendation row behind Make it happen on a growth plan item: made (or updated) by plan_item_recommendation()
 * with the playbook packages/runs/src/plan-items.ts maps the item to. An error message when it can't.
 */
export async function planItemRecommendation(supabase: Supabase, workspaceId: string, itemId: string): Promise<{ rec: RecRow } | { error: string }> {
  const { data: item } = await supabase.from("plan_items").select("id, key").eq("workspace_id", workspaceId).eq("id", itemId).maybeSingle();
  if (!item) return { error: "That plan item isn't here any more. Check your website again for a fresh plan." };
  const { playbook } = planItemPlaybook(String(item.key));
  const { data: id, error } = await supabase.rpc("plan_item_recommendation", { item: item.id, key_in: playbook });
  if (error || !id) return { error: error?.message?.includes("Only people") ? error.message : "climbOS couldn't plan this item right now. Please try again." };
  const { data: rec } = await supabase.from("advisor_recommendations").select(REC_COLUMNS).eq("workspace_id", workspaceId).eq("id", String(id)).maybeSingle();
  return rec ? { rec: rec as unknown as RecRow } : { error: "climbOS couldn't plan this item right now. Please try again." };
}

const CONNECTIONS: Record<string, ConnectionProvider> = {
  gmail: "gmail",
  outlook: "outlook",
  shopify: "shopify",
  google: "search_console",
  woocommerce: "woocommerce",
  stripe: "stripe",
  // Content, ads and insights playbooks.
  livoform: "livoform",
  meta_ads: "meta_ads",
  google_ads: "google_ads",
  social_linkedin: "social_linkedin",
  social_x: "social_x",
  social_facebook: "social_facebook",
  social_instagram: "social_instagram",
  social_threads: "social_threads",
  social_bluesky: "social_bluesky",
};

export async function loadPlanFacts(supabase: Supabase, ws: { id: string; name: string; slug: string }, rec: RecRow | null): Promise<PlanFacts> {
  const [{ data: profile }, targets, { data: conns }, access, { data: question }, { data: audit }, companies, contacts, deals] = await Promise.all([
    supabase.from("business_profiles").select("website_url, business_model, offerings, customers, locations, goal, sender_name, postal_address").eq("workspace_id", ws.id).maybeSingle(),
    // Who buys, from the business profile (older lead targets where it's empty): the playbooks' kinds and places.
    loadProfileTargets(supabase, ws.id),
    supabase.from("connections").select("provider, status").eq("workspace_id", ws.id).in("provider", Object.keys(CONNECTIONS)),
    aiAccess(supabase, ws.id),
    rec?.question_id ? supabase.from("advisor_questions").select("question").eq("id", rec.question_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("site_audits").select("id, url, finished_at, stats, issues, pagespeed").eq("workspace_id", ws.id).eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("companies").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).is("removed_at", null),
    supabase.from("contacts").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).not("email", "is", null),
    supabase.from("deals").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).in("stage", ["lead", "qualified", "booked"]),
  ]);
  const [feedback, landingPages, planItem] = await Promise.all([
    supabase.from("feedback").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id),
    supabase.from("landing_pages").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id),
    rec?.plan_item_id ? supabase.from("plan_items").select(PLAN_ITEM_FACT_COLUMNS).eq("workspace_id", ws.id).eq("id", rec.plan_item_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const { data: items } = audit ? await supabase.from("plan_items").select("title, why").eq("audit_id", audit.id).in("status", ["suggested", "accepted"]).order("rank").limit(5) : { data: [] };
  const connections: PlanFacts["connections"] = {};
  for (const c of conns ?? []) {
    const p = CONNECTIONS[String(c.provider)];
    if (!p) continue;
    if (c.status === "connected") connections[p] = "connected";
    else if (c.status !== "revoked" && !connections[p]) connections[p] = "error";
  }
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  return {
    workspace: { id: ws.id, name: ws.name, slug: ws.slug },
    profile: {
      website: (profile?.website_url as string | null) ?? null,
      businessModel: (profile?.business_model as string | null) ?? null,
      offerings: (profile?.offerings as string | null) ?? null,
      customers: (profile?.customers as string | null) ?? null,
      locations: list(profile?.locations),
      goal: (profile?.goal as string | null) ?? null,
      name: (profile?.sender_name as string | null) ?? null,
      address: (profile?.postal_address as string | null) ?? null,
    },
    audit: planAudit(audit),
    leadTargets: { categories: targets.find.industries, locations: targets.find.places },
    connections,
    ownAiKey: access.kind === "own",
    recommendation: rec ? { title: rec.title, why: rec.why, steps: rec.steps, question: (question?.question as string | null) ?? null } : null,
    auditItems: (items ?? []).map((i) => ({ title: String(i.title), why: String(i.why) })),
    planItem: planItem.data ? planItemFacts(planItem.data as { id: string; key: string; title: string; steps: unknown; evidence: unknown }) : null,
    counts: { companies: companies.count ?? 0, contactsWithEmail: contacts.count ?? 0, openDeals: deals.count ?? 0, feedback: feedback.count ?? 0, landingPages: landingPages.count ?? 0 },
  };
}

/** The latest audit in numbers, for the plan's preview lines. */
function planAudit(a: { url?: unknown; finished_at?: unknown; stats?: unknown; issues?: unknown; pagespeed?: unknown } | null): PlanFacts["audit"] {
  if (!a || typeof a.finished_at !== "string") return null;
  const stats = (a.stats ?? {}) as { pagesCrawled?: number };
  const speed = (a.pagespeed ?? null) as { performance?: number | null; lcpMs?: number | null } | null;
  return {
    url: String(a.url ?? ""),
    finishedAt: a.finished_at,
    pagesCrawled: Number(stats.pagesCrawled) || 0,
    issues: (Array.isArray(a.issues) ? a.issues : []).slice(0, 60).map((i: { code?: unknown; count?: unknown; pages?: unknown }) => ({ code: String(i.code ?? ""), count: Number(i.count) || 0, pages: Array.isArray(i.pages) ? i.pages.length : 0 })),
    mobile: speed ? { performance: speed.performance ?? null, lcpMs: speed.lcpMs ?? null } : null,
  };
}

type DealJoin = {
  id: string;
  title: string;
  stage: DealSummary["stage"];
  company_id: string | null;
  contact_id: string | null;
  updated_at: string;
  expected_close_on: string | null;
  companies: { name: string } | null;
  contacts: { full_name: string | null; email: string | null } | null;
};

const DEAL_COLUMNS = "id, title, stage, company_id, contact_id, updated_at, expected_close_on, companies(name), contacts(full_name, email)";
const toDeal = (d: DealJoin, now: number): DealSummary => ({
  id: d.id,
  title: d.title,
  stage: d.stage,
  companyId: d.company_id,
  companyName: d.companies?.name ?? null,
  contactId: d.contact_id,
  contactName: d.contacts?.full_name ?? null,
  email: d.contacts?.email ?? null,
  idleDays: Math.max(0, Math.floor((now - Date.parse(d.updated_at)) / 86_400_000)),
  closeOn: d.expected_close_on,
});

export function planData(supabase: Supabase, workspaceId: string, now = Date.now()): PlanData {
  return {
    pages: pagesPlanData(supabase, workspaceId),
    money: moneyPlanData(supabase, workspaceId),
    ...contentPlanData(supabase, workspaceId, now),
    async journeyAudience(spec) {
      const { data, error } = await supabase.rpc("journey_audience_count", { ws: workspaceId, spec: audienceJson(spec) });
      if (error) throw new Error("climbOS couldn't count who this journey reaches.");
      return audienceCountOf(data);
    },
    async stalledDeals(idleDays, limit) {
      const before = new Date(now - idleDays * 86_400_000).toISOString();
      const { data } = await supabase.from("deals").select(DEAL_COLUMNS).eq("workspace_id", workspaceId).in("stage", ["lead", "qualified", "booked"]).lt("updated_at", before).order("updated_at").limit(limit);
      return ((data ?? []) as unknown as DealJoin[]).map((d) => toDeal(d, now));
    },
    async clients(limit) {
      const { data } = await supabase.from("deals").select(DEAL_COLUMNS).eq("workspace_id", workspaceId).eq("stage", "won").order("closed_at", { ascending: false, nullsFirst: false }).limit(limit);
      return ((data ?? []) as unknown as DealJoin[]).map((d) => toDeal(d, now));
    },
    async prospects(limit) {
      // Fit x intent first (intent_priority, 20261201000000_intent_signals.sql), then fit.
      const { data: rows } = await supabase
        .from("companies")
        .select("id, name, website, fit_score, enriched_at, intent_score, intent_reasons")
        .eq("workspace_id", workspaceId)
        .is("removed_at", null)
        .order("intent_priority", { ascending: false })
        .order("fit_score", { ascending: false, nullsFirst: false })
        .limit(limit);
      const now = new Date();
      const ids = (rows ?? []).map((r) => r.id as string);
      if (!ids.length) return [];
      const [{ data: deals }, { data: people }] = await Promise.all([
        supabase.from("deals").select("company_id, stage").eq("workspace_id", workspaceId).in("company_id", ids),
        supabase.from("contacts").select("company_id").eq("workspace_id", workspaceId).eq("kind", "business").in("company_id", ids).not("email", "is", null).is("unsubscribed_at", null).neq("email_status", "invalid"),
      ]);
      const rank: Record<string, number> = { won: 5, booked: 4, qualified: 3, lead: 2, lost: 1 };
      const stage = new Map<string, DealSummary["stage"]>();
      for (const d of deals ?? []) {
        const cur = stage.get(d.company_id as string);
        if (!cur || (rank[d.stage as string] ?? 0) > (rank[cur] ?? 0)) stage.set(d.company_id as string, d.stage as DealSummary["stage"]);
      }
      const withEmail = new Map<string, number>();
      for (const p of people ?? []) withEmail.set(p.company_id as string, (withEmail.get(p.company_id as string) ?? 0) + 1);
      return (rows ?? []).map((r) => ({
        companyId: r.id as string,
        name: r.name as string,
        website: (r.website as string | null) ?? null,
        fitScore: (r.fit_score as number | null) ?? null,
        stage: stage.get(r.id as string) ?? null,
        enriched: !!r.enriched_at,
        contactsWithEmail: withEmail.get(r.id as string) ?? 0,
        intentScore: (r.intent_score as number | null) ?? null,
        intentReasons: formatReasons(parseReasons(r.intent_reasons), now) || null,
      }));
    },
  };
}

// ---------------------------------------------------------------------------
// Content, ads, experiments and insights playbooks: read-only lookups
// ---------------------------------------------------------------------------

type FeedbackRow = { id: string; source: string; author: string | null; rating: number | string | null; text: string; created_at: string; sentiment: number | string | null };
const toFeedback = (r: FeedbackRow): FeedbackItem => ({ id: r.id, source: r.source, author: r.author, rating: r.rating === null ? null : Number(r.rating), text: r.text, createdAt: r.created_at, sentiment: r.sentiment === null ? null : Number(r.sentiment) });
// Rating first when there is one, else the stored sentiment (the worker uses the same rule).
const isPositive = (f: FeedbackItem) => (f.rating !== null && f.rating > 0 ? f.rating >= 4 : (f.sentiment ?? 0) >= 0.05);
const isNegative = (f: FeedbackItem) => (f.rating !== null && f.rating > 0 ? f.rating <= 2 : (f.sentiment ?? 0) <= -0.05);

function contentPlanData(supabase: Supabase, workspaceId: string, now: number): Pick<PlanData, "insights" | "ads" | "experiments"> {
  const feedback = async (q: FeedbackQuery): Promise<FeedbackItem[]> => {
    let query = supabase.from("feedback").select("id, source, author, rating, text, created_at, sentiment").eq("workspace_id", workspaceId);
    if (q.ids) query = query.in("id", q.ids);
    if (q.days) query = query.gte("created_at", new Date(now - q.days * 86_400_000).toISOString());
    if (q.kind === "reviews") query = query.eq("source", "review");
    // Positive and negative are filtered here from a wider page, newest first.
    const { data } = await query.order("created_at", { ascending: false }).order("id").limit(q.kind === "positive" || q.kind === "negative" ? Math.min(500, q.limit * 10) : q.limit);
    const rows = ((data ?? []) as FeedbackRow[]).map(toFeedback);
    return (q.kind === "positive" ? rows.filter(isPositive) : q.kind === "negative" ? rows.filter(isNegative) : rows).slice(0, q.limit);
  };
  return {
    insights: {
      feedback,
      async stats() {
        const head = () => supabase.from("feedback").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId);
        const [all, reviews, latest] = await Promise.all([head(), head().eq("source", "review"), supabase.from("feedback").select("created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(1).maybeSingle()]);
        const recent = await feedback({ kind: "all", limit: 500 });
        return { total: all.count ?? 0, reviews: reviews.count ?? 0, positive: recent.filter(isPositive).length, negative: recent.filter(isNegative).length, latest: (latest.data?.created_at as string | undefined) ?? null };
      },
    },
    ads: {
      async overview(): Promise<AdsOverview> {
        const monthStart = new Date(now);
        const month = `${monthStart.getUTCFullYear()}-${String(monthStart.getUTCMonth() + 1).padStart(2, "0")}-01`;
        const since30 = new Date(now - 30 * 86_400_000).toISOString().slice(0, 10);
        const [{ data: accounts }, { data: spend }, { data: cap }, { data: live }] = await Promise.all([
          supabase.from("ad_accounts").select("id, platform, name, currency, spend_synced_at, spend_sync_error").eq("workspace_id", workspaceId).eq("status", "active").order("created_at"),
          supabase.from("ad_account_daily_spend").select("ad_account_id, date, spend_minor").eq("workspace_id", workspaceId).gte("date", since30 < month ? since30 : month).limit(1000),
          supabase.from("ad_spend_caps").select("monthly_cap_minor, currency, spend_unknown_reason").eq("workspace_id", workspaceId).maybeSingle(),
          supabase.from("ad_campaign_drafts").select("currency, daily_budget_minor").eq("workspace_id", workspaceId).eq("status", "live").limit(1000),
        ]);
        const sum = (id: string, from: string) => (spend ?? []).filter((s) => s.ad_account_id === id && String(s.date) >= from).reduce((n, s) => n + Number(s.spend_minor), 0);
        const dailyMinor: Record<string, number> = {};
        for (const l of live ?? []) dailyMinor[String(l.currency)] = (dailyMinor[String(l.currency)] ?? 0) + Number(l.daily_budget_minor);
        return {
          accounts: (accounts ?? []).map((a) => ({ id: String(a.id), platform: a.platform as "meta" | "google", name: String(a.name), currency: String(a.currency), monthSpentMinor: sum(String(a.id), month), last30Minor: sum(String(a.id), since30), syncedAt: (a.spend_synced_at as string | null) ?? null, syncError: (a.spend_sync_error as string | null) ?? null })),
          cap: cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null,
          live: { count: (live ?? []).length, dailyMinor },
          spendUnknown: (cap?.spend_unknown_reason as string | null | undefined) ?? null,
        };
      },
    },
    experiments: {
      async pages(): Promise<LandingPageSummary[]> {
        const since = new Date(now - 30 * 86_400_000).toISOString().slice(0, 10);
        const { data: rows } = await supabase.rpc("landing_pages_overview", { ws: workspaceId, since });
        const list = ((rows ?? []) as { id: string; slug: string; title: string; status: "draft" | "published"; views: number; responses: number }[]).slice(0, 12);
        if (!list.length) return [];
        const { data: docs } = await supabase.from("landing_pages").select("id, data").eq("workspace_id", workspaceId).in("id", list.map((p) => p.id));
        const offers = new Map((docs ?? []).map((d) => [String(d.id), currentOffer(d.data)]));
        return list.map((p) => ({ id: p.id, slug: p.slug, title: p.title, status: p.status, views: Number(p.views) || 0, responses: Number(p.responses) || 0, offer: offers.get(p.id) ?? null })).sort((a, b) => b.views - a.views);
      },
    },
  };
}

export function planContext(supabase: Supabase, facts: PlanFacts): PlanContext {
  return { facts, data: planData(supabase, facts.workspace.id), now: new Date() };
}

/** The planner's model call, as one AI run (1 credit, or free on the workspace's own key). Null when AI isn't available or failed. */
export function aiFiller(supabase: Supabase, workspaceId: string, key: string) {
  return async <P,>(spec: NonNullable<Recipe<P>["planner"]>, defaults: P, ctx: PlanContext): Promise<unknown | null> => {
    const result = await runAi<{ answer: unknown }>({
      supabase,
      workspaceId,
      feature: "playbook_plan",
      target: key.slice(0, 200),
      call: async (model) => {
        const r = await fillPlan(spec, defaults, ctx, model);
        if (r.answer === null) {
          const reason = r.reason ?? "no answer";
          return { ok: false, reason, usage: r.usage, failure: providerFailed(reason) ? "provider_error" : "rejected" };
        }
        return { ok: true, output: { answer: r.answer }, usage: r.usage };
      },
    });
    return result.ok ? result.output.answer : null;
  };
}

/** The ISO time `days` ago (done plan items stay visible this long). */
export const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
