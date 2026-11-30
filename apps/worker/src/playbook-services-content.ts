// RunServices for the content, ads, experiments and insights playbooks, on
// the worker: the same tables and database functions the app uses
// (content_items and request_content_publish, feedback and
// set_feedback_analysis, set_ad_spend_cap and set_my_notification_pref,
// landing_pages and request_page_publish, experiments and
// request_experiment_start). Writes run as the person who started the run, so
// row-level security and every function's own checks apply; reads of the
// run's own workspace use the service role with a workspace filter.

import { analyseFeedback } from "@climbos/insights";
import { currentOffer, questionsIn, SOCIAL_NETWORKS, type AdsOverview, type CopyService, type FeedbackItem, type FeedbackQuery, type LandingPageSummary, type RunServices, type SocialNetwork } from "@climbos/runs";
import type { Database, Queryable } from "./db";
import type { RunIdentity } from "./playbook-services";

type ContentServices = Pick<RunServices, "content" | "insights" | "ads" | "experiments" | "copy">;

/** Feedback the analysis reads: the last 12 months, newest first, like Customer insights (ANALYSIS_ROWS). */
const ANALYSIS_ROWS = 5000;

const NO_AI: CopyService = { write: async () => ({ ok: false, reason: "AI isn't set up for this workspace." }) };

type FeedbackRow = { id: string; source: string; author: string | null; rating: string | number | null; text: string; created_at: Date | string; sentiment: string | number | null };
const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const toItem = (r: FeedbackRow): FeedbackItem => ({ id: r.id, source: r.source, author: r.author, rating: r.rating === null ? null : Number(r.rating), text: r.text, createdAt: iso(r.created_at), sentiment: r.sentiment === null ? null : Number(r.sentiment) });

// Rating first when there is one, else the stored sentiment.
const POSITIVE = "(case when f.rating is not null and f.rating > 0 then f.rating >= 4 else coalesce(f.sentiment, 0) >= 0.05 end)";
const NEGATIVE = "(case when f.rating is not null and f.rating > 0 then f.rating <= 2 else coalesce(f.sentiment, 0) <= -0.05 end)";

export async function feedbackQuery(q: Queryable, ws: string, f: FeedbackQuery): Promise<FeedbackItem[]> {
  const where = ["f.workspace_id = $1"];
  const args: unknown[] = [ws];
  if (f.ids) {
    args.push(f.ids);
    where.push(`f.id = any($${args.length}::uuid[])`);
  }
  if (f.days) {
    args.push(f.days);
    where.push(`f.created_at >= now() - make_interval(days => $${args.length})`);
  }
  if (f.kind === "positive") where.push(POSITIVE);
  if (f.kind === "negative") where.push(NEGATIVE);
  if (f.kind === "reviews") where.push("f.source = 'review'");
  args.push(Math.max(1, Math.min(ANALYSIS_ROWS, f.limit)));
  return (
    await q.query<FeedbackRow>(
      `select f.id, f.source, f.author, f.rating, f.text, f.created_at, f.sentiment from public.feedback f where ${where.join(" and ")} order by f.created_at desc, f.id limit $${args.length}`,
      args,
    )
  ).rows.map(toItem);
}

export async function feedbackStats(q: Queryable, ws: string) {
  const r = (
    await q.query<{ total: number; reviews: number; positive: number; negative: number; latest: Date | null }>(
      `select count(*)::integer as total, count(*) filter (where f.source = 'review')::integer as reviews,
         count(*) filter (where ${POSITIVE})::integer as positive, count(*) filter (where ${NEGATIVE})::integer as negative, max(f.created_at) as latest
       from public.feedback f where f.workspace_id = $1`,
      [ws],
    )
  ).rows[0]!;
  return { total: r.total, reviews: r.reviews, positive: r.positive, negative: r.negative, latest: r.latest ? iso(r.latest) : null };
}

export async function adsOverview(q: Queryable, ws: string): Promise<AdsOverview> {
  const accounts = (
    await q.query<{ id: string; platform: "meta" | "google"; name: string; currency: string; month: string | number; last30: string | number; spend_synced_at: Date | null; spend_sync_error: string | null }>(
      `select a.id, a.platform::text as platform, a.name, a.currency, a.spend_synced_at, a.spend_sync_error,
         coalesce((select sum(s.spend_minor) from public.ad_account_daily_spend s where s.ad_account_id = a.id and s.date >= date_trunc('month', now())::date), 0) as month,
         coalesce((select sum(s.spend_minor) from public.ad_account_daily_spend s where s.ad_account_id = a.id and s.date >= current_date - 30), 0) as last30
       from public.ad_accounts a where a.workspace_id = $1 and a.status = 'active' order by a.created_at`,
      [ws],
    )
  ).rows;
  const cap = (await q.query<{ monthly_cap_minor: string | number; currency: string; spend_unknown_reason: string | null }>("select monthly_cap_minor, currency, spend_unknown_reason from public.ad_spend_caps where workspace_id = $1", [ws])).rows[0];
  const live = (await q.query<{ currency: string; n: number; daily: string | number }>("select currency, count(*)::integer as n, sum(daily_budget_minor) as daily from public.ad_campaign_drafts where workspace_id = $1 and status = 'live' group by currency", [ws])).rows;
  return {
    accounts: accounts.map((a) => ({ id: a.id, platform: a.platform, name: a.name, currency: a.currency, monthSpentMinor: Number(a.month), last30Minor: Number(a.last30), syncedAt: a.spend_synced_at ? iso(a.spend_synced_at) : null, syncError: a.spend_sync_error })),
    cap: cap ? { minor: Number(cap.monthly_cap_minor), currency: cap.currency } : null,
    live: { count: live.reduce((n, l) => n + l.n, 0), dailyMinor: Object.fromEntries(live.map((l) => [l.currency, Number(l.daily)])) },
    spendUnknown: cap?.spend_unknown_reason ?? null,
  };
}

export async function landingPages(q: Queryable, ws: string): Promise<(LandingPageSummary & { data: unknown; seoTitle: string | null; seoDescription: string | null; themeColor: string })[]> {
  const rows = (
    await q.query<{ id: string; slug: string; title: string; status: "draft" | "published"; views: number; responses: number; data: unknown; seo_title: string | null; seo_description: string | null; theme_color: string }>(
      `select p.id, p.slug, p.title, p.status::text as status, p.data, p.seo_title, p.seo_description, p.theme_color,
         coalesce((select sum(v.views) from public.page_views v where v.page_id = p.id and v.day >= current_date - 30), 0)::integer as views,
         (select count(*) from public.page_submissions s where s.page_id = p.id and s.created_at >= now() - interval '30 days')::integer as responses
       from public.landing_pages p where p.workspace_id = $1 order by views desc, p.updated_at desc limit 50`,
      [ws],
    )
  ).rows;
  return rows.map((r) => ({ id: r.id, slug: r.slug, title: r.title, status: r.status, views: r.views, responses: r.responses, offer: currentOffer(r.data), data: r.data, seoTitle: r.seo_title, seoDescription: r.seo_description, themeColor: r.theme_color }));
}

export function contentServices(deps: { db: Database; copy?: CopyService }, run: RunIdentity): ContentServices {
  const { db } = deps;
  const ws = run.workspaceId;
  const asUser = <T>(fn: (q: Queryable) => Promise<T>) => db.asUser(run.userId, fn);
  const asService = <T>(fn: (q: Queryable) => Promise<T>) => db.asService(fn);

  return {
    content: {
      async channels() {
        const rows = (await asService((q) => q.query<{ provider: string; status: string }>("select provider, status::text as status from public.connections where workspace_id = $1 and provider like 'social\\_%'", [ws]))).rows;
        const out = new Map<SocialNetwork, "connected" | "error">();
        for (const r of rows) {
          const n = r.provider.slice(7) as SocialNetwork;
          if (!SOCIAL_NETWORKS.includes(n) || r.status === "revoked") continue;
          if (r.status === "connected") out.set(n, "connected");
          else if (!out.has(n)) out.set(n, "error");
        }
        return [...out.entries()].map(([network, status]) => ({ network, status }));
      },
      timeZone: async () => (await asService((q) => q.query<{ time_zone: string | null }>("select time_zone from public.user_settings where user_id = $1", [run.userId]))).rows[0]?.time_zone ?? null,
      async taken(from, to) {
        const rows = (
          await asService((q) =>
            q.query<{ at: Date }>("select scheduled_at as at from public.content_items where workspace_id = $1 and status in ('idea', 'draft', 'scheduled') and scheduled_at >= $2 and scheduled_at < $3", [ws, from, to]),
          )
        ).rows;
        return rows.map((r) => iso(r.at));
      },
      create: (post) =>
        asUser(async (q) => ({
          id: (
            await q.query<{ id: string }>(
              `insert into public.content_items (workspace_id, title, body, kind, channels, channel_text, status, scheduled_at, created_by)
               values ($1, $2, $3, $4::public.content_kind, $5::text[], $6::jsonb, 'draft', $7, $8) returning id`,
              [ws, post.title.slice(0, 200), post.body.slice(0, 20000), post.kind, post.channels, JSON.stringify(post.channelText), post.scheduledAt, run.userId],
            )
          ).rows[0]!.id,
        })),
      requestPublish: (id) => asUser(async (q) => ({ approvalId: (await q.query<{ id: string }>("select public.request_content_publish($1) as id", [id])).rows[0]!.id })),
    },

    insights: {
      stats: () => asService((q) => feedbackStats(q, ws)),
      feedback: (f) => asService((q) => feedbackQuery(q, ws, f)),
      async analyse(days) {
        const all = await asService((q) => feedbackQuery(q, ws, { kind: "all", limit: ANALYSIS_ROWS, days: 365 }));
        if (!all.length) return { analysed: 0, negative: 0, themes: [], questions: [] };
        const input = all.map((f) => ({ id: f.id, text: f.text, rating: f.rating, createdAt: f.createdAt, source: f.source }));
        // Store the whole year's analysis the way Customer insights does, so its page matches.
        const year = analyseFeedback(input);
        const rows = year.items.map((i) => ({ id: i.id, sentiment: i.sentiment, themes: i.themes }));
        if (rows.length) await asUser((q) => q.query("select public.set_feedback_analysis($1, $2::jsonb)", [ws, JSON.stringify(rows)]));
        const since = Date.now() - days * 86_400_000;
        const recent = input.filter((f) => Date.parse(f.createdAt) >= since);
        const a = analyseFeedback(recent);
        return {
          analysed: recent.length,
          negative: a.sentiment.negative,
          themes: a.themes.map((t) => ({
            key: t.key,
            label: t.label,
            count: t.count,
            negative: t.negative,
            share: t.share,
            sentiment: t.sentiment,
            quotes: [...t.quotes].sort((x, y) => x.sentiment - y.sentiment).map((x) => ({ id: x.id, text: x.text })),
          })),
          questions: questionsIn(recent.map((f) => f.text), 10),
        };
      },
    },

    ads: {
      overview: () => asService((q) => adsOverview(q, ws)),
      setCap: (cap, currency) =>
        asUser(async (q) => {
          const prev = (await q.query<{ minor: string | number; currency: string }>("select monthly_cap_minor as minor, currency from public.ad_spend_caps where workspace_id = $1", [ws])).rows[0];
          await q.query("select public.set_ad_spend_cap($1, $2, $3)", [ws, cap, currency]);
          return { previous: prev ? { minor: Number(prev.minor), currency: prev.currency } : null };
        }),
      async alerts() {
        const r = (await asService((q) => q.query<{ email: boolean; push: boolean }>("select public.notification_wanted($1, 'ads.paused', 'email') as email, public.notification_wanted($1, 'ads.paused', 'push') as push", [run.userId]))).rows[0];
        return { email: !!r?.email, push: !!r?.push };
      },
      setAlerts: (on) =>
        asUser(async (q) => {
          await q.query("select public.set_my_notification_pref('ads', 'email', $1)", [on.email]);
          await q.query("select public.set_my_notification_pref('ads', 'push', $1)", [on.push]);
        }),
    },

    experiments: {
      pages: async () => (await asService((q) => landingPages(q, ws))).map(({ id, slug, title, status, views, responses, offer }) => ({ id, slug, title, status, views, responses, offer })),
      page: async (id) => (await asService((q) => landingPages(q, ws))).find((p) => p.id === id) ?? null,
      pagePrefix: async () => `/p/${(await asService((q) => q.query<{ slug: string }>("select slug from public.workspaces where id = $1", [ws]))).rows[0]?.slug ?? ""}`,
      createPage: (input) =>
        asUser(async (q) => {
          const base = input.slug.slice(0, 56).replace(/-+$/, "") || "offer";
          const taken = new Set((await q.query<{ slug: string }>("select slug from public.landing_pages where workspace_id = $1 and slug like $2", [ws, `${base}%`])).rows.map((r) => r.slug));
          let slug = base;
          for (let n = 2; taken.has(slug) && n < 100; n++) slug = `${base}-${n}`;
          const id = (
            await q.query<{ id: string }>(
              `insert into public.landing_pages (workspace_id, slug, title, data, seo_title, seo_description, theme_color, created_by)
               values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8) returning id`,
              [ws, slug, input.title.slice(0, 120), JSON.stringify(input.data), input.seoTitle?.slice(0, 70) ?? null, input.seoDescription?.slice(0, 200) ?? null, /^#[0-9a-fA-F]{6}$/.test(input.themeColor) ? input.themeColor : "#2f3c29", run.userId],
            )
          ).rows[0]!.id;
          return { id, slug };
        }),
      requestPagePublish: (id) => asUser(async (q) => ({ approvalId: (await q.query<{ id: string }>("select public.request_page_publish($1) as id", [id])).rows[0]!.id })),
      createExperiment: (e) =>
        asUser(async (q) => ({
          id: (
            await q.query<{ id: string }>(
              `insert into public.experiments (workspace_id, name, hypothesis, channel, metric_name, metric_kind, metric_direction, unit_name, variations,
                 baseline_value, mde, daily_units, planned_units_per_variation, planned_days, decision_rule, created_by)
               values ($1, $2, $3, 'website', $4, 'proportion', 'increase', $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13) returning id`,
              [ws, e.name, e.hypothesis, e.metricName, e.unitName, JSON.stringify(e.variations), e.baselineValue, e.mde, e.dailyUnits, e.plannedUnitsPerVariation, e.plannedDays, e.decisionRule, run.userId],
            )
          ).rows[0]!.id,
        })),
      requestStart: (id) => asUser(async (q) => ({ approvalId: (await q.query<{ id: string }>("select public.request_experiment_start($1) as id", [id])).rows[0]!.id })),
    },

    copy: deps.copy ?? NO_AI,
  };
}
