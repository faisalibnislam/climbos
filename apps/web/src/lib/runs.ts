import "server-only";
import { audienceCountOf, audienceJson, checklistRecipe, recipeFor, type ConnectionProvider, type DealSummary, type PlanContext, type PlanData, type PlanFacts, type Recipe } from "@climbos/runs";
import { fillPlan } from "@climbos/runs/ai";
import type { AdvisorModule } from "@climbos/plan/advisor";
import { aiAccess, runAi } from "@/lib/ai";
import { providerFailed } from "@/lib/ai-features";
import type { createClient } from "@/lib/supabase/server";
import { moneyPlanData, pagesPlanData } from "@/lib/runs-pages";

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
  question_id: string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRecipe = Recipe<any>;

/** The recipe for a recommendation: its playbook's, or a checklist of its own steps. */
export function recipeForRec(rec: Pick<RecRow, "playbook_key" | "title" | "steps" | "module">): { key: string; recipe: AnyRecipe } {
  const own = recipeFor(rec.playbook_key);
  if (own && rec.playbook_key) return { key: rec.playbook_key, recipe: own };
  return { key: "custom", recipe: checklistRecipe({ key: "custom", title: rec.title, steps: rec.steps, module: (rec.module as AdvisorModule) ?? "plan" }) };
}

const CONNECTIONS: Record<string, ConnectionProvider> = { gmail: "gmail", outlook: "outlook", shopify: "shopify", google: "search_console", woocommerce: "woocommerce", stripe: "stripe", livoform: "livoform" };

export async function loadPlanFacts(supabase: Supabase, ws: { id: string; name: string; slug: string }, rec: RecRow | null): Promise<PlanFacts> {
  const [{ data: profile }, { data: targets }, { data: conns }, access, { data: question }, { data: audit }, companies, contacts, deals] = await Promise.all([
    supabase.from("business_profiles").select("website_url, business_model, offerings, customers, locations, goal, sender_name, postal_address").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("lead_settings").select("target_categories, target_locations").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("connections").select("provider, status").eq("workspace_id", ws.id).in("provider", Object.keys(CONNECTIONS)),
    aiAccess(supabase, ws.id),
    rec ? supabase.from("advisor_questions").select("question").eq("id", rec.question_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("site_audits").select("id, url, finished_at, stats, issues, pagespeed").eq("workspace_id", ws.id).eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("companies").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id),
    supabase.from("contacts").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).not("email", "is", null),
    supabase.from("deals").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).in("stage", ["lead", "qualified", "booked"]),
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
    leadTargets: { categories: list(targets?.target_categories), locations: list(targets?.target_locations) },
    connections,
    ownAiKey: access.kind === "own",
    recommendation: rec ? { title: rec.title, why: rec.why, steps: rec.steps, question: (question?.question as string | null) ?? null } : null,
    auditItems: (items ?? []).map((i) => ({ title: String(i.title), why: String(i.why) })),
    counts: { companies: companies.count ?? 0, contactsWithEmail: contacts.count ?? 0, openDeals: deals.count ?? 0 },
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
      const { data: rows } = await supabase.from("companies").select("id, name, website, fit_score, enriched_at").eq("workspace_id", workspaceId).order("fit_score", { ascending: false, nullsFirst: false }).limit(limit);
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
      }));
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
