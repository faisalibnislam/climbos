// enrich_now and intent_check_now: the manual "Enrich / Re-enrich" and "Check
// buying intent" runs (docs/intelligence-reference.md, "Manual runs").
//
// Payload (on the job request): targets (company_ids or contact_ids, at most
// 150; or filter, the Companies page's filters; or list_id), include_paid,
// force, and dry_run for an estimate.
//
// - Free and local sources always run. Paid lookups (Hunter, Tomba, Snov.io,
//   People Data Labs, web search through Serper or DataForSEO) run only with
//   include_paid, which only an Owner or Admin may set (checked again here
//   against the requester's team role), and never more often than the
//   estimate allowed (CallAllowance). A run whose estimate doesn't fit what
//   each provider has left is refused before anything is read.
// - Parts still fresh are skipped and said so ("Email verified 4 days ago,
//   skipped") unless force. Public facts are reused: the paid company profile
//   is a firmographics fact, bought once for every workspace.
// - Chunks of targets, progress with what is slow, cancellable between
//   targets (cancel_job_request), waits while this Mac's background work is
//   paused (run-gate.ts), and idempotent: a retry skips what's now fresh, and
//   the summary so far is kept in the request's result.
// - Each target gets a result: what was updated, skipped as fresh, skipped as
//   paid-not-included, and what failed and why.
//
// The intent check re-reads the website, job board and tech, registers and
// filings, public web sources, news (paid search only with the tick, else
// GDELT), certificate and hosting, mentions (paid), and website visits; then
// rescores. The cloud AI rewrites an opportunity's explanation only when new
// evidence was found, within the weekly cap (opportunity_weekly_cap).

import { checkEmail, createWebSearch, enrichmentSentence, hostOf, mergeFacts, nodeMxResolver, politeMap, reacherClient, toDbStatus, type CompanyFacts, type EmailFinding, type SearchMeter, type WebSearchService } from "@climbos/leads";
import { companyMentionQueries, companyMentionSignals } from "@climbos/leads/intel-sources";
import { readHome } from "@climbos/leads/infra";
import {
  CallAllowance,
  EMAIL_FINDERS,
  MANUAL_RUN_MAX,
  MENTION_SEARCHES_PER_COMPANY,
  PAID_NEW_PEOPLE_PER_COMPANY,
  PARTS,
  WEB_SEARCHES_PER_COMPANY,
  addCalls,
  ageDays,
  buildEstimate,
  isFresh,
  outcome,
  readManualPayload,
  runSentence,
  totalsOf,
  type Estimate,
  type ManualKind,
  type ManualTargets,
  type PaidCalls,
  type PaidProvider,
  type PartKey,
  type PartOutcome,
  type ProviderBudget,
  type TargetResult,
} from "@climbos/leads/manual-run";
import type { Database, Queryable } from "../db";
import { emailProviderSteps, loadEmailProviders, pdlFacts } from "../email-providers";
import { factSubject, factsFor, recordFact, touchFacts } from "../facts";
import { readInfra, recordInfra } from "../infra";
import { insertSignals, loadIntentContext, markChecked } from "../intent";
import { cappedSearchMeter, loadHunterKey, providerSpend, settingOn } from "../intel-sources";
import { loadReacherConfig, loadSearchKeys, numberSetting } from "../platform-keys";
import { runGate } from "../run-gate";
import { dbSearchCache, dbSearchMeter, searchesLeft } from "../search";
import { teamBudget } from "../team-budget";
import { PermanentError, runRequest, stopping, type JobContext, type Progress } from "./context";
import { enrichOneCompany, hunterSteps, type EnrichDeps, type EnrichOptions } from "./enrich-company";
import { generateOpportunities, explainTop, refreshScores, type IntelDeps } from "./intel";
import type { InfraCheckDeps } from "./infra-check";
import { DETECTORS, makeIntentWatch, type IntentDetector, type IntentTarget, type IntentWatchDeps } from "./intent-watch";
import { makeWatchOne, type WatchDeps } from "./watch-signals";

export type VerifyResult = { status: "valid" | "risky" | "invalid" | "unverified"; source: string; check: Record<string, unknown> };
export type Finder = { provider: PaidProvider; find: (input: { domain: string; first: string; last: string | null; fullName: string; companyName: string | null }) => Promise<EmailFinding | null> };

export type ManualRunDeps = {
  db: Database;
  /** The enrichment pipeline (enrich-company.ts), used for the website part. */
  enrich: Omit<EnrichDeps, "db">;
  intentWatch?: Omit<IntentWatchDeps, "db">;
  watch?: Omit<WatchDeps, "db">;
  intel?: Omit<IntelDeps, "db">;
  infra?: Omit<InfraCheckDeps, "db">;
  /** Free email checks (syntax, mail servers) then Reacher when set up; null when nothing can check. */
  verifyEmail?: (q: Queryable) => Promise<((email: string) => Promise<VerifyResult>) | null>;
  /** The paid email finders set up, in waterfall order (Hunter, Tomba, Snov.io, People Data Labs). */
  finders?: (q: Queryable) => Promise<Finder[]>;
  /** People Data Labs' company profile when set up. */
  firmographics?: (q: Queryable) => Promise<((website: string) => Promise<CompanyFacts | null>) | null>;
  /** The web search service with the run's meter; null when no search key is set up. */
  searchService?: (q: Queryable, meter: SearchMeter) => Promise<WebSearchService | null>;
  concurrency?: number;
  gapMs?: number;
  chunk?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pausePollMs?: number;
  /** How often to look for Cancel (ms); 0 checks before every target. */
  cancelEveryMs?: number;
  /** How often the summary so far is saved (ms). */
  saveEveryMs?: number;
};

type Target = { ref: string; companyId: string | null; contactId: string | null; label: string; domain: string | null; website: string | null };

const CHUNK = 25;
const ITEMS_KEPT = 1000;

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

async function companyIdsFor(q: Queryable, ws: string, t: ManualTargets, requestedBy: string | null): Promise<string[]> {
  if ("company_ids" in t) return t.company_ids;
  if ("opportunity_filter" in t) {
    // opportunity_search answers as the person (membership, "assigned to me"): their identity for this transaction.
    await q.query("select set_config('request.jwt.claim.sub', $1, true)", [requestedBy ?? ""]);
    const rows = (await q.query<{ company_id: string }>("select company_id from public.opportunity_search($1, $2::jsonb, 'score', $3, 0)", [ws, JSON.stringify(t.opportunity_filter), MANUAL_RUN_MAX * 2])).rows;
    return [...new Set(rows.map((r) => r.company_id))].slice(0, MANUAL_RUN_MAX + 1);
  }
  if ("list_id" in t) {
    const list = (await q.query<{ kind: string; filters: Record<string, unknown> | null }>("select kind, filters from public.lead_lists where id = $1 and workspace_id = $2", [t.list_id, ws])).rows[0];
    if (!list) throw new PermanentError("That list wasn't found.");
    if (list.kind !== "filter") {
      return (await q.query<{ id: string }>("select company_id as id from public.lead_list_members where list_id = $1 and workspace_id = $2 and company_id is not null limit $3", [t.list_id, ws, MANUAL_RUN_MAX + 1])).rows.map((r) => r.id);
    }
    return matching(q, ws, list.filters ?? {});
  }
  if ("filter" in t) return matching(q, ws, t.filter);
  return [];
}

async function matching(q: Queryable, ws: string, f: Record<string, unknown>): Promise<string[]> {
  return (
    await q.query<{ id: string }>(
      `select c.id from public.companies c where c.workspace_id = $1 and c.id in (select public.companies_matching($1, $2::jsonb))
       order by coalesce(c.fit_score, -1) desc, c.created_at desc, c.id desc limit $3`,
      [ws, JSON.stringify(f), MANUAL_RUN_MAX + 1],
    )
  ).rows.map((r) => r.id);
}

async function resolveTargets(q: Queryable, ws: string, t: ManualTargets, kind: ManualKind, requestedBy: string | null): Promise<Target[]> {
  if ("contact_ids" in t) {
    const rows = (
      await q.query<{ id: string; company_id: string | null; label: string; domain: string | null; website: string | null; company: string | null }>(
        `select p.id, p.company_id, coalesce(nullif(p.full_name, ''), p.email, 'Someone') as label, c.domain, c.website, c.name as company
         from public.contacts p left join public.companies c on c.id = p.company_id and c.workspace_id = p.workspace_id
         where p.workspace_id = $1 and p.id = any($2::uuid[]) order by array_position($2::uuid[], p.id)`,
        [ws, t.contact_ids],
      )
    ).rows;
    if (kind === "enrich") return rows.map((r) => ({ ref: `contact:${r.id}`, contactId: r.id, companyId: r.company_id, label: r.company ? `${r.label} (${r.company})` : r.label, domain: r.domain, website: r.website }));
    // Buying intent is about companies: each person's company, once.
    const seen = new Set<string>();
    const out: Target[] = [];
    for (const r of rows) {
      if (!r.company_id || seen.has(r.company_id)) continue;
      seen.add(r.company_id);
      out.push({ ref: `company:${r.company_id}`, companyId: r.company_id, contactId: null, label: r.company ?? r.label, domain: r.domain, website: r.website });
    }
    return out;
  }
  const ids = await companyIdsFor(q, ws, t, requestedBy);
  if (ids.length > MANUAL_RUN_MAX) throw new PermanentError(`Run this on up to ${MANUAL_RUN_MAX.toLocaleString("en-GB")} at a time. Add a filter to narrow them down.`);
  if (!ids.length) return [];
  return (
    await q.query<{ id: string; name: string; domain: string | null; website: string | null }>(
      "select id, name, domain, website from public.companies where workspace_id = $1 and id = any($2::uuid[]) order by array_position($2::uuid[], id)",
      [ws, ids],
    )
  ).rows.map((r) => ({ ref: `company:${r.id}`, companyId: r.id, contactId: null, label: r.name, domain: r.domain, website: r.website }));
}

// ---------------------------------------------------------------------------
// Paid set-up and budgets
// ---------------------------------------------------------------------------

type PaidSetup = {
  finders: Finder[];
  firmographics: ((website: string) => Promise<CompanyFacts | null>) | null;
  search: boolean;
};

function defaults(deps: ManualRunDeps) {
  const db = deps.db;
  return {
    verifyEmail:
      deps.verifyEmail ??
      (async (q: Queryable) => {
        const cfg = deps.enrich.loadReacher ? await deps.enrich.loadReacher(q) : await loadReacherConfig(q);
        const reacher = cfg ? reacherClient(cfg) : null;
        const mxCache = new Map();
        return async (email: string): Promise<VerifyResult> => {
          const ch = await checkEmail(email, { resolveMx: nodeMxResolver, mxCache });
          let status = toDbStatus(ch.status);
          let source = "email_check";
          if (reacher && (ch.status === "valid" || ch.status === "unknown")) {
            try {
              status = toDbStatus((await reacher(email)).status);
              source = "reacher";
            } catch {
              // The free checks stand.
            }
          }
          return { status, source, check: { source, reason: ch.reason.slice(0, 200), checks: ch.checks } };
        };
      }),
    finders:
      deps.finders ??
      (async (q: Queryable): Promise<Finder[]> => {
        const out: Finder[] = [];
        const hunterKey = (await settingOn(q, "source_hunter")) ? await (deps.enrich.loadHunterKey ?? ((x: Queryable) => loadHunterKey(x)))(q) : null;
        if (hunterKey) out.push({ provider: "hunter", find: hunterSteps(db, hunterKey, await numberSetting(q, "hunter_monthly_cap_credits", 50)).find });
        const keys = await (deps.enrich.loadEmailProviders ?? ((x: Queryable) => loadEmailProviders(x)))(q);
        for (const s of emailProviderSteps(db, keys)) out.push({ provider: s.source as PaidProvider, find: s.find });
        return out;
      }),
    firmographics:
      deps.firmographics ??
      (async (q: Queryable) => {
        const keys = await (deps.enrich.loadEmailProviders ?? ((x: Queryable) => loadEmailProviders(x)))(q);
        const fn = pdlFacts(db, keys);
        return fn ? (website: string) => fn(website, new Date().toISOString()) : null;
      }),
    searchService:
      deps.searchService ??
      (async (q: Queryable, meter: SearchMeter) => {
        const keys = await loadSearchKeys(q);
        if (!(keys.serper || keys.brave || keys.dataforseo)) return null;
        return createWebSearch({ keys, cache: dbSearchCache(db), meter });
      }),
  };
}

const NO_METER: SearchMeter = { left: async () => 0, record: async () => undefined };

/** What each set-up provider has left this month: the team ledger in the relay when the Mac has one, else the local cap and the team's synced spend. */
async function loadBudgets(q: Queryable, ws: string, setup: PaidSetup): Promise<ProviderBudget[]> {
  const team = await teamBudget()?.status?.().catch(() => null);
  const fromTeam = (p: PaidProvider) => team?.find((x) => x.provider === p) ?? null;
  const out: ProviderBudget[] = [];
  const caps: Record<string, [string, number]> = { hunter: ["hunter_monthly_cap_credits", 50], tomba: ["tomba_monthly_cap_credits", 25], snov: ["snov_monthly_cap_credits", 50], pdl: ["pdl_monthly_cap_credits", 100] };
  const providers = new Set<PaidProvider>(setup.finders.map((f) => f.provider));
  if (setup.firmographics) providers.add("pdl");
  for (const p of EMAIL_FINDERS) {
    if (!providers.has(p)) continue;
    const t = fromTeam(p);
    if (t) {
      out.push({ provider: p, remaining: t.remaining, cap: t.cap, source: "team", perCall: 1 });
      continue;
    }
    const [key, fallback] = caps[p]!;
    const cap = await numberSetting(q, key, fallback);
    const spent = (await providerSpend(q, p)).credits;
    out.push({ provider: p, remaining: Math.max(0, cap - spent), cap, source: "local", perCall: 1 });
  }
  if (setup.search) {
    const left = await searchesLeft(q, ws);
    const cap = await numberSetting(q, "web_search_monthly_cap", 300);
    out.push({ provider: "web_search", remaining: left, cap, source: "workspace", perCall: 1 });
  }
  return out;
}

/** A search meter that spends from the run's allowance as well as the workspace's month (cached answers are free). */
function allowanceMeter(base: SearchMeter, allowance: CallAllowance, onRecord: () => void): SearchMeter {
  return {
    left: async (purpose) => Math.min(await base.left(purpose), allowance.remaining("web_search")),
    record: async (use) => {
      allowance.take("web_search");
      onRecord();
      await base.record(use);
    },
  };
}

// ---------------------------------------------------------------------------
// The shared runner
// ---------------------------------------------------------------------------

type Run = {
  ws: string;
  requestId: string;
  requestedBy: string | null;
  paid: boolean;
  force: boolean;
  allowance: CallAllowance;
  setup: PaidSetup;
  progress: Progress;
  ctx: JobContext;
  slow: Partial<Record<PartKey, number>>;
  timed<T>(part: PartKey, fn: () => Promise<T>): Promise<T>;
  slowText(): string;
};

type Planner = {
  /** Paid calls each target would need with the tick, and whether anything would run, read from the database only. */
  plan(q: Queryable, ws: string, targets: Target[], ctx: { force: boolean; now: number; setup: PaidSetup }): Promise<{ calls: PaidCalls; toRun: number; fresh: number; preview: string[] }>;
  /** Runs one chunk of targets. */
  runChunk(run: Run, targets: Target[]): Promise<TargetResult[]>;
  /** After every chunk (intent: rescore and explanations). */
  finish?(run: Run, items: TargetResult[]): Promise<string | null>;
  stage: string;
};

function makeManualTask(kind: ManualKind, jobKind: "enrich_now" | "intent_check_now", deps: ManualRunDeps, planner: (d: ManualRunDeps) => Planner) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const d = defaults(deps);
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, jobKind, payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      const read = readManualPayload(request.payload);
      if (!read) throw new PermanentError("Pick at least one company or person.");
      const p = planner(deps);
      progress.report({ stage: "Finding the records", percent: 1 });
      const setupAndTargets = await deps.db.asService(async (q) => {
        const targets = await resolveTargets(q, ws, read.targets, kind, request.requestedBy);
        // Paid lookups: the tick, and the requester an Owner or Admin (as start_manual_run checks).
        const role = request.requestedBy ? (await q.query<{ role: string | null }>("select public.team_role_of($1) as role", [request.requestedBy])).rows[0]?.role : null;
        const mayPay = role === "owner" || role === "admin";
        const finders = await d.finders(q);
        const firmographics = kind === "enrich" ? await d.firmographics(q) : null;
        const search = !!(await d.searchService(q, NO_METER));
        return { targets, mayPay, setup: { finders, firmographics, search } as PaidSetup };
      });
      const { targets, mayPay, setup } = setupAndTargets;
      if (!targets.length) throw new PermanentError("None of those are in this workspace any more.");
      const paid = read.options.include_paid && mayPay;

      // The estimate (with the tick, whether or not it's ticked): DB reads only, in chunks.
      progress.report({ stage: "Working out what's fresh", detail: `${targets.length.toLocaleString("en-GB")} records`, percent: 3 });
      const calls: PaidCalls = {};
      let toRun = 0;
      let fresh = 0;
      const preview: string[] = [];
      for (let i = 0; i < targets.length; i += 500) {
        const r = await deps.db.asService((q) => p.plan(q, ws, targets.slice(i, i + 500), { force: read.options.force, now: now(), setup }));
        addCalls(calls, r.calls);
        toRun += r.toRun;
        fresh += r.fresh;
        if (preview.length < 8) preview.push(...r.preview.slice(0, 8 - preview.length));
      }
      const budgets = await deps.db.asService((q) => loadBudgets(q, ws, setup));
      const estimate: Estimate = buildEstimate({ targets: targets.length, toRun, fresh, calls, budgets });
      if (read.dryRun) {
        return { dry_run: true, kind, estimate, include_paid_allowed: mayPay, preview, message: estimateSentence(kind, estimate) };
      }
      if (paid && !estimate.fits) throw new PermanentError(estimate.refusal ?? "This would go over the paid budget.");

      const allowance = new CallAllowance(paid ? Object.fromEntries(estimate.rows.map((r) => [r.provider, r.calls])) : {});
      const slow: Partial<Record<PartKey, number>> = {};
      const t0 = now();
      const run: Run = {
        ws,
        requestId: request.id,
        requestedBy: request.requestedBy,
        paid,
        force: read.options.force,
        allowance,
        setup,
        progress,
        ctx,
        slow,
        async timed(part, fn) {
          const t = now();
          try {
            return await fn();
          } finally {
            slow[part] = (slow[part] ?? 0) + (now() - t);
          }
        },
        slowText() {
          const entries = Object.entries(slow) as [PartKey, number][];
          const total = entries.reduce((a, [, n]) => a + n, 0);
          const worst = entries.sort((a, b) => b[1] - a[1])[0];
          return total > 2000 && worst && worst[1] / total > 0.5 ? `${PARTS[worst[0]].label.toLowerCase()} is the slow part` : "";
        },
      };

      // Resume: what an earlier attempt finished is kept; the rest is fresh now or runs again.
      const earlier = await deps.db.asService(
        async (q) => (await q.query<{ result: { partial?: boolean; items?: TargetResult[] } | null }>("select result from public.job_requests where id = $1 and workspace_id = $2", [request.id, ws])).rows[0]?.result,
      );
      const items: TargetResult[] = earlier?.partial && Array.isArray(earlier.items) ? earlier.items : [];
      const doneRefs = new Set(items.map((i) => i.ref));
      const todo = targets.filter((t) => !doneRefs.has(t.ref));

      let lastCancelCheck = -Infinity;
      let lastSave = now();
      let cancelled = false;
      let pausedMs = 0;
      const cancelRequested = async () => {
        if (now() - lastCancelCheck < (deps.cancelEveryMs ?? 1000)) return false;
        lastCancelCheck = now();
        const r = await deps.db.asService(async (q) => (await q.query<{ c: boolean }>("select cancel_requested_at is not null as c from public.job_requests where id = $1 and workspace_id = $2", [request.id, ws])).rows[0]);
        return r?.c === true;
      };
      const saveSoFar = () =>
        deps.db.asService((q) =>
          q.query("update public.job_requests set result = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2 and status = 'running'", [
            request.id,
            ws,
            JSON.stringify({ partial: true, items: items.slice(-ITEMS_KEPT) }),
          ]),
        );

      const chunk = deps.chunk ?? CHUNK;
      for (let i = 0; i < todo.length; i += chunk) {
        if (stopping(ctx)) throw new Error("Paused while climbOS closes; it carries on at the next launch.");
        // Cancel (checked before each chunk; a chunk is short), and the per-Mac pause.
        lastCancelCheck = -Infinity;
        if (await cancelRequested()) {
          cancelled = true;
          break;
        }
        for (;;) {
          const why = await runGate()?.paused().catch(() => null);
          if (!why) break;
          progress.report({ stage: "Paused", detail: `${why} It carries on when resumed.`, percent: (items.length / targets.length) * 100 });
          const w = deps.pausePollMs ?? 5000;
          await sleep(w);
          pausedMs += w;
          if (await cancelRequested()) {
            cancelled = true;
            break;
          }
        }
        if (cancelled) break;
        const part = todo.slice(i, i + chunk);
        progress.report({ stage: p.stage, detail: [`${items.length.toLocaleString("en-GB")} of ${targets.length.toLocaleString("en-GB")} done`, run.slowText()].filter(Boolean).join(" · "), percent: 5 + (items.length / targets.length) * 85 });
        const got = await p.runChunk(run, part);
        items.push(...got);
        if (now() - lastSave > (deps.saveEveryMs ?? 15_000)) {
          lastSave = now();
          await saveSoFar();
        }
      }
      const note = cancelled ? null : p.finish ? await p.finish(run, items) : null;
      const totals = totalsOf(items);
      const message = runSentence(kind, totals, { cancelled, done: items.length });
      ctx.log.info("manual run done", { kind, targets: targets.length, done: items.length, cancelled, ms: now() - t0, paid: totals.paid });
      return {
        kind,
        message: note ? `${message} ${note}` : message,
        totals,
        estimate: paid ? estimate.rows : [],
        paid_used: allowance.used(),
        include_paid: paid,
        ...(read.options.include_paid && !mayPay ? { paid_note: "Paid lookups weren't included: only an Owner or Admin can include them." } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        ...(pausedMs ? { paused_ms: pausedMs } : {}),
        items: items.slice(0, ITEMS_KEPT),
        ...(items.length > ITEMS_KEPT ? { items_left_out: items.length - ITEMS_KEPT } : {}),
      };
    });
}

function estimateSentence(kind: ManualKind, e: Estimate): string {
  const what = kind === "enrich" ? "enrich" : "check";
  const n = (x: number) => x.toLocaleString("en-GB");
  const base = e.toRun === 0 ? `Everything is fresh: nothing to ${what}. Tick "Force everything" to run it anyway.` : `${n(e.toRun)} of ${n(e.targets)} to ${what}${e.fresh ? `, ${n(e.fresh)} ${e.fresh === 1 ? "part" : "parts"} still fresh` : ""}.`;
  return base;
}

// ---------------------------------------------------------------------------
// Enrich
// ---------------------------------------------------------------------------

type ContactRow = { id: string; company_id: string | null; full_name: string | null; first_name: string | null; last_name: string | null; email: string | null; email_checked_at: string | null; looked_up_at: string | null };
type CompanyRow = { id: string; name: string; domain: string | null; website: string | null; enriched_at: string | null; facts: CompanyFacts | null };

async function loadEnrichState(q: Queryable, ws: string, targets: Target[]) {
  const companyIds = [...new Set(targets.map((t) => t.companyId).filter((x): x is string => !!x))];
  const contactIds = targets.map((t) => t.contactId).filter((x): x is string => !!x);
  const companies = new Map(
    (await q.query<CompanyRow>("select id, name, domain, website, enriched_at, facts from public.companies where workspace_id = $1 and id = any($2::uuid[])", [ws, companyIds])).rows.map((c) => [c.id, c]),
  );
  // For company targets every person at the company; for people, only them.
  const companyTargets = targets.filter((t) => !t.contactId && t.companyId).map((t) => t.companyId!);
  const contacts = (
    await q.query<ContactRow>(
      `select p.id, p.company_id, p.full_name, p.first_name, p.last_name, p.email, p.email_checked_at::text,
         (select max(l.created_at)::text from public.enrichment_log l
           where l.workspace_id = p.workspace_id and l.contact_id = p.id and l.source in ('hunter', 'tomba', 'snov', 'pdl')) as looked_up_at
       from public.contacts p
       where p.workspace_id = $1 and (p.company_id = any($2::uuid[]) or p.id = any($3::uuid[]))`,
      [ws, companyTargets, contactIds],
    )
  ).rows;
  return { companies, contacts };
}

function peopleOf(t: Target, contacts: ContactRow[]): ContactRow[] {
  return t.contactId ? contacts.filter((c) => c.id === t.contactId) : contacts.filter((c) => c.company_id === t.companyId);
}

const nameParts = (c: ContactRow) => {
  const full = (c.full_name ?? [c.first_name, c.last_name].filter(Boolean).join(" ")).trim();
  const [first, ...rest] = full.split(/\s+/);
  return { first: c.first_name ?? first ?? "", last: c.last_name ?? (rest.length ? rest.join(" ") : null), full };
};

function enrichPlanner(deps: ManualRunDeps): Planner {
  const db = deps.db;
  const d = defaults(deps);
  return {
    stage: "Enriching",
    async plan(q, ws, targets, { force, now, setup }) {
      const { companies, contacts } = await loadEnrichState(q, ws, targets);
      const calls: PaidCalls = {};
      const finders = setup.finders.map((f) => f.provider);
      let toRun = 0;
      let fresh = 0;
      const preview: string[] = [];
      const subjects = new Map<string, string>();
      if (setup.firmographics) {
        for (const c of companies.values()) {
          const s = c.domain ? await factSubject(q, c.domain) : null;
          if (s) subjects.set(c.id, s);
        }
      }
      const due = setup.firmographics && subjects.size ? new Set((await q.query<{ subject: string }>("select subject from public.fact_due('firmographics', $1::text[], true)", [[...new Set(subjects.values())]])).rows.map((r) => r.subject)) : new Set<string>();
      const websiteSeen = new Set<string>();
      for (const t of targets) {
        const c = t.companyId ? companies.get(t.companyId) : undefined;
        let runs = false;
        const lines: string[] = [];
        if (c && !websiteSeen.has(c.id)) {
          websiteSeen.add(c.id);
          if (isFresh("website", c.enriched_at, now, force)) {
            fresh++;
            lines.push(outcome("website", "fresh", undefined, ageDays(c.enriched_at, now)).text);
          } else {
            runs = true;
            lines.push(PARTS.website.label);
            if (setup.search) addCalls(calls, { web_search: WEB_SEARCHES_PER_COMPANY });
            for (const f of finders) addCalls(calls, { [f]: PAID_NEW_PEOPLE_PER_COMPANY });
          }
        }
        const people = peopleOf(t, contacts);
        const toVerify = people.filter((p) => p.email && !isFresh("verify", p.email_checked_at, now, force));
        const verifiedFresh = people.filter((p) => p.email && isFresh("verify", p.email_checked_at, now, force));
        if (toVerify.length) {
          runs = true;
          lines.push(`Verify ${toVerify.length === 1 ? "the email" : `${toVerify.length} emails`}`);
        }
        if (verifiedFresh.length) {
          fresh++;
          const age = Math.min(...verifiedFresh.map((p) => ageDays(p.email_checked_at, now) ?? 0));
          lines.push(verifiedFresh.length === 1 ? outcome("verify", "fresh", undefined, age).text : `${verifiedFresh.length} emails verified within ${PARTS.verify.maxAgeDays} days, skipped`);
        }
        const missing = people.filter((p) => !p.email && nameParts(p).first);
        const toFind = missing.filter((p) => !isFresh("email_find", p.looked_up_at, now, force));
        if (toFind.length && finders.length) {
          runs = true;
          for (const f of finders) addCalls(calls, { [f]: toFind.length });
          lines.push(`${PARTS.email_find.label} for ${toFind.length === 1 ? "1 person" : `${toFind.length} people`} (paid)`);
        }
        if (missing.length - toFind.length > 0 && finders.length) {
          fresh++;
          lines.push(outcome("email_find", "fresh", undefined, Math.min(...missing.filter((p) => !toFind.includes(p)).map((p) => ageDays(p.looked_up_at, now) ?? 0))).text);
        }
        if (c && setup.firmographics && !t.contactId) {
          const s = subjects.get(c.id);
          if (s && (force || due.has(s))) {
            addCalls(calls, { pdl: 1 });
            runs = true;
            lines.push(`${PARTS.firmographics.label} (paid)`);
          } else if (s) fresh++;
        }
        if (runs) toRun++;
        if (preview.length < 8 && targets.length === 1) preview.push(...lines);
      }
      return { calls, toRun, fresh, preview };
    },

    async runChunk(run, targets) {
      const ws = run.ws;
      const { companies, contacts } = await db.asService((q) => loadEnrichState(q, ws, targets));
      const verify = await db.asService((q) => d.verifyEmail(q));
      const t = deps.now ?? Date.now;
      const websiteDone = new Set<string>();
      const results = await politeMap(
        targets,
        async (target): Promise<TargetResult> => {
          const out: PartOutcome[] = [];
          const paid: PaidCalls = {};
          const c = target.companyId ? companies.get(target.companyId) : undefined;
          const now = t();
          const progress = (part: PartKey) =>
            run.progress.report({ stage: "Enriching", detail: [`${target.label}: ${PARTS[part].label.toLowerCase()}`, run.slowText()].filter(Boolean).join(" · ") });
          // 1. The website: people, emails by pattern, tech, hiring, registries (free); web searches only with the tick.
          if (c && !websiteDone.has(c.id)) {
            websiteDone.add(c.id);
            if (isFresh("website", c.enriched_at, now, run.force)) out.push(outcome("website", "fresh", undefined, ageDays(c.enriched_at, now)));
            else {
              progress("website");
              const r = await run.timed("website", () => enrichWebsite(deps, run, c.id, paid));
              out.push(r);
            }
          }
          // 2. Emails on file: verified again when the last check is older than the window.
          const people = peopleOf(target, (await db.asService((q) => loadEnrichState(q, ws, [target]))).contacts);
          const withEmail = people.filter((p) => p.email);
          const due = withEmail.filter((p) => !isFresh("verify", p.email_checked_at, now, run.force));
          const fresh = withEmail.filter((p) => isFresh("verify", p.email_checked_at, now, run.force));
          if (fresh.length) {
            const age = Math.min(...fresh.map((p) => ageDays(p.email_checked_at, now) ?? 0));
            out.push(fresh.length === 1 && withEmail.length === 1 ? outcome("verify", "fresh", undefined, age) : outcome("verify", "fresh", `${fresh.length} ${fresh.length === 1 ? "email" : "emails"} verified within ${PARTS.verify.maxAgeDays} days, skipped`));
          }
          if (due.length) {
            if (!verify) out.push(outcome("verify", "not_set_up"));
            else {
              progress("verify");
              out.push(await run.timed("verify", () => verifyContacts(db, ws, due, verify)));
            }
          }
          // 3. People still without an email: the paid finders, only with the tick.
          const missing = people.filter((p) => !p.email && nameParts(p).first && (c?.domain || target.domain));
          if (missing.length) {
            const toFind = missing.filter((p) => !isFresh("email_find", p.looked_up_at, now, run.force));
            if (toFind.length < missing.length) {
              const ages = missing.filter((p) => !toFind.includes(p)).map((p) => ageDays(p.looked_up_at, now) ?? 0);
              out.push(outcome("email_find", "fresh", undefined, Math.min(...ages)));
            }
            if (toFind.length) {
              if (!run.setup.finders.length) out.push(outcome("email_find", "not_set_up"));
              else if (!run.paid) out.push(outcome("email_find", "paid_off", undefined));
              else {
                progress("email_find");
                out.push(await run.timed("email_find", () => findEmails(db, run, ws, c ?? null, target.domain, toFind, paid)));
              }
            }
          }
          // 4. The paid company profile (People Data Labs), a public fact shared by every workspace.
          if (c && !target.contactId && run.setup.firmographics && (c.domain || c.website)) {
            if (!run.paid) out.push(outcome("firmographics", "paid_off"));
            else {
              progress("firmographics");
              out.push(await run.timed("firmographics", () => companyProfile(db, run, ws, c, paid)));
            }
          }
          // When this record was last enriched (the company's own date is enriched_at, set by the website part).
          await db.asService((q) =>
            target.contactId
              ? q.query("update public.contacts set enriched_at = now() where id = $1 and workspace_id = $2", [target.contactId, ws])
              : q.query("update public.contacts set enriched_at = now() where company_id = $1 and workspace_id = $2", [c?.id ?? null, ws]),
          );
          return { ref: target.ref, label: target.label, outcomes: out, paid };
        },
        {
          concurrency: deps.concurrency ?? 3,
          gapMs: deps.gapMs ?? 5_000,
          ...(deps.sleep ? { sleep: deps.sleep } : {}),
          keyOf: (x) => (x.domain || (x.website ? hostOf(x.website) : x.ref)).toLowerCase(),
          shouldStop: () => stopping(run.ctx),
        },
      );
      return results.map((r, i) => (r.ok ? r.value : { ref: targets[i]!.ref, label: targets[i]!.label, outcomes: [outcome("website", "failed", "error" in r ? `Failed: ${r.error.slice(0, 200)}` : "Stopped before it started")], paid: {} }));
    },
  };
}

/** The website part through the enrichment pipeline, with the paid steps stripped or held to the allowance. */
async function enrichWebsite(deps: ManualRunDeps, run: Run, companyId: string, paid: PaidCalls): Promise<PartOutcome> {
  const db = deps.db;
  const d = defaults(deps);
  let searches = 0;
  const service = run.paid && run.setup.search ? await db.asService((q) => d.searchService(q, allowanceMeter(dbSearchMeter(db, run.ws), run.allowance, () => searches++))) : null;
  const webSearches = run.paid && service ? Math.min(WEB_SEARCHES_PER_COMPANY, run.allowance.remaining("web_search")) : 0;
  const limited = <A, R>(p: PaidProvider, fn: (a: A) => Promise<R | null>) => async (a: A): Promise<R | null> => {
    if (!run.allowance.take(p)) return null;
    paid[p] = (paid[p] ?? 0) + 1;
    return fn(a);
  };
  const adjust = (o: EnrichOptions): EnrichOptions => {
    // Manual runs: BetterContact and Hunter's verifier aren't used; the company profile is its own part.
    const x: EnrichOptions = { ...o, allowPaid: false, budgetCredits: 0, pdlFacts: null };
    delete x.hunterVerify;
    if (!run.paid) {
      delete x.hunter;
      x.emailProviders = [];
      return x;
    }
    if (o.hunter) x.hunter = limited("hunter", o.hunter);
    x.emailProviders = (o.emailProviders ?? []).map((s) => ({ source: s.source, name: s.name, find: limited(s.source as PaidProvider, s.find) }));
    return x;
  };
  const r = await enrichOneCompany({ ...deps.enrich, db, ...(service ? { search: async () => service } : {}) }, run.ws, companyId, {
    trigger: "manual",
    requestId: run.requestId,
    requestedBy: run.requestedBy,
    allowPaid: false,
    budget: { remaining: 0 },
    webSearches,
    adjust,
  });
  if (searches) paid.web_search = (paid.web_search ?? 0) + searches;
  if (!r.ok) return outcome("website", "failed", `Website: ${r.error ?? "failed"}`);
  return outcome("website", "updated", r.summary ? `Website read: ${enrichmentSentence(r.summary)}` : "Website read");
}

async function verifyContacts(db: Database, ws: string, people: ContactRow[], verify: (email: string) => Promise<VerifyResult>): Promise<PartOutcome> {
  const tally = { valid: 0, risky: 0, invalid: 0, unverified: 0, failed: 0 };
  for (const p of people) {
    try {
      const v = await verify(p.email!);
      tally[v.status]++;
      await db.asService((q) =>
        q.query("update public.contacts set email_status = $3, email_check = $4::jsonb, email_checked_at = now(), updated_at = now() where id = $1 and workspace_id = $2", [
          p.id,
          ws,
          v.status,
          JSON.stringify({ ...v.check, at: new Date().toISOString() }),
        ]),
      );
    } catch {
      tally.failed++;
    }
  }
  const checked = people.length - tally.failed;
  if (!checked) return outcome("verify", "failed", "Couldn't verify the emails (the checks didn't answer)");
  const bits = (["valid", "risky", "invalid", "unverified"] as const).filter((k) => tally[k]).map((k) => `${tally[k]} ${k === "unverified" ? "unknown" : k}`);
  return outcome("verify", "updated", `${checked === 1 ? "Email verified" : `${checked} emails verified`}: ${bits.join(", ")}${tally.failed ? ` (${tally.failed} couldn't be checked)` : ""}`);
}

async function findEmails(db: Database, run: Run, ws: string, c: CompanyRow | null, domainHint: string | null, people: ContactRow[], paid: PaidCalls): Promise<PartOutcome> {
  const domain = c?.domain ?? domainHint;
  if (!domain) return outcome("email_find", "not_applicable", "Look up missing emails: the company has no website");
  let found = 0;
  let capped = false;
  // The run these lookups are logged under (enrichment_log needs one), as the website part has.
  const runId = (
    await db.asService((q) =>
      q.query<{ id: string }>(
        "insert into public.enrichment_runs (workspace_id, company_id, contact_id, trigger, job_request_id, requested_by, status, finished_at) values ($1, $2, $3, 'manual', $4, $5, 'done', now()) returning id",
        [ws, c?.id ?? null, c ? null : people[0]!.id, run.requestId, run.requestedBy],
      ),
    )
  ).rows[0]!.id;
  for (const p of people) {
    const n = nameParts(p);
    let hit: { finding: EmailFinding; provider: PaidProvider } | null = null;
    for (const f of run.setup.finders) {
      if (!run.allowance.take(f.provider)) {
        capped = true;
        continue;
      }
      paid[f.provider] = (paid[f.provider] ?? 0) + 1;
      const t0 = Date.now();
      let finding: EmailFinding | null = null;
      let error: string | null = null;
      try {
        finding = await f.find({ domain, first: n.first, last: n.last, fullName: n.full, companyName: c?.name ?? null });
      } catch (e) {
        error = e instanceof Error ? e.message.slice(0, 300) : "failed";
      }
      await db.asService((q) =>
        q.query(
          `insert into public.enrichment_log (workspace_id, run_id, company_id, contact_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
           values ($1, $11, $2, $3, $4, $5, $6, $7, 0, false, $8, $9, $10)`,
          [ws, c?.id ?? p.company_id, p.id, f.provider, !!finding, finding ? ["email"] : [], finding?.confidence ?? null, Date.now() - t0, "Manual run (paid lookup, metered in Admin › Data sources)", error, runId],
        ),
      ).catch(() => undefined);
      if (finding) {
        hit = { finding, provider: f.provider };
        break;
      }
    }
    if (!hit) continue;
    found++;
    await db.asService((q) =>
      q.query(
        "update public.contacts set email = $3, email_status = $4, email_check = $5::jsonb, email_checked_at = now(), updated_at = now() where id = $1 and workspace_id = $2 and email is null",
        [p.id, ws, hit!.finding.address, hit!.finding.status, JSON.stringify({ source: hit!.provider, confidence: hit!.finding.confidence, checks: hit!.finding.checks ?? null, at: new Date().toISOString() })],
      ),
    );
  }
  if (!found && capped) return outcome("email_find", "capped");
  if (!found) return outcome("email_find", "unchanged", `Looked up ${people.length === 1 ? "1 person" : `${people.length} people`}: no email found`);
  return outcome("email_find", "updated", `Found ${found} of ${people.length} missing ${people.length === 1 ? "email" : "emails"}`);
}

async function companyProfile(db: Database, run: Run, ws: string, c: CompanyRow, paid: PaidCalls): Promise<PartOutcome> {
  const subject = await db.asService((q) => factSubject(q, c.domain ?? c.website));
  if (!subject) return outcome("firmographics", "not_applicable");
  const current = await db.asService((q) => factsFor(q, subject, ["firmographics"]));
  const fact = current.find((f) => f.fact_key === "");
  const checked = current[0]?.last_checked ?? fact?.observed_at ?? null;
  if (!run.force && current.length && !current.some((f) => f.stale)) return outcome("firmographics", "fresh", undefined, ageDays(checked, Date.now()));
  if (!run.allowance.take("pdl")) return outcome("firmographics", "capped");
  paid.pdl = (paid.pdl ?? 0) + 1;
  const get = run.setup.firmographics!;
  let facts: CompanyFacts | null;
  try {
    facts = await get(c.website ?? `https://${c.domain}`);
  } catch (e) {
    return outcome("firmographics", "failed", `Company profile failed: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
  }
  await db.asService(async (q) => {
    if (!facts) {
      await touchFacts(q, [{ subject, kind: "firmographics", outcome: "not_found" }]);
      return;
    }
    await recordFact(q, { subject, kind: "firmographics", value: facts, source: "pdl", verification: "reported" });
    await q.query("update public.companies set facts = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2", [c.id, ws, JSON.stringify(mergeFacts(c.facts, facts))]);
  });
  return facts ? outcome("firmographics", "updated", "Company profile updated (People Data Labs)") : outcome("firmographics", "unchanged", "Company profile: People Data Labs had nothing on them");
}

// ---------------------------------------------------------------------------
// Check buying intent
// ---------------------------------------------------------------------------

const DETECTOR_PART: Record<IntentDetector, PartKey> = {
  sec: "registers",
  companies_house: "registers",
  npi: "registers",
  financials: "registers",
  registers: "registers",
  news: "news",
  dns: "web_sources",
  feeds: "web_sources",
  wayback: "web_sources",
  crtsh: "web_sources",
  gov_contracts: "web_sources",
  github: "web_sources",
  hackernews: "web_sources",
  team_page: "web_sources",
  compliance: "web_sources",
};

type IntentState = {
  company: { id: string; name: string; website: string | null; signals_checked_at: string | null; infra_at: string | null; social_at: string | null };
  checks: Map<string, string | null>;
};

async function loadIntentState(q: Queryable, ws: string, ids: string[]): Promise<Map<string, IntentState>> {
  const rows = (
    await q.query<IntentState["company"]>(
      `select c.id, c.name, c.website, c.signals_checked_at::text,
         (select i.checked_at::text from public.company_infra i where i.company_id = c.id and i.workspace_id = c.workspace_id) as infra_at,
         (select k.checked_at::text from public.company_intent_checks k where k.company_id = c.id and k.detector = 'social') as social_at
       from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])`,
      [ws, ids],
    )
  ).rows;
  const checks = (await q.query<{ company_id: string; detector: string; checked_at: string | null }>("select company_id, detector, checked_at::text from public.company_intent_checks where workspace_id = $1 and company_id = any($2::uuid[])", [ws, ids])).rows;
  const out = new Map<string, IntentState>();
  for (const r of rows) out.set(r.id, { company: r, checks: new Map() });
  for (const k of checks) out.get(k.company_id)?.checks.set(k.detector, k.checked_at);
  return out;
}

function intentPlanner(deps: ManualRunDeps): Planner {
  const db = deps.db;
  const d = defaults(deps);
  return {
    stage: "Checking buying intent",
    async plan(q, ws, targets, { force, now, setup }) {
      const state = await loadIntentState(q, ws, targets.map((t) => t.companyId!).filter(Boolean));
      const calls: PaidCalls = {};
      let fresh = 0;
      const preview: string[] = [];
      for (const t of targets) {
        const s = state.get(t.companyId!);
        if (!s) continue;
        const newsAt = s.checks.get("news") ?? null;
        if (setup.search && !isFresh("news", newsAt, now, force)) addCalls(calls, { web_search: 1 });
        if (setup.search && !isFresh("mentions", s.company.social_at, now, force)) addCalls(calls, { web_search: MENTION_SEARCHES_PER_COMPANY });
        const parts: [PartKey, string | null][] = [
          ["site_watch", s.company.signals_checked_at],
          ["news", newsAt],
          ["infra", s.company.infra_at],
        ];
        for (const [part, at] of parts) {
          if (isFresh(part, at, now, force)) {
            fresh++;
            if (targets.length === 1) preview.push(outcome(part, "fresh", undefined, ageDays(at, now)).text);
          }
        }
      }
      if (targets.length === 1 && preview.length < 8) preview.push("Then rescore; the AI explanation is rewritten only if something new turns up");
      // Rescoring always runs, so every target has something to do.
      return { calls, toRun: targets.length, fresh, preview };
    },

    async runChunk(run, targets) {
      const ws = run.ws;
      const ids = targets.map((t) => t.companyId!).filter(Boolean);
      const now = (deps.now ?? Date.now)();
      const state = await db.asService((q) => loadIntentState(q, ws, ids));
      const intent = await db.asService((q) => loadIntentContext(q, ws));
      const results = new Map<string, { outcomes: PartOutcome[]; paid: PaidCalls; signals: number }>();
      for (const t of targets) results.set(t.companyId!, { outcomes: [], paid: {}, signals: 0 });
      const add = (id: string, o: PartOutcome, signals = 0) => {
        const r = results.get(id);
        if (!r) return;
        r.outcomes.push(o);
        r.signals += signals;
      };
      const before = await db.asService(async (q) =>
        new Map((await q.query<{ id: string; n: number }>("select company_id as id, count(*)::int as n from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) group by 1", [ws, ids])).rows.map((r) => [r.id, r.n])),
      );

      // 1. Website, job board and tech changes (the weekly site watch, one company at a time).
      const watchOne = makeWatchOne({ db, ...deps.watch });
      await politeMap(
        targets,
        async (t) => {
          const s = state.get(t.companyId!);
          if (!s) return;
          if (!s.company.website) return add(t.companyId!, outcome("site_watch", "not_applicable", "Website, hiring and tech: no website on file"));
          if (isFresh("site_watch", s.company.signals_checked_at, now, run.force)) return add(t.companyId!, outcome("site_watch", "fresh", undefined, ageDays(s.company.signals_checked_at, now)));
          run.progress.report({ stage: "Checking buying intent", detail: [`${t.label}: website, hiring and tech`, run.slowText()].filter(Boolean).join(" · ") });
          try {
            const n = await run.timed("site_watch", () => watchOne({ workspace_id: ws, company_id: t.companyId!, website: s.company.website!, domain: t.domain }, intent, run.ctx));
            add(t.companyId!, outcome("site_watch", n ? "updated" : "unchanged", n ? `Website, hiring and tech: ${n} new ${n === 1 ? "signal" : "signals"}` : undefined), n);
          } catch (e) {
            add(t.companyId!, outcome("site_watch", "failed", `Website, hiring and tech failed: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`));
          }
        },
        { concurrency: deps.concurrency ?? 3, gapMs: deps.gapMs ?? 2_000, ...(deps.sleep ? { sleep: deps.sleep } : {}), keyOf: (t) => (t.domain ?? t.ref).toLowerCase(), shouldStop: () => stopping(run.ctx) },
      );

      // 2. Registers, filings, public web sources and news: the intent watch's detectors on these companies.
      const tally = new Map<string, Map<PartKey, { checked: number; signals: number; errors: string[]; skipped: number }>>();
      const freshAge = new Map<string, Map<PartKey, number>>();
      let searches = 0;
      let lastSearches = 0;
      const searchService = run.paid && run.setup.search ? (keys: unknown, wsId: string) => createWebSearch({ keys: keys as never, cache: dbSearchCache(db), meter: allowanceMeter(dbSearchMeter(db, wsId), run.allowance, () => searches++) }) : undefined;
      const watch = makeIntentWatch({
        db,
        ...deps.intentWatch,
        ...(searchService ? { searchService } : {}),
        paidSearch: run.paid,
        timeBudgetMs: 6 * 3600_000,
        targets: async (detector) => {
          const part = DETECTOR_PART[detector];
          const rows = await db.asService(async (q) => (await q.query<IntentTarget & { last_checked: string | null }>("select * from public.intent_check_targets($1, $2, $3::uuid[])", [detector, ws, ids])).rows);
          return rows.filter((r) => {
            if (!isFresh(part, r.last_checked, now, run.force)) return true;
            const m = freshAge.get(r.company_id) ?? new Map<PartKey, number>();
            m.set(part, Math.min(m.get(part) ?? Infinity, ageDays(r.last_checked, now) ?? 0));
            freshAge.set(r.company_id, m);
            return false;
          });
        },
        onChecked: (detector, t, r) => {
          const part = DETECTOR_PART[detector];
          const m = tally.get(t.company_id) ?? new Map();
          const x = m.get(part) ?? { checked: 0, signals: 0, errors: [], skipped: 0 };
          if (r.skipped) x.skipped++;
          else x.checked++;
          x.signals += r.signals;
          if (r.error) x.errors.push(r.error.slice(0, 120));
          m.set(part, x);
          tally.set(t.company_id, m);
          if (detector === "news" && searches > lastSearches) {
            const res = results.get(t.company_id);
            if (res) res.paid.web_search = (res.paid.web_search ?? 0) + (searches - lastSearches);
            lastSearches = searches;
          }
        },
      });
      const watchCtx: JobContext = {
        ...run.ctx,
        report: (u) => run.progress.report({ stage: "Checking buying intent", detail: [u.detail ?? u.stage, run.slowText()].filter(Boolean).join(" · ") }),
      };
      await run.timed("registers", () => watch({}, watchCtx));
      for (const t of targets) {
        const id = t.companyId!;
        for (const part of ["registers", "web_sources", "news"] as PartKey[]) {
          const x = tally.get(id)?.get(part);
          const age = freshAge.get(id)?.get(part);
          if (x && x.checked) {
            const text = x.signals ? `${PARTS[part].done}: ${x.signals} new ${x.signals === 1 ? "signal" : "signals"}` : undefined;
            add(id, outcome(part, x.errors.length && x.errors.length >= x.checked ? "failed" : x.signals ? "updated" : "unchanged", x.errors.length >= x.checked && x.errors.length ? `${PARTS[part].label} failed: ${x.errors[0]}` : text), x.signals);
          } else if (age !== undefined) add(id, outcome(part, "fresh", undefined, age));
          else if (part === "news" && !run.paid && run.setup.search) add(id, outcome("news", "not_applicable", "News: nothing new from GDELT (paid news search not included)"));
        }
      }

      // 3. Certificate and hosting.
      for (const t of targets) {
        const s = state.get(t.companyId!);
        if (!s?.company.website) continue;
        if (isFresh("infra", s.company.infra_at, now, run.force)) {
          add(t.companyId!, outcome("infra", "fresh", undefined, ageDays(s.company.infra_at, now)));
          continue;
        }
        run.progress.report({ stage: "Checking buying intent", detail: `${t.label}: certificate and hosting` });
        try {
          const n = await run.timed("infra", async () => {
            const home = await (deps.infra?.home ?? ((w: string) => readHome(w)))(s.company.website!);
            if (!home) return -1;
            const reading = await readInfra(home, deps.infra?.infra ?? {});
            return db.asService(async (q) => {
              const drafts = await recordInfra(q, { workspace_id: ws, company_id: t.companyId!, domain: t.domain, website: s.company.website! }, reading);
              return (await insertSignals(q, { workspaceId: ws, companyId: t.companyId! }, drafts, intent.off)).length;
            });
          });
          add(t.companyId!, n < 0 ? outcome("infra", "failed", "Certificate and hosting: the website didn't answer") : outcome("infra", n ? "updated" : "unchanged"), Math.max(0, n));
        } catch (e) {
          add(t.companyId!, outcome("infra", "failed", `Certificate and hosting failed: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`));
        }
      }

      // 4. Mentions on Reddit and LinkedIn (web search, paid): only with the tick.
      const mentionService = run.paid && run.setup.search ? await db.asService((q) => d.searchService(q, allowanceMeter(cappedSearchMeter(db, ws), run.allowance, () => searches++))) : null;
      for (const t of targets) {
        const s = state.get(t.companyId!);
        if (!s) continue;
        if (isFresh("mentions", s.company.social_at, now, run.force)) {
          add(t.companyId!, outcome("mentions", "fresh", undefined, ageDays(s.company.social_at, now)));
          continue;
        }
        if (!run.setup.search) continue;
        if (!run.paid || !mentionService) {
          add(t.companyId!, outcome("mentions", "paid_off"));
          continue;
        }
        if (s.company.name.trim().length < 3) continue;
        const before = searches;
        const batches: Parameters<typeof companyMentionSignals>[1] = [];
        let failed: string | null = null;
        await run.timed("mentions", async () => {
          for (const cq of companyMentionQueries(s.company.name, { now })) {
            if (run.allowance.remaining("web_search") < 1) break;
            try {
              const r = cq.kind === "news" ? await mentionService.news(cq.query, { purpose: "mentions" }) : await mentionService.web(cq.query, { purpose: "mentions" });
              batches.push({ use: cq.use, query: cq.query, results: r as never });
            } catch (e) {
              failed = e instanceof Error ? e.message : "failed";
            }
          }
        });
        const used = searches - before;
        const res = results.get(t.companyId!);
        if (res && used) res.paid.web_search = (res.paid.web_search ?? 0) + used;
        if (!batches.length) {
          add(t.companyId!, failed ? outcome("mentions", "failed", `Mentions failed: ${String(failed).slice(0, 200)}`) : outcome("mentions", "capped"));
          continue;
        }
        const signals = companyMentionSignals(s.company.name, batches, { now, terms: intent.terms });
        const n = await db.asService(async (q) => {
          const added = (await insertSignals(q, { workspaceId: ws, companyId: t.companyId! }, signals, intent.off)).length;
          await markChecked(q, { workspaceId: ws, companyId: t.companyId! }, "social", { at: new Date(now).toISOString(), searches: batches.length }, failed);
          return added;
        });
        add(t.companyId!, outcome("mentions", n ? "updated" : "unchanged", n ? `Mentions: ${n} new` : undefined), n);
      }

      // New evidence per company: signals added during this chunk (website visits are added at the end).
      const after = await db.asService(async (q) =>
        new Map((await q.query<{ id: string; n: number }>("select company_id as id, count(*)::int as n from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) group by 1", [ws, ids])).rows.map((r) => [r.id, r.n])),
      );
      await db.asService((q) => q.query("update public.companies set intent_checked_at = now() where workspace_id = $1 and id = any($2::uuid[])", [ws, ids]));
      return targets.map((t) => {
        const r = results.get(t.companyId!)!;
        const fresh = Math.max(0, (after.get(t.companyId!) ?? 0) - (before.get(t.companyId!) ?? 0));
        return { ref: t.ref, label: t.label, outcomes: r.outcomes, paid: r.paid, newSignals: fresh };
      });
    },

    async finish(run, items) {
      const ws = run.ws;
      const ids = items.map((i) => i.ref.replace(/^company:/, ""));
      const byId = new Map(items.map((i) => [i.ref.replace(/^company:/, ""), i]));
      // 5. Website visits: the stored visits turned into signals again (no network; one pass for the workspace).
      try {
        const n = await run.timed("site_visits", () => refreshVisits(deps.db, ws, ids));
        for (const [id, added] of n) {
          const it = byId.get(id);
          if (!it) continue;
          it.newSignals = (it.newSignals ?? 0) + added;
          it.outcomes.push(outcome("site_visits", added ? "updated" : "unchanged", added ? `Website visits: ${added} new ${added === 1 ? "signal" : "signals"}` : undefined));
        }
      } catch {
        // Visits are a bonus; the rest stands.
      }
      // 6. Rescore and refresh the opportunities.
      run.progress.report({ stage: "Rescoring", detail: `${ids.length.toLocaleString("en-GB")} companies`, percent: 92 });
      const intel: IntelDeps = { db: deps.db, ...deps.intel };
      try {
        const scored = await run.timed("rescore", () => refreshScores(intel, ws, { companyIds: ids }));
        await generateOpportunities(intel, ws, scored);
        for (const it of items) it.outcomes.push(outcome("rescore", "unchanged", "Rescored"));
      } catch (e) {
        for (const it of items) it.outcomes.push(outcome("rescore", "failed", `Rescore failed: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`));
        return null;
      }
      // 7. The AI explanation, rewritten only for companies with new evidence, within the weekly cap.
      const withNew = items.filter((i) => (i.newSignals ?? 0) > 0).map((i) => i.ref.replace(/^company:/, ""));
      for (const it of items) if (!(it.newSignals ?? 0)) it.outcomes.push(outcome("explain", "unchanged", "No new evidence, so the explanation stays as it was"));
      if (!withNew.length) return null;
      run.progress.report({ stage: "Explaining what's new", detail: `${withNew.length} ${withNew.length === 1 ? "company has" : "companies have"} new evidence`, percent: 96 });
      await deps.db.asService((q) =>
        q.query("update public.opportunities set explained_at = null where workspace_id = $1 and company_id = any($2::uuid[]) and status in ('new', 'saved', 'reviewed')", [ws, withNew]),
      );
      const r = await run.timed("explain", () => explainTop(intel, ws, run.ctx, { companyIds: withNew }));
      const capNote = r.capReached ? "The weekly AI limit for opportunity explanations is reached, so they'll be rewritten next week." : r.aiOff ? null : null;
      for (const id of withNew) {
        const it = byId.get(id);
        if (!it) continue;
        it.outcomes.push(
          r.capReached
            ? outcome("explain", "capped", "Weekly AI limit reached: the explanation will be rewritten next week")
            : r.aiOff
              ? outcome("explain", "not_set_up", "AI explanations are off for this workspace")
              : r.explained
                ? outcome("explain", "updated", "Explanation rewritten with the new evidence")
                : r.failed
                  ? outcome("explain", "failed", "The AI explanation failed; the daily pass tries again")
                  : outcome("explain", "unchanged", "No open opportunity to explain"),
        );
      }
      return capNote;
    },
  };
}

/** Website visits again from what's stored (site/ pulls them from the relay): their signals, for the given companies. */
async function refreshVisits(db: Database, ws: string, ids: string[]): Promise<Map<string, number>> {
  const { refreshSiteSignals, SITE_COLUMNS } = await import("./site-intent");
  return db.asService(async (q) => {
    const sites = (await q.query<Record<string, unknown>>(`select ${SITE_COLUMNS} from public.workspace_sites where workspace_id = $1 and removed_at is null`, [ws])).rows;
    const before = new Map((await q.query<{ id: string; n: number }>("select company_id as id, count(*)::int as n from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) group by 1", [ws, ids])).rows.map((r) => [r.id, r.n]));
    for (const s of sites) await refreshSiteSignals(q, s as never);
    const after = (await q.query<{ id: string; n: number }>("select company_id as id, count(*)::int as n from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) group by 1", [ws, ids])).rows;
    return new Map(after.map((r) => [r.id, Math.max(0, r.n - (before.get(r.id) ?? 0))]));
  });
}

// ---------------------------------------------------------------------------
// The tasks
// ---------------------------------------------------------------------------

export function makeEnrichNow(deps: ManualRunDeps) {
  return makeManualTask("enrich", "enrich_now", deps, enrichPlanner);
}

export function makeIntentCheckNow(deps: ManualRunDeps) {
  return makeManualTask("intent", "intent_check_now", deps, intentPlanner);
}

export { DETECTORS };
