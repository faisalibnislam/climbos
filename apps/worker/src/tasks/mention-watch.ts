// mention_watch (daily cron, its own queue): Reddit and LinkedIn through Google
// search (Serper or the other search providers), the owner's step 2 decision
// (docs/intelligence-plan.md). Search-result titles, snippets, links and
// dates only: Reddit's API is never used and LinkedIn pages are never fetched.
//
// For each workspace with a search key set up and the social mentions switch on:
//   1. Topics: people asking for a provider of the workspace's offer terms, or
//      talking about switching from one of its competitors (the growth plan's
//      competitor sites). Kept in market_mentions (one row per post).
//   2. Watched companies (on an open deal, in a list, or warm; the "social"
//      detector in company_intent_checks, each company at most once a week):
//      Reddit posts naming them (complaints called out), their LinkedIn job
//      posts and appointment posts, and appointment news. Company signals.
//
// Budget-aware: every search is metered under purpose "mentions" against the
// workspace's daily cap (lead_settings.mention_searches_daily_cap, default 25)
// inside its monthly web-search cap, and answers are cached for 6 days and
// shared by every workspace, so a repeat search costs nothing. When the day's
// searches run out the workspace stops; the companies it didn't reach are
// still due and come first tomorrow.

import { createWebSearch, SearchBudgetError, type SearchKeys, type SearchResult, type WebSearchService } from "@climbos/leads";
import { cleanMonitor, competitorsToWatch } from "@climbos/leads/intel";
import { companyMentionQueries, companyMentionSignals, marketMentions, topicQueries } from "@climbos/leads/intel-sources";
import type { Database, Queryable } from "../db";
import { insertSignals, loadIntentContext, markChecked } from "../intent";
import { cappedSearchMeter, loadIntelFlags, mentionSearchesLeft, recordSourceRun, workspaceCompetitors } from "../intel-sources";
import { loadSearchKeys } from "../platform-keys";
import { dbSearchCache } from "../search";
import { stopping, type JobContext } from "./context";

export const MENTION_COMPANIES_PER_WORKSPACE = 50;
export const MENTION_STALE = "6 days";

export type MentionWatchDeps = {
  db: Database;
  searchKeys?: () => Promise<SearchKeys>;
  /** The search service for a workspace (default: the shared cache and the capped meter). */
  searchService?: (keys: SearchKeys, workspaceId: string) => WebSearchService;
  socialOn?: () => Promise<boolean>;
  now?: () => number;
};

type Target = { workspace_id: string; company_id: string; name: string; state: Record<string, unknown> };

export async function mentionWorkspaces(q: Queryable): Promise<string[]> {
  return (await q.query<{ id: string }>("select id from public.workspaces where suspended_at is null order by id")).rows.map((r) => r.id);
}

export function makeMentionWatch(deps: MentionWatchDeps) {
  const now = deps.now ?? Date.now;
  return async (_payload: unknown, ctx: JobContext) => {
    const on = deps.socialOn ? await deps.socialOn() : (await deps.db.asService((q) => loadIntelFlags(q))).social;
    const keys = deps.searchKeys ? await deps.searchKeys() : await deps.db.asService((q) => loadSearchKeys(q));
    if (!on || !(keys.serper || keys.brave || keys.dataforseo)) {
      ctx.log.info("mention watch: off (switch off or no search key)");
      ctx.report?.({ stage: "Nothing to do", detail: on ? "No web search key is set." : "Reddit and LinkedIn mentions are switched off." });
      return;
    }
    const cache = dbSearchCache(deps.db);
    const totals = { workspaces: 0, searches_left_at_end: 0, topic_posts: 0, companies: 0, signals: 0, stopped_by_cap: 0 };
    const workspaces = await deps.db.asService((q) => mentionWorkspaces(q));
    for (const [wi, ws] of workspaces.entries()) {
      if (stopping(ctx)) break;
      const share = 100 / Math.max(1, workspaces.length);
      ctx.report?.({ stage: "Searching Reddit and LinkedIn for your topics", detail: `Workspace ${wi + 1} of ${workspaces.length}; each search waits for Google's answer`, percent: wi * share });
      const intent = await deps.db.asService((q) => loadIntentContext(q, ws));
      const wantCompanies = !(intent.off.has("mention") && intent.off.has("hiring") && intent.off.has("leadership"));
      if ((await deps.db.asService((q) => mentionSearchesLeft(q, ws))) < 1) {
        totals.stopped_by_cap += 1;
        continue;
      }
      totals.workspaces += 1;
      const search = deps.searchService ? deps.searchService(keys, ws) : createWebSearch({ keys, cache, meter: cappedSearchMeter(deps.db, ws) });
      let capped = false;
      const web = async (query: string): Promise<SearchResult[] | null> => {
        try {
          return await search.web(query, { purpose: "mentions" });
        } catch (e) {
          if (e instanceof SearchBudgetError) {
            capped = true;
            return null;
          }
          throw e;
        }
      };
      // 1. Topics (third-party intent).
      // The monitoring rules may narrow the competitors watched for switching posts.
      const competitors = await deps.db.asService(async (q) => {
        const monitor = cleanMonitor((await q.query<{ monitor: unknown }>("select monitor from public.intent_settings where workspace_id = $1", [ws])).rows[0]?.monitor);
        return competitorsToWatch(monitor, await workspaceCompetitors(q, ws)).map((c) => c.name);
      });
      for (const tq of topicQueries({ competitors, terms: intent.terms, now: now() })) {
        if (capped || stopping(ctx)) break;
        const results = await web(tq.query).catch((e: unknown) => {
          ctx.log.warn("mention watch: topic search failed", { error: e instanceof Error ? e.message.slice(0, 200) : "error" });
          return null;
        });
        if (!results) continue;
        const posts = marketMentions(tq, results, { now: now(), terms: intent.terms });
        await deps.db.asService(async (q) => {
          for (const m of posts) {
            const r = await q.query(
              `insert into public.market_mentions (workspace_id, platform, kind, topic, title, snippet, url, url_key, posted_at, query)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (workspace_id, url_key) do nothing returning id`,
              [ws, m.platform, m.kind, m.topic, m.title, m.snippet, m.url, m.urlKey.slice(0, 500), m.postedAt, m.query],
            );
            totals.topic_posts += r.rows.length;
          }
        });
      }
      if (!wantCompanies) continue;
      // 2. Watched companies, least recently checked first, while the day's searches last.
      const targets = await deps.db.asService(async (q) =>
        (await q.query<Target>("select workspace_id, company_id, name, state from public.intent_watch_targets('social', $1, $1, $2::interval) where workspace_id = $3", [MENTION_COMPANIES_PER_WORKSPACE, MENTION_STALE, ws])).rows,
      );
      for (const [ti, t] of targets.entries()) {
        if (capped || stopping(ctx)) break;
        ctx.report?.({ stage: "Searching for mentions of watched companies", detail: `${t.name}, ${ti + 1} of ${targets.length} (four searches a company, within the daily cap)`, percent: (wi + (ti + 1) / Math.max(1, targets.length)) * share });
        if (t.name.trim().length < 3) {
          await deps.db.asService((q) => markChecked(q, { workspaceId: ws, companyId: t.company_id }, "social", t.state));
          continue;
        }
        const batches: Parameters<typeof companyMentionSignals>[1] = [];
        let failed: string | null = null;
        for (const cq of companyMentionQueries(t.name, { now: now() })) {
          if (capped) break;
          try {
            const results = cq.kind === "news" ? await search.news(cq.query, { purpose: "mentions" }) : await web(cq.query);
            if (results) batches.push({ use: cq.use, query: cq.query, results });
          } catch (e) {
            if (e instanceof SearchBudgetError) capped = true;
            else failed = e instanceof Error ? e.message : "failed";
          }
        }
        // Cut short by the cap: not checked, so it's first in line tomorrow (its searches so far are cached).
        if (capped && batches.length < 4) break;
        totals.companies += 1;
        const signals = companyMentionSignals(t.name, batches, { now: now(), terms: intent.terms });
        await deps.db.asService(async (q) => {
          totals.signals += (await insertSignals(q, { workspaceId: ws, companyId: t.company_id }, signals, intent.off)).length;
          await markChecked(q, { workspaceId: ws, companyId: t.company_id }, "social", { at: new Date(now()).toISOString(), searches: batches.length }, failed);
        });
      }
      if (capped) totals.stopped_by_cap += 1;
      totals.searches_left_at_end += await deps.db.asService((q) => mentionSearchesLeft(q, ws));
    }
    // For Admin › Data sources: the run and what it found (searches themselves are metered in web_search_usage).
    await deps.db.asService((q) => recordSourceRun(q, { source: "serper_mentions", ok: true, usage: { items: totals.companies, kept: totals.signals } }));
    ctx.log.info("mention watch done", totals);
  };
}
