// Measure actions: read Search Console (through the workspace's Google
// connection, paging through every row) to find the searches behind each
// page, and the pages losing clicks between the last 28 days and the 28
// before, with why.

import { z } from "zod";
import { PLAYBOOKS } from "@climbos/plan/advisor";
import { count, flag, line } from "../schemas";
import { shortUrl, statusText, workingPages } from "../site/links";
import { change, comparePages, pct, round1, totals, windows, type PageChange, type Windows } from "../site/search";
import type { ActionContext, FixBrief, SearchRow, SiteAudit, SitePage } from "../types";
import { defineAction, mapLimit, outputOf, plural } from "./define";
import type { AuditOutput, TargetsOutput, TitleTarget } from "./site";

/** Most rows read per window (the API pages 25,000 at a time). */
const MAX_ROWS = 100_000;
const n = (x: number) => Math.round(x).toLocaleString("en-US");
const rewriteTitle = PLAYBOOKS.find((p) => p.key === "rewrite-titles-for-searchers")?.title ?? "Rewrite page titles";

/** The crawled page for a Search Console URL (ignores a trailing slash and http/https). */
function crawledPage(pages: readonly SitePage[], u: string): SitePage | undefined {
  const norm = (x: string) => x.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const k = norm(u);
  return pages.find((p) => norm(p.url) === k || norm(p.finalUrl) === k);
}

// ---------------------------------------------------------------------------
// measure.page_queries
// ---------------------------------------------------------------------------

const TITLE_ISSUES = ["missing-title", "title-too-long", "title-too-short", "duplicate-title", "missing-meta-description", "meta-description-too-long", "meta-description-too-short", "duplicate-meta-description"];

export const pageQueries = defineAction({
  key: "measure.page_queries",
  title: "Pick the pages to retitle and the real searches behind each (Search Console, else the crawl)",
  params: z.object({ from: line(40, "audit"), pages: count(1, 20, 10), useSearch: flag(true) }),
  estimate: (p, { facts }) => ({
    credits: 0,
    aiCredits: 0,
    seconds: p.useSearch && facts.connections.search_console === "connected" ? 10 : 1,
    text: p.useSearch && facts.connections.search_console === "connected"
      ? `Pick the ${p.pages} pages people see most in Google, with the searches that show each (last 28 days)`
      : `Pick ${p.pages} pages from your audit, starting with weak or missing titles (Search Console isn't connected)`,
  }),
  async run(p, ctx) {
    outputOf<AuditOutput>(ctx, p.from);
    const a = await ctx.services.site.latestAudit();
    if (!a) throw new Error("The website audit isn't there any more. Run this again.");
    const status = p.useSearch ? await ctx.services.searchConsole.status() : { ok: false as const, reason: "" };
    if (status.ok) {
      const w = windows(ctx.now());
      ctx.progress("reading Search Console", 20);
      const rows = await ctx.services.searchConsole.query({ ...w.current, dimensions: ["page"], max: MAX_ROWS });
      const top = [...rows].sort((x, y) => y.impressions - x.impressions).slice(0, p.pages);
      let done = 0;
      const targets: TitleTarget[] = await mapLimit(top, 3, async (r) => {
        const url = r.keys[0]!;
        const qs = await ctx.services.searchConsole.query({ ...w.current, dimensions: ["query"], page: url, max: 10 });
        ctx.progress(`searches for ${++done} of ${top.length} pages`, 20 + (done / top.length) * 80);
        const pg = crawledPage(a.pages, url);
        return {
          url,
          current: { title: pg?.title ?? null, description: pg?.metaDescription ?? null, h1: pg?.h1[0] ?? null },
          queries: qs.sort((x, y) => y.impressions - x.impressions).slice(0, 8).map((q) => ({ query: q.keys[0]!, clicks: q.clicks, impressions: q.impressions, position: round1(q.position) })),
        };
      });
      const output: TargetsOutput = { targets, source: "search_console", notice: null };
      return { output, summary: `Picked the ${plural(targets.length, "page", "pages")} with the most search impressions, each with its top searches from Search Console.` };
    }
    const flagged = new Set(a.issues.filter((i) => TITLE_ISSUES.includes(i.code)).flatMap((i) => i.pages));
    const pages = workingPages(a.pages)
      .filter((pg) => pg.wordCount > 0)
      .sort((x, y) => Number(new URL(y.url).pathname === "/") - Number(new URL(x.url).pathname === "/") || Number(flagged.has(y.url)) - Number(flagged.has(x.url)) || Number(!!y.inSitemap) - Number(!!x.inSitemap))
      .slice(0, p.pages);
    const targets: TitleTarget[] = pages.map((pg) => ({ url: pg.finalUrl, current: { title: pg.title, description: pg.metaDescription, h1: pg.h1[0] ?? null }, queries: [] }));
    const notice = p.useSearch ? `${status.ok ? "" : status.reason} Without Search Console, titles come from each page and your business profile rather than real searches.`.trim() : null;
    const output: TargetsOutput = { targets, source: "crawl", notice };
    return { output, summary: `Picked ${plural(targets.length, "page", "pages")} from your audit (${plural(pages.filter((pg) => flagged.has(pg.url)).length, "with a weak or missing title", "with weak or missing titles")}).${p.useSearch ? " Search Console wasn't available, so there are no real searches to work from." : ""}` };
  },
});

// ---------------------------------------------------------------------------
// measure.compare_pages
// ---------------------------------------------------------------------------

export type LostQuery = { query: string; before: number; now: number; positionBefore: number | null; positionNow: number | null };
export type Loser = PageChange & { queries: LostQuery[] };
export type CompareOutput = {
  windows: Windows;
  totals: { before: { clicks: number; impressions: number }; now: { clicks: number; impressions: number } };
  compared: number;
  losing: number;
  losers: Loser[];
  lastWeek: { losing: number; clicks: number } | null;
};

/** Which searches lost the most clicks on a page. */
export function lostQueries(now: readonly SearchRow[], before: readonly SearchRow[], max = 5): LostQuery[] {
  const m = new Map<string, LostQuery>();
  for (const r of before) m.set(r.keys[0]!, { query: r.keys[0]!, before: r.clicks, now: 0, positionBefore: round1(r.position), positionNow: null });
  for (const r of now) {
    const e = m.get(r.keys[0]!) ?? { query: r.keys[0]!, before: 0, now: 0, positionBefore: null, positionNow: null };
    e.now = r.clicks;
    e.positionNow = round1(r.position);
    m.set(e.query, e);
  }
  return [...m.values()].filter((q) => q.now < q.before).sort((a, b) => a.now - a.before - (b.now - b.before)).slice(0, max);
}

async function searchReady(ctx: ActionContext): Promise<void> {
  const s = await ctx.services.searchConsole.status();
  if (!s.ok) throw new Error(s.reason);
}

export const comparePagesAction = defineAction({
  key: "measure.compare_pages",
  title: "Compare search clicks by page: the last 28 days against the 28 before",
  params: z.object({ minClicks: count(1, 1000, 5), maxPages: count(1, 25, 10), playbook: line(80, "") }),
  estimate: (p) => {
    const w = windows(new Date());
    return { credits: 0, aiCredits: 0, seconds: 15 + p.maxPages * 2, text: `Compare search clicks page by page: ${w.current.start} to ${w.current.end} against ${w.previous.start} to ${w.previous.end} (pages with at least ${plural(p.minClicks, "click", "clicks")} before)` };
  },
  async run(p, ctx) {
    await searchReady(ctx);
    const w = windows(ctx.now());
    ctx.progress("reading the last 28 days", 10);
    const now = await ctx.services.searchConsole.query({ ...w.current, dimensions: ["page"], max: MAX_ROWS });
    ctx.progress("reading the 28 days before", 30);
    const before = await ctx.services.searchConsole.query({ ...w.previous, dimensions: ["page"], max: MAX_ROWS });
    const changes = comparePages(now, before, p.minClicks);
    const losing = changes.filter((c) => c.clicks < 0);
    let done = 0;
    const losers: Loser[] = await mapLimit(losing.slice(0, p.maxPages), 3, async (c) => {
      const [qn, qb] = await Promise.all([
        ctx.services.searchConsole.query({ ...w.current, dimensions: ["query"], page: c.url, max: 200 }),
        ctx.services.searchConsole.query({ ...w.previous, dimensions: ["query"], page: c.url, max: 200 }),
      ]);
      ctx.progress(`searches for ${++done} of ${Math.min(p.maxPages, losing.length)} pages`, 30 + (done / Math.max(1, Math.min(p.maxPages, losing.length))) * 70);
      return { ...c, queries: lostQueries(qn, qb) };
    });
    const tNow = totals(now);
    const tBefore = totals(before);
    const last = p.playbook ? await ctx.services.site.lastRun(p.playbook) : null;
    const prev = last?.outputs.compare as CompareOutput | undefined;
    const output: CompareOutput = {
      windows: w,
      totals: { before: { clicks: tBefore.clicks, impressions: tBefore.impressions }, now: { clicks: tNow.clicks, impressions: tNow.impressions } },
      compared: changes.length,
      losing: losing.length,
      losers,
      lastWeek: prev ? { losing: prev.losing, clicks: prev.totals.now.clicks } : null,
    };
    const ch = change(tBefore.clicks, tNow.clicks);
    const site = `Search clicks: ${n(tNow.clicks)} in the last 28 days${ch === null ? "" : `, ${ch < 0 ? "down" : "up"} ${pct(Math.abs(ch))} from ${n(tBefore.clicks)}`}.`;
    const top = losers[0];
    const pages = losing.length ? ` ${plural(losing.length, "page", "pages")} lost clicks; the biggest drop is ${shortUrl(top!.url)} (${n(top!.clicks)}).` : " No page lost clicks.";
    const week = output.lastWeek ? ` A week ago ${plural(output.lastWeek.losing, "page was", "pages were")} losing clicks.` : "";
    return { output, summary: site + pages + week };
  },
});

// ---------------------------------------------------------------------------
// measure.losing_brief
// ---------------------------------------------------------------------------

const reasonText = (c: PageChange) => {
  switch (c.reason) {
    case "gone":
      return "It no longer shows up in Google's results at all.";
    case "position":
      return `It slipped from position ${round1(c.before.position)} to ${round1(c.now.position)} in Google's results, so fewer people see it.`;
    case "impressions":
      return `It showed up in searches ${pct(Math.abs(change(c.before.impressions, c.now.impressions) ?? 0))} less often (${n(c.before.impressions)} to ${n(c.now.impressions)}) at about the same position, so fewer people searched for it.`;
    case "ctr":
      return `It showed up about as often, but fewer people clicked: ${pct(c.before.ctr)} of searchers before, ${pct(c.now.ctr)} now.`;
  }
};

const queriesText = (l: Loser) =>
  l.queries.length
    ? ["Searches that lost the most clicks:", ...l.queries.map((q) => `  “${q.query}”: ${n(q.before)} to ${n(q.now)} clicks${q.positionBefore !== null || q.positionNow !== null ? `, position ${q.positionBefore ?? "none"} to ${q.positionNow ?? "none"}` : ""}`)].join("\n")
    : "";

/** Fixes for a page losing clicks, by why, with anything the latest audit found on it. */
export function loserFix(l: Loser, audit: SiteAudit | null): FixBrief["items"][number] {
  const top = l.queries[0]?.query;
  const pg = audit ? crawledPage(audit.pages, l.url) : undefined;
  const found: string[] = [];
  if (pg && (pg.status === 0 || pg.status >= 400)) found.push(`the page ${statusText(pg.status)}`);
  if (pg?.noindex) found.push("the page tells search engines not to list it (noindex)");
  if (audit && pg) {
    for (const i of audit.issues) if (i.pages.includes(pg.url) && ["broken-internal-link", "missing-title", "title-too-long", "title-too-short", "thin-content", "slow-response", "missing-meta-description"].includes(i.code)) found.push(i.title.toLowerCase());
  }
  const audited = found.length ? ` Your last audit found: ${found.join("; ")}.` : "";
  switch (l.reason) {
    case "gone":
      return { what: "Check the page still loads and isn't hidden from search", where: l.url, why: `It stopped showing in Google.${audited} Check it loads, isn't set to noindex, and wasn't moved without a redirect.` };
    case "ctr":
      return { what: `Rewrite the title and description so searchers see what they get${top ? ` for “${top}”` : ""}`, where: l.url, why: `People still see it but click less often, so the title is the place to start.${audited} The playbook “${rewriteTitle}” writes new ones from these searches.` };
    case "position":
      return { what: `Refresh the page so it answers ${top ? `“${top}”` : "its main search"} more fully than before`, where: l.url, why: `It ranks lower than it did.${audited} Update outdated details, add what a searcher would ask next, and link to it from related pages.` };
    case "impressions":
      return { what: "Nothing may be wrong with the page: fewer people searched for this", where: l.url, why: `Its position held but searches fell, which is often seasonal.${audited} Check again in a few weeks, and cover related searches on the page.` };
  }
}

export const losingBrief = defineAction({
  key: "measure.losing_brief",
  title: "Report the pages losing search clicks and why, with a fix brief per page",
  params: z.object({ from: line(40, "compare") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 1, text: "Write a report of the pages losing clicks and why, and a fix brief for each" }),
  async run(p, ctx) {
    const c = outputOf<CompareOutput>(ctx, p.from);
    if (!c.losers.length) return { output: { pages: 0, ctr: 0 }, summary: "No page lost search clicks, so there's nothing to fix." };
    const audit = await ctx.services.site.latestAudit();
    const w = c.windows;
    const report: FixBrief = {
      kind: "report",
      title: "Pages losing search clicks",
      summary: `Search clicks ${w.previous.start} to ${w.previous.end} against ${w.current.start} to ${w.current.end}, from Search Console: ${n(c.totals.before.clicks)} then, ${n(c.totals.now.clicks)} now. ${plural(c.losing, "page", "pages")} of ${n(c.compared)} lost clicks.`,
      items: c.losers.map((l) => ({
        what: `${shortUrl(l.url)}: ${n(l.before.clicks)} to ${n(l.now.clicks)} clicks (${l.before.clicks ? `-${pct(Math.abs(l.clicks) / l.before.clicks)}` : n(l.clicks)})`,
        where: l.url,
        why: reasonText(l),
        ...(l.queries.length ? { language: "text", snippet: queriesText(l) } : {}),
      })),
    };
    const fixes: FixBrief = { title: "Fixes for pages losing search clicks", summary: "One change per page, from why it lost clicks.", items: c.losers.map((l) => loserFix(l, audit)) };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: report.title });
    const ctr = c.losers.filter((l) => l.reason === "ctr").length;
    return {
      output: { pages: c.losers.length, ctr },
      summary: `Wrote a report and a fix brief for ${plural(c.losers.length, "page", "pages")}${ctr ? `; ${plural(ctr, "needs", "need")} a new title` : ""}.`,
      briefs: [report, fixes],
    };
  },
});

export const measureActions = [pageQueries, comparePagesAction, losingBrief];
