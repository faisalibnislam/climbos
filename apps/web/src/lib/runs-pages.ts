import "server-only";
import { summarizeStore, type FeedbackQuote, type LandingPage, type MoneyPlanData, type PagesPlanData, type PuckData, type AuditPageSummary } from "@climbos/runs";
import { appOrigin } from "@/lib/app-url";
import type { createClient } from "@/lib/supabase/server";

// Plan-time lookups for the landing page and money playbooks (packages/runs
// recipes/pages.ts and money.ts), with the member's own session so row-level
// security applies. Read-only.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export function pagesPlanData(supabase: Supabase, workspaceId: string): PagesPlanData {
  return {
    async landing(limit) {
      const { data: pages } = await supabase
        .from("landing_pages")
        .select("id, title, slug, status, data, seo_title, seo_description, updated_at, workspaces(slug)")
        .eq("workspace_id", workspaceId)
        .order("updated_at", { ascending: false })
        .limit(50);
      const ids = (pages ?? []).map((p) => p.id as string);
      if (!ids.length) return [];
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
      const { data: views } = await supabase.from("page_views").select("page_id, views").eq("workspace_id", workspaceId).in("page_id", ids).gt("day", since);
      const total = new Map<string, number>();
      for (const v of views ?? []) total.set(v.page_id as string, (total.get(v.page_id as string) ?? 0) + Number(v.views ?? 0));
      const origin = appOrigin();
      return (pages ?? [])
        .map((p): LandingPage & { views30: number } => {
          const ws = (Array.isArray(p.workspaces) ? p.workspaces[0] : p.workspaces) as { slug?: string } | null | undefined;
          return {
            id: p.id as string,
            title: p.title as string,
            slug: p.slug as string,
            status: p.status as LandingPage["status"],
            data: p.data as PuckData,
            seoTitle: (p.seo_title as string | null) ?? null,
            seoDescription: (p.seo_description as string | null) ?? null,
            updatedAt: new Date(p.updated_at as string).toISOString(),
            publicUrl: `${origin}/p/${ws?.slug ?? ""}/${p.slug as string}`,
            views30: total.get(p.id as string) ?? 0,
          };
        })
        .sort((a, b) => b.views30 - a.views30)
        .slice(0, limit);
    },
    async audit() {
      const { data } = await supabase.from("site_audits").select("url, pages, finished_at").eq("workspace_id", workspaceId).eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle();
      if (!data) return null;
      const pages = (Array.isArray(data.pages) ? data.pages : []) as { url?: string; finalUrl?: string; status?: number; title?: string | null; h1?: string[]; wordCount?: number; noindex?: boolean }[];
      return {
        url: data.url as string,
        at: (data.finished_at as string | null) ?? "",
        pages: pages
          .filter((p) => (p.status ?? 0) >= 200 && (p.status ?? 0) < 400 && !p.noindex && (p.finalUrl || p.url))
          .map((p): AuditPageSummary => ({ url: (p.finalUrl || p.url)!, title: p.title ?? null, h1: p.h1?.[0] ?? null, words: p.wordCount ?? 0 }))
          .slice(0, 30),
      };
    },
    async quotes(limit) {
      const { data } = await supabase
        .from("feedback")
        .select("id, text, author, rating, source, created_at")
        .eq("workspace_id", workspaceId)
        .or("rating.is.null,rating.gte.4")
        .order("created_at", { ascending: false })
        .limit(100);
      return (data ?? [])
        .filter((f) => typeof f.text === "string" && f.text.trim().length >= 20 && f.text.trim().length <= 400)
        .slice(0, limit)
        .map((f): FeedbackQuote => ({ id: f.id as string, text: (f.text as string).trim(), author: (f.author as string | null) ?? null, rating: f.rating === null ? null : Number(f.rating), source: f.source as string, at: String(f.created_at).slice(0, 10) }));
    },
  };
}

export function moneyPlanData(supabase: Supabase, workspaceId: string): MoneyPlanData {
  return {
    async store() {
      const { data: c } = await supabase
        .from("connections")
        .select("provider, settings, account_label, external_id, last_synced_at")
        .eq("workspace_id", workspaceId)
        .in("provider", ["shopify", "woocommerce", "stripe"])
        .eq("status", "connected")
        .order("last_synced_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      if (!c) return null;
      const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
      const { data: facts } = await supabase
        .from("daily_facts")
        .select("metric, value")
        .eq("workspace_id", workspaceId)
        .eq("source", c.provider as string)
        .eq("dimension", "")
        .gt("date", since)
        .in("metric", ["orders", "revenue", "discounts", "shipping"])
        .limit(2000);
      const totals: Record<string, number> = {};
      for (const f of facts ?? []) totals[f.metric as string] = (totals[f.metric as string] ?? 0) + Number(f.value ?? 0);
      return summarizeStore(
        { provider: c.provider as string, settings: c.settings, account_label: (c.account_label as string | null) ?? null, external_id: (c.external_id as string | null) ?? null, last_synced_at: (c.last_synced_at as string | null) ?? null },
        totals,
      );
    },
  };
}
