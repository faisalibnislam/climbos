// tender_watch (daily cron, its own queue): open tenders and RFPs
// (docs/intelligence-plan.md step 2) from SAM.gov (with the admin's key),
// TED, Find a Tender and Contracts Finder.
//
// Each source is read once per run for every workspace together: notices
// published (or updated) since the source's last good run (intel_source_status
// cursor; the first run looks back TENDER_FIRST_DAYS), at most a few pages,
// within the source's published rate limit. Every notice is matched in memory
// against each active workspace's offer terms (intent keywords and business
// profile offerings) and its tracked companies' names (the buyer). Only
// matching notices are stored (tenders), with one tender_matches row per
// workspace; a tracked company that is the buyer also gets a tender signal.
// Notices nobody matched are never written, so the table stays small.
//
// Incremental and safe to rerun: notices are upserted by (source, notice id),
// matches keep the team's status, signals are de-duplicated, and a source
// that fails keeps its cursor so the next run covers the gap.

import type { Term } from "@climbos/leads/intent";
import {
  buyerMatches,
  matchTender,
  readContractsFinder,
  readFindATender,
  readSamGov,
  readTed,
  tenderClient,
  tenderSignal,
  TENDER_SOURCES,
  type SourceClient,
  type Tender,
  type TenderSource,
} from "@climbos/leads/intel-sources";
import type { Database, Queryable } from "../db";
import { insertSignals, loadIntentContext } from "../intent";
import { loadIntelFlags, loadSamGovKey, recordSourceRun, sourceCursor, type IntelFlags } from "../intel-sources";
import { stopping, type JobContext } from "./context";
import { sourceRunOnly } from "./source-runs";

/** On a source's first run, notices published this many days back. */
export const TENDER_FIRST_DAYS = 14;
/** At most this far back, however long ago the last good run was. */
export const TENDER_MAX_DAYS = 30;
/** Pages per source per run (SAM.gov: 3 of its 10 a day for an account without a role). */
export const TENDER_PAGES: Record<TenderSource, number> = { sam_gov: 3, ted: 10, find_a_tender: 20, contracts_finder: 1 };
/** Tenders whose deadline passed this long ago, saved by nobody, are deleted. */
export const TENDER_KEEP_DAYS = 60;
export const MENTION_KEEP_DAYS = 180;

type Workspace = { id: string; terms: Term[]; companies: { id: string; names: string[] }[] };

export type TenderWatchDeps = {
  db: Database;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  flags?: () => Promise<IntelFlags>;
  samGovKey?: () => Promise<string | null>;
};

/** Active workspaces with something to match: offer terms, or companies they track (deals, lists, warm). */
async function loadWorkspaces(q: Queryable): Promise<Workspace[]> {
  const ids = (await q.query<{ id: string }>("select id from public.workspaces where suspended_at is null order by id")).rows.map((r) => r.id);
  const out: Workspace[] = [];
  for (const id of ids) {
    const ctx = await loadIntentContext(q, id);
    if (ctx.off.has("tender") && !ctx.terms.length) continue;
    const companies = (
      await q.query<{ id: string; name: string; legal: string | null }>(
        `select c.id, c.name, c.facts -> 'legal_name' ->> 'value' as legal
         from public.companies c
         where c.workspace_id = $1 and (
           exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
           or c.intent_score >= 30)
         limit 5000`,
        [id],
      )
    ).rows;
    out.push({ id, terms: ctx.terms, companies: ctx.off.has("tender") ? [] : companies.map((c) => ({ id: c.id, names: [c.name, c.legal].filter((n): n is string => !!n) })) });
  }
  return out.filter((w) => w.terms.length || w.companies.length);
}

const dayMs = 86_400_000;

/** Where to start reading: the last good run (a little overlap), never further back than TENDER_MAX_DAYS. */
export function tenderFrom(cursor: Record<string, unknown>, now: number): string {
  const last = typeof cursor.since === "string" ? Date.parse(cursor.since) : NaN;
  const from = Number.isFinite(last) ? Math.max(last - 2 * 3_600_000, now - TENDER_MAX_DAYS * dayMs) : now - TENDER_FIRST_DAYS * dayMs;
  return new Date(from).toISOString();
}

async function saveTender(q: Queryable, t: Tender): Promise<string> {
  const r = await q.query<{ id: string }>(
    `insert into public.tenders (source, notice_id, title, description, buyer, buyer_id, country, location, cpv, naics, categories, procedure, notice_type, requirements,
       budget_amount, budget_max, budget_currency, published_at, deadline_at, status, url, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, now())
     on conflict (source, notice_id) do update set title = excluded.title, description = excluded.description, buyer = excluded.buyer, buyer_id = excluded.buyer_id,
       country = excluded.country, location = excluded.location, cpv = excluded.cpv, naics = excluded.naics, categories = excluded.categories, procedure = excluded.procedure,
       notice_type = excluded.notice_type, requirements = excluded.requirements, budget_amount = excluded.budget_amount, budget_max = excluded.budget_max,
       budget_currency = excluded.budget_currency, published_at = excluded.published_at, deadline_at = excluded.deadline_at, status = excluded.status, url = excluded.url, updated_at = now()
     returning id`,
    [
      t.source, t.noticeId.slice(0, 200), t.title.slice(0, 500), t.description?.slice(0, 4000) ?? null, t.buyer?.slice(0, 300) ?? null, t.buyerId?.slice(0, 200) ?? null,
      t.country, t.location?.slice(0, 300) ?? null, t.cpv.slice(0, 50), t.naics.slice(0, 20), t.categories.slice(0, 20).map((c) => c.slice(0, 200)),
      t.procedure?.slice(0, 200) ?? null, t.noticeType?.slice(0, 100) ?? null, t.requirements?.slice(0, 1000) ?? null,
      t.budget.amount, t.budget.max, t.budget.currency && /^[A-Z]{3}$/.test(t.budget.currency) ? t.budget.currency : null,
      t.publishedAt, t.deadlineAt, t.status, t.url.slice(0, 2000),
    ],
  );
  return r.rows[0]!.id;
}

/** Matches the notices against every workspace and stores what matched. Returns [kept tenders, matches, signals]. */
export async function storeMatches(db: Database, tenders: readonly Tender[], workspaces: readonly Workspace[], ctx?: JobContext): Promise<{ kept: number; matches: number; signals: number }> {
  let kept = 0;
  let matches = 0;
  let signals = 0;
  for (const t of tenders) {
    if (ctx && stopping(ctx)) break;
    const hits = workspaces
      .map((w) => ({ w, match: matchTender(t, w.terms), buyers: t.status === "open" || t.status === "planned" ? buyerMatches(t, w.companies) : [] }))
      .filter((h) => h.match || h.buyers.length);
    if (!hits.length) continue;
    await db.asService(async (q) => {
      const id = await saveTender(q, t);
      kept += 1;
      for (const h of hits) {
        const reason = h.match?.reason ?? `Published by ${t.buyer ?? "a company you track"}`;
        await q.query(
          `insert into public.tender_matches (workspace_id, tender_id, score, terms, reason, company_id)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (workspace_id, tender_id) do update set score = excluded.score, terms = excluded.terms, reason = excluded.reason,
             company_id = coalesce(excluded.company_id, tender_matches.company_id)`,
          [h.w.id, id, h.match?.score ?? 0, h.match?.terms ?? [], reason.slice(0, 300), h.buyers[0] ?? null],
        );
        matches += 1;
        for (const company of h.buyers.slice(0, 3)) signals += (await insertSignals(q, { workspaceId: h.w.id, companyId: company }, [tenderSignal(t, h.match)])).length;
      }
    });
  }
  return { kept, matches, signals };
}

/** Deletes tenders long past their deadline that no workspace saved, and old unsaved market mentions. */
export async function pruneOpportunities(q: Queryable): Promise<void> {
  await q.query(
    `delete from public.tenders t
     where coalesce(t.deadline_at, t.published_at, t.first_seen_at) < now() - make_interval(days => $1)
       and not exists (select 1 from public.tender_matches m where m.tender_id = t.id and m.status = 'saved')`,
    [TENDER_KEEP_DAYS],
  );
  await q.query("delete from public.market_mentions where status <> 'saved' and found_at < now() - make_interval(days => $1)", [MENTION_KEEP_DAYS]);
}

const TENDER_LABEL: Record<(typeof TENDER_SOURCES)[number], string> = { sam_gov: "SAM.gov", ted: "TED", find_a_tender: "Find a Tender", contracts_finder: "Contracts Finder" };
/** What makes each source slow, said while it runs. */
const TENDER_SLOW: Record<(typeof TENDER_SOURCES)[number], string> = {
  sam_gov: "SAM.gov allows few requests a day, so it reads at most three pages",
  ted: "TED is asked once a second for each of your offer phrases",
  find_a_tender: "Find a Tender sends 100 notices a page and asks us to wait when busy",
  contracts_finder: "Contracts Finder answers in one large request, which can take a minute",
};

export function makeTenderWatch(deps: TenderWatchDeps) {
  const now = deps.now ?? Date.now;
  return async (payload: unknown, ctx: JobContext) => {
    // "Run now" in Admin › Data sources reads one source only.
    const only = sourceRunOnly(payload);
    const flags = deps.flags ? await deps.flags() : await deps.db.asService((q) => loadIntelFlags(q));
    const samKey = flags.sam_gov ? (deps.samGovKey ? await deps.samGovKey() : await deps.db.asService((q) => loadSamGovKey(q))) : null;
    const workspaces = await deps.db.asService((q) => loadWorkspaces(q));
    if (!workspaces.length) {
      ctx.log.info("tender watch: no workspace has offer terms or tracked companies");
      ctx.report?.({ stage: "Nothing to do", detail: "No workspace has offer terms or tracked companies to match tenders to." });
      return;
    }
    // TED is asked only for notices that mention a workspace's terms (its full-text search covers every language's translation).
    const phrases = [...new Set(workspaces.flatMap((w) => w.terms.map((t) => t.phrase)))];
    const clientDeps = { fetch: deps.fetch, sleep: deps.sleep, now };
    const totals: Record<string, unknown> = {};
    const sources = TENDER_SOURCES.filter((s) => !only || only.includes(s));
    for (const [i, source] of sources.entries()) {
      if (stopping(ctx)) break;
      if (!flags[source] || (source === "sam_gov" && !samKey) || (source === "ted" && !phrases.length)) {
        totals[source] = "off";
        if (only) ctx.report?.({ stage: "Nothing to do", detail: source === "ted" && flags.ted ? "No workspace has offer terms to search TED for." : "This source is off or has no key." });
        continue;
      }
      ctx.report?.({ stage: `Reading ${TENDER_LABEL[source]}`, detail: TENDER_SLOW[source], percent: (i / sources.length) * 100 });
      const started = new Date(now()).toISOString();
      const fromIso = tenderFrom(await deps.db.asService((q) => sourceCursor(q, source)), now());
      const client: SourceClient = tenderClient(source, clientDeps);
      try {
        const read =
          source === "sam_gov"
            ? await readSamGov(client, { apiKey: samKey!, fromIso, toIso: started, maxPages: TENDER_PAGES.sam_gov })
            : source === "ted"
              ? await readTed(client, { fromIso, phrases, maxPages: TENDER_PAGES.ted })
              : source === "find_a_tender"
                ? await readFindATender(client, { fromIso, maxPages: TENDER_PAGES.find_a_tender })
                : await readContractsFinder(client, { fromIso });
        ctx.report?.({ stage: `Matching ${TENDER_LABEL[source]} notices to your offers`, detail: `${read.tenders.length} notices read`, percent: ((i + 0.7) / sources.length) * 100 });
        const stored = await storeMatches(deps.db, read.tenders, workspaces, ctx);
        // Stopping at the page limit leaves the rest of that window unread: it is recorded (usage.truncated), and
        // the limits are set well above a normal day's volume.
        const total = "total" in read && typeof read.total === "number" ? read.total : null;
        const truncated = total !== null && read.tenders.length < total;
        await deps.db.asService((q) => recordSourceRun(q, { source, ok: true, cursor: { since: started }, usage: { ...client.usage(), items: read.tenders.length, kept: stored.kept, ...(truncated ? { truncated: true, total } : {}) } }));
        if (truncated) ctx.log.warn("tender watch: page limit reached", { source, read: read.tenders.length, total });
        totals[source] = { read: read.tenders.length, ...stored };
      } catch (e) {
        const message = e instanceof Error ? e.message : "failed";
        await deps.db.asService((q) => recordSourceRun(q, { source, ok: false, error: message, usage: client.usage() }));
        ctx.log.warn("tender watch: source failed", { source, error: message.slice(0, 200) });
        totals[source] = "failed";
      }
    }
    await deps.db.asService((q) => pruneOpportunities(q));
    ctx.log.info("tender watch done", totals);
  };
}
