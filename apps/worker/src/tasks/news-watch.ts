// news_watch (daily cron, its own queue; 1.1.02): free news beyond intent_watch's
// company news (packages/leads/src/news-watch.ts has the rules):
//
//   gdelt companies   GDELT for watched companies when intent_watch's news uses a
//                     paid search (without a search key intent_watch already asks
//                     GDELT). The "gdelt" detector in company_intent_checks: each
//                     company at most once a week, by the monitoring rules
//                     (intent_watch_targets), at most GDELT_PER_RUN a run.
//   gdelt topics      GDELT for each workspace's monitored topics (Leads › Scoring ›
//                     Monitoring and alerts), at most TOPICS_PER_WORKSPACE a day; an
//                     article becomes a signal for a company it names (same match rules).
//   google_alerts     the team's Google Alerts RSS feeds (intent_settings.alert_feeds),
//                     read at most every six hours (cached), entries matched to companies.
//
// GDELT is asked at most once every GDELT_GAP_MS (it asks for 5 s) and stops for
// the run at its second refusal. News already recorded from another source is the
// same signal (one dedupe key per article), so nothing is counted twice.

import {
  askGdelt,
  alertArticles,
  cleanAlertFeeds,
  gdeltQueryUrl,
  gdeltUrl,
  GDELT_GAP_MS,
  newsSignals,
  readFeed,
  signalsForCompanies,
  type GdeltArticle,
  type SearchKeys,
  type SignalDraft,
  type WatchedCompany,
} from "@climbos/leads";
import { cleanMonitor } from "@climbos/leads/intel";
type FetchLike = typeof fetch;
import type { Database, Queryable } from "../db";
import { insertSignals, loadIntentContext, markChecked } from "../intent";
import { recordSourceRun, settingOn } from "../intel-sources";
import { loadSearchKeys } from "../platform-keys";
import { workerSourceCache } from "../sources";
import { stopping, type JobContext } from "./context";
import { sourceRunOnly } from "./source-runs";

export const GDELT_PER_WORKSPACE = 20;
export const GDELT_PER_RUN = 60;
export const TOPICS_PER_WORKSPACE = 5;
export const NEWS_STALE = "6 days";
export const NEWS_TIME_BUDGET_MS = 30 * 60_000;
/** Companies an article is matched against, per workspace (no requests: names only). */
export const MATCH_COMPANIES = 20_000;

export type NewsWatchDeps = {
  db: Database;
  fetch?: FetchLike;
  searchKeys?: () => Promise<SearchKeys>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  gapMs?: number;
  timeBudgetMs?: number;
};

type Target = { workspace_id: string; company_id: string; name: string; domain: string | null; city: string | null; postcode: string | null; country: string | null; category: string | null; state: Record<string, unknown> };

async function workspaceCompanies(q: Queryable, ws: string): Promise<WatchedCompany[]> {
  const rows = (
    await q.query<{ id: string; name: string; domain: string | null; city: string | null; postcode: string | null; country: string | null; category: string | null }>(
      `select id, name, domain, city, postcode, country, category from public.companies
       where workspace_id = $1 and char_length(name) >= 3 order by updated_at desc limit $2`,
      [ws, MATCH_COMPANIES],
    )
  ).rows;
  return rows.map((r) => ({ id: r.id, name: r.name, domain: r.domain, city: r.city, postcode: r.postcode, country: r.country, category: r.category, address: null }));
}

export function makeNewsWatch(deps: NewsWatchDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = deps.gapMs ?? GDELT_GAP_MS;
  return async (payload: unknown, ctx: JobContext) => {
    const only = sourceRunOnly(payload);
    const want = (part: "gdelt" | "google_alerts") => !only || only.includes(part);
    const deadline = now() + (deps.timeBudgetMs ?? NEWS_TIME_BUDGET_MS);
    const [gdeltOn, alertsOn] = await deps.db.asService(async (q) => [await settingOn(q, "source_gdelt"), await settingOn(q, "source_google_alerts")]);

    // GDELT, one request at a time at its pace; stops for the run once it refuses twice in a row.
    let next = 0;
    let refused = false;
    const gdeltCache = new Map<string, Promise<GdeltArticle[]>>();
    const gdelt = (url: string) => {
      if (!gdeltCache.has(url))
        gdeltCache.set(
          url,
          (async () => {
            const wait = Math.max(0, next - now());
            if (wait) await sleep(wait);
            next = now() + gap;
            return askGdelt(url, { fetch: deps.fetch, sleep });
          })(),
        );
      return gdeltCache.get(url)!;
    };
    const usage = { requests: 0, items: 0, kept: 0, failures: 0 };

    const contexts = new Map<string, Promise<Awaited<ReturnType<typeof loadIntentContext>>>>();
    const intentOf = (ws: string) => {
      if (!contexts.has(ws)) contexts.set(ws, deps.db.asService((q) => loadIntentContext(q, ws)));
      return contexts.get(ws)!;
    };
    const companiesCache = new Map<string, Promise<WatchedCompany[]>>();
    const companiesOf = (ws: string) => {
      if (!companiesCache.has(ws)) companiesCache.set(ws, deps.db.asService((q) => workspaceCompanies(q, ws)));
      return companiesCache.get(ws)!;
    };
    const save = async (ws: string, byCompany: Map<string, SignalDraft[]>) => {
      const intent = await intentOf(ws);
      let n = 0;
      for (const [company, drafts] of byCompany) n += (await deps.db.asService((q) => insertSignals(q, { workspaceId: ws, companyId: company }, drafts, intent.off))).length;
      return n;
    };

    // 1. GDELT for watched companies, when intent_watch's news goes through a paid search instead.
    if (gdeltOn && want("gdelt")) {
      const keys = deps.searchKeys ? await deps.searchKeys() : await deps.db.asService((q) => loadSearchKeys(q));
      const searchOn = !!(keys.serper || keys.brave || keys.dataforseo);
      let error: string | null = null;
      if (searchOn) {
        ctx.report?.({ stage: "Finding companies due a GDELT news check", percent: 2 });
        const targets = await deps.db.asService(
          async (q) => (await q.query<Target>("select * from public.intent_watch_targets('gdelt', $1, $2, $3::interval)", [GDELT_PER_WORKSPACE, GDELT_PER_RUN, NEWS_STALE])).rows,
        );
        for (const [i, t] of targets.entries()) {
          if (refused || stopping(ctx) || now() > deadline) break;
          ctx.report?.({ stage: "Checking GDELT news", detail: `${t.name}, ${i + 1} of ${targets.length}; GDELT allows one request every 5 seconds`, percent: 2 + (i / Math.max(1, targets.length)) * 48 });
          const where = { workspaceId: t.workspace_id, companyId: t.company_id };
          try {
            usage.requests += 1;
            const articles = await gdelt(gdeltUrl(t.name, { timespan: "1month" }));
            usage.items += articles.length;
            const signals = newsSignals(articles, { ...t, address: null }, { source: "gdelt", now: now() });
            const intent = await intentOf(t.workspace_id);
            await deps.db.asService(async (q) => {
              usage.kept += (await insertSignals(q, where, signals, intent.off)).length;
              await markChecked(q, where, "gdelt", { at: new Date(now()).toISOString() });
            });
          } catch (e) {
            usage.failures += 1;
            error = e instanceof Error ? e.message.slice(0, 200) : "GDELT failed";
            await deps.db.asService((q) => markChecked(q, where, "gdelt", t.state, error));
            if (/slow down/i.test(error)) refused = true;
          }
        }
      }

      // 2. GDELT for each workspace's monitored topics.
      const rules = await deps.db.asService(
        async (q) => (await q.query<{ workspace_id: string; monitor: unknown }>("select workspace_id, monitor from public.intent_settings where monitor ? 'topics' and jsonb_array_length(coalesce(monitor -> 'topics', '[]')) > 0")).rows,
      );
      for (const [wi, r] of rules.entries()) {
        if (refused || stopping(ctx) || now() > deadline) break;
        const ids = cleanMonitor(r.monitor).topics.slice(0, TOPICS_PER_WORKSPACE);
        if (!ids.length) continue;
        const topics = await deps.db.asService(
          async (q) =>
            (await q.query<{ id: string; name: string }>("select id, name from public.intent_topics where id = any($1::uuid[]) and archived_at is null and (workspace_id is null or workspace_id = $2)", [ids, r.workspace_id])).rows,
        );
        const companies = await companiesOf(r.workspace_id);
        for (const topic of topics) {
          if (refused || stopping(ctx) || now() > deadline) break;
          ctx.report?.({ stage: "Reading GDELT news for monitored topics", detail: `${topic.name}; one request every 5 seconds`, percent: 50 + (wi / Math.max(1, rules.length)) * 25 });
          try {
            usage.requests += 1;
            const articles = await gdelt(gdeltQueryUrl(topic.name));
            usage.items += articles.length;
            usage.kept += await save(r.workspace_id, signalsForCompanies(articles, companies, { source: "gdelt", now: now(), extra: { topic: topic.name, topic_id: topic.id } }));
          } catch (e) {
            usage.failures += 1;
            error = e instanceof Error ? e.message.slice(0, 200) : "GDELT failed";
            if (/slow down/i.test(error)) refused = true;
          }
        }
      }
      await deps.db.asService((q) => recordSourceRun(q, { source: "gdelt", ok: !refused, error: refused ? error : null, usage: { ...usage } }));
    }

    // 3. The team's Google Alerts feeds.
    if (alertsOn && want("google_alerts")) {
      const feeds = await deps.db.asService(
        async (q) => (await q.query<{ workspace_id: string; alert_feeds: string[] }>("select workspace_id, alert_feeds from public.intent_settings where cardinality(alert_feeds) > 0")).rows,
      );
      const cache = workerSourceCache(deps.db);
      const a = { requests: 0, items: 0, kept: 0, failures: 0 };
      let lastError: string | null = null;
      const total = feeds.reduce((n, f) => n + f.alert_feeds.length, 0);
      let done = 0;
      for (const f of feeds) {
        if (stopping(ctx) || now() > deadline) break;
        const companies = await companiesOf(f.workspace_id);
        for (const url of cleanAlertFeeds(f.alert_feeds).feeds) {
          done += 1;
          ctx.report?.({ stage: "Reading your Google Alerts feeds", detail: `Feed ${done} of ${total}; each is read at most every six hours`, percent: 75 + (done / Math.max(1, total)) * 25 });
          try {
            a.requests += 1;
            const feed = await readFeed(url, { cache, ...(deps.fetch ? { fetch: deps.fetch } : {}), timeoutMs: 15_000 });
            if (!feed) throw new Error("The feed couldn't be read (check the link in Google Alerts).");
            const articles = alertArticles(feed);
            a.items += articles.length;
            a.kept += await save(f.workspace_id, signalsForCompanies(articles, companies, { source: "google_alerts", now: now(), extra: { alert_feed: feed.title ?? null } }));
          } catch (e) {
            a.failures += 1;
            lastError = e instanceof Error ? e.message.slice(0, 200) : "Feed failed";
          }
        }
      }
      await deps.db.asService((q) => recordSourceRun(q, { source: "google_alerts", ok: a.failures === 0, error: lastError, usage: a }));
    }
    ctx.log.info("news watch done", { ...usage });
  };
}
