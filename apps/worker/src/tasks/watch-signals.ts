// watch_signals (weekly cron): buying signals for the companies people are
// working on. For companies on an open deal or in a list (at most
// WATCH_PER_WORKSPACE per workspace and WATCH_PER_RUN per run, the least
// recently checked first), it re-reads the home page and the pricing and
// careers pages they link, compares each page's normalised text with last
// week's snapshot, and reads the job board they link. A changed page or
// clearly more open roles becomes a company signal. A board found earlier by
// enrichment (on a page the watch doesn't read) is read again from the
// stored summary.
//
// Polite like the website reader: robots.txt and its crawl delay (at least a
// second between pages on one site), one company per site at a time, a time
// budget, and the job stops early when the worker shuts down.
//
// Buying intent (20261201000000_intent_signals.sql): each signal now carries its
// strength, date, source and a dedupe key, so an event is recorded once. The
// home page's tools are compared with last week's (company_tools): a tool
// started or stopped, and an ad tag appearing (started advertising). The job
// board's roles are matched against the workspace's offerings and keywords
// (roles that mention the problem it solves), and new cities in its job
// posts are an expansion signal. Kinds a workspace turned off aren't written.

import {
  detectAtsBoards,
  findHiringJobs,
  summariseJobs,
  websiteBoard,
  type PageRenderer,
  hiringSignal,
  newCitySignals,
  problemMatchSignals,
  hostOf,
  pageChangeSignal,
  politeMap,
  snapshotSite,
  type AtsBoard,
  type HiringSummary,
  type Job,
  type SignalDraft,
  type SiteSnapshot,
} from "@climbos/leads";
import { matchJobs } from "@climbos/leads/intent";
import { detectTools, diffTools, RULESET_VERSION, stackTech, toolSignals, versionSignals, type DetectedTool, type StoredTool } from "@climbos/leads/tools";
import type { Database, Queryable } from "../db";
import { readInfra, recordInfra, type InfraDeps } from "../infra";
import { recordTechFact } from "../facts";
import { insertSignals, loadIntentContext, markChecked, type IntentContext } from "../intent";
import { recordTechGaps } from "../tech-gaps";
import { jobPosts, prepareJobNeeds, queueProfile, ruleJobNeeds, writeJobNeeds } from "../profiles";
import type { JobNeeds } from "@climbos/leads/profile";
import { stopping, type JobContext } from "./context";

export const WATCH_PER_WORKSPACE = 200;
export const WATCH_PER_RUN = 600;
export const WATCH_CONCURRENCY = 3;
/** A company is looked at again after this long (just under a week, so the weekly run always finds it). */
export const WATCH_STALE = "6 days";
export const WATCH_TIME_BUDGET_MS = 45 * 60_000;

/** A hiring read: the summary, or the summary with the roles (for matching against the workspace's offer). */
export type HiringRead = HiringSummary | { summary: HiringSummary; jobs: Job[] } | null;

export type WatchDeps = {
  db: Database;
  /** Reads the site; `onHome` gets the home page's HTML and headers (tool detection). */
  snapshot?: (website: string, opts: { onHome: (html: string, headers: Record<string, string>) => void }) => Promise<SiteSnapshot & { tools?: DetectedTool[] }>;
  hiring?: (boards: AtsBoard[]) => Promise<HiringRead>;
  /** Tool detection on the home page (default: climbOS's rules plus webappanalyzer's). */
  tools?: (html: string, headers: Record<string, string>) => DetectedTool[];
  /** A browser for pages scripts build (the Mac app's installed Chrome); null reads plain pages only. */
  render?: PageRenderer | null;
  /** The Infrastructure tab's checks after the home page (TLS handshake, http:// probe); false skips them. */
  infra?: InfraDeps | false;
  perWorkspace?: number;
  perRun?: number;
  concurrency?: number;
  timeBudgetMs?: number;
  now?: () => number;
};

type Target = { workspace_id: string; company_id: string; website: string; domain: string | null; hiring?: HiringSummary | null };
export type { Target as WatchTarget };
type Prev = { kind: string; hash: string; content: string };

export type WatchExtra = {
  /** The board's roles, when read (matched against the workspace's offer, never stored). */
  jobs?: Job[];
  /** The home page's tools; undefined when the home page wasn't read. */
  tools?: DetectedTool[];
  /** The infrastructure reading, when the home page answered. */
  infra?: Awaited<ReturnType<typeof readInfra>>;
  intent?: IntentContext;
  /** feat/ai-profiles: each post's needs, read before the transaction (prepareJobNeeds); without them the rules run here. */
  needs?: JobNeeds[];
};

/** Writes one company's snapshots, hiring, tools and signals in one transaction. Returns the signals added. */
export async function recordWatch(q: Queryable, t: Target, snap: SiteSnapshot | null, hiring: HiringSummary | null | undefined, extra: WatchExtra = {}): Promise<SignalDraft[]> {
  const prev = (
    await q.query<Prev>("select kind, hash, content from public.company_page_snapshots where company_id = $1 and workspace_id = $2", [t.company_id, t.workspace_id])
  ).rows;
  const company = (
    await q.query<{ hiring: HiringSummary | null }>("select hiring from public.companies where id = $1 and workspace_id = $2", [t.company_id, t.workspace_id])
  ).rows[0];
  if (!company) return [];
  const signals: SignalDraft[] = [];
  for (const page of snap?.pages ?? []) {
    const s = pageChangeSignal(prev.find((p) => p.kind === page.kind), page);
    if (s) signals.push(s);
    await q.query(
      `insert into public.company_page_snapshots (company_id, workspace_id, kind, url, hash, content, checked_at, changed_at)
       values ($1, $2, $3, $4, $5, $6, now(), null)
       on conflict (company_id, kind) do update set url = excluded.url, hash = excluded.hash, content = excluded.content, checked_at = now(),
         changed_at = case when company_page_snapshots.hash <> excluded.hash then now() else company_page_snapshots.changed_at end`,
      [t.company_id, t.workspace_id, page.kind, page.url.slice(0, 2000), page.hash, page.content],
    );
  }
  const hired = hiring !== undefined ? hiringSignal(company.hiring, hiring) : null;
  if (hired) signals.push(hired);
  if (hiring) {
    signals.push(...newCitySignals(company.hiring, hiring));
    if (extra.jobs?.length && extra.intent?.terms.length) signals.push(...problemMatchSignals(matchJobs(extra.jobs, extra.intent.terms), hiring));
  }
  if (extra.tools !== undefined) signals.push(...(await recordTools(q, t, extra.tools, snap?.url ?? t.website)));
  // feat/ai-profiles hook: job posts into needs (public facts and hiring-need signals).
  const needs = extra.needs ?? (hiring && extra.jobs?.length ? ruleJobNeeds(jobPosts(extra.jobs, hiring)) : []);
  const needSignalsAdded = needs.length ? await writeJobNeeds(q, t, needs, { off: extra.intent?.off }) : [];
  if (extra.infra) signals.push(...(await recordInfra(q, t, extra.infra)));
  const added = [...needSignalsAdded, ...(await insertSignals(q, { workspaceId: t.workspace_id, companyId: t.company_id }, signals, extra.intent?.off))];
  // Gaps (a missing category or an outdated version) once the tools are saved: only for the workspace's offers.
  if (extra.tools !== undefined) added.push(...(await recordTechGaps(q, t.workspace_id, t.company_id, extra.intent?.off)));
  if (hiring !== undefined) {
    await q.query("update public.companies set hiring = $3::jsonb, signals_checked_at = now() where id = $1 and workspace_id = $2", [
      t.company_id,
      t.workspace_id,
      hiring ? JSON.stringify(hiring) : null,
    ]);
  } else {
    await q.query("update public.companies set signals_checked_at = now() where id = $1 and workspace_id = $2", [t.company_id, t.workspace_id]);
  }
  return added;
}

/** Compares the home page's tools with the stored ones, saves the new state and returns the signals for what changed. */
export async function recordTools(q: Queryable, t: Target, tools: readonly DetectedTool[], url: string | null): Promise<SignalDraft[]> {
  const stored = (
    await q.query<StoredTool>(
      // The site's own tools only: DNS records and GitHub keep their own history (intent watch).
      `select name, grp, first_seen::text, last_seen::text, missing, removed_at::text, category, vendor, evidence, evidence_url, confidence, detected_by,
         grps, version, version_status, version_evidence, version_confidence
       from public.company_tools where company_id = $1 and workspace_id = $2 and detected_by in ('website', 'webappanalyzer')`,
      [t.company_id, t.workspace_id],
    )
  ).rows;
  const check = (await q.query<{ state: { rules?: string } | null }>("select state from public.company_intent_checks where company_id = $1 and detector = 'tools'", [t.company_id])).rows[0];
  // A new rule set (more fingerprints) sees tools the old one couldn't: this check is a baseline for starts.
  const baseline = !check || check.state?.rules !== RULESET_VERSION;
  // Tools DNS records or GitHub already showed: seen on the site for the first time, they aren't new to the company.
  const known = new Map(
    (
      await q.query<{ name: string; first_seen: string }>(
        "select lower(name) as name, first_seen::text from public.company_tools where company_id = $1 and workspace_id = $2 and detected_by in ('dns', 'github') and removed_at is null",
        [t.company_id, t.workspace_id],
      )
    ).rows.map((r) => [r.name, r.first_seen] as const),
  );
  const at = new Date().toISOString();
  const evidenceUrl = url && /^https?:\/\//.test(url) ? url.slice(0, 2000) : null;
  const change = diffTools(stored, tools, { at, firstCheck: baseline, url: evidenceUrl, known });
  // Rows stored under an older spelling give way to climbOS's name.
  if (change.renamed.length) {
    await q.query("delete from public.company_tools where company_id = $1 and workspace_id = $2 and name = any ($3::text[]) and detected_by in ('website', 'webappanalyzer')", [t.company_id, t.workspace_id, change.renamed]);
  }
  // One statement for every row (the summary trigger runs per row, but only where something it reads changed).
  await q.query(
    `insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, vendor, evidence, evidence_url, confidence, detected_by,
       grps, version, version_status, version_evidence, version_confidence, version_seen_at)
     select $1, $2, x.name, x.grp, x.first_seen, x.last_seen, x.missing, x.removed_at, x.category, x.vendor, x.evidence, x.evidence_url, x.confidence, x.detected_by,
       x.grps, x.version, x.version_status, x.version_evidence, x.version_confidence, case when x.version is not null then now() end
     from jsonb_to_recordset($3::jsonb) as x(name text, grp text, first_seen timestamptz, last_seen timestamptz, missing smallint, removed_at timestamptz, category text, vendor text,
       evidence text, evidence_url text, confidence real, detected_by text, grps text[], version text, version_status text, version_evidence text, version_confidence real)
     on conflict (company_id, name) do update set grp = excluded.grp, first_seen = excluded.first_seen, last_seen = excluded.last_seen,
       missing = excluded.missing, removed_at = excluded.removed_at, category = excluded.category, vendor = excluded.vendor,
       evidence = excluded.evidence, evidence_url = excluded.evidence_url, confidence = excluded.confidence, detected_by = excluded.detected_by,
       grps = excluded.grps,
       -- A version not shown this time keeps the last one read (pages vary); a new reading replaces it.
       version = coalesce(excluded.version, company_tools.version),
       version_status = case when excluded.version is not null then excluded.version_status else company_tools.version_status end,
       version_evidence = case when excluded.version is not null then excluded.version_evidence else company_tools.version_evidence end,
       version_confidence = case when excluded.version is not null then excluded.version_confidence else company_tools.version_confidence end,
       version_seen_at = case when excluded.version is not null then now() else company_tools.version_seen_at end
     where company_tools.detected_by in ('website', 'webappanalyzer') or excluded.removed_at is null`,
    [
      t.company_id,
      t.workspace_id,
      JSON.stringify(
        change.rows.map((r) => ({
          name: r.name.slice(0, 120),
          grp: r.grp,
          first_seen: r.first_seen,
          last_seen: r.last_seen,
          missing: r.missing,
          removed_at: r.removed_at,
          category: r.category?.slice(0, 60) ?? null,
          vendor: r.vendor?.slice(0, 80) ?? null,
          evidence: r.evidence?.slice(0, 300) ?? null,
          evidence_url: r.evidence_url ?? null,
          confidence: r.confidence ?? null,
          detected_by: r.detected_by === "webappanalyzer" ? "webappanalyzer" : "website",
          grps: (r.grps ?? [r.grp]).slice(0, 15),
          version: r.version?.slice(0, 40) ?? null,
          version_status: r.version ? (r.version_status ?? null) : null,
          version_evidence: r.version ? (r.version_evidence?.slice(0, 300) ?? null) : null,
          version_confidence: r.version ? (r.version_confidence ?? null) : null,
        })),
      ),
    ],
  );
  // companies.tech agrees with company_tools: tools seen now are listed, tools now gone aren't.
  await q.query(
    `update public.companies c set tech = (
        select coalesce(jsonb_agg(e order by i), '[]'::jsonb) from jsonb_array_elements(c.tech) with ordinality as t0(e, i)
        where not exists (select 1 from public.company_tools t where t.company_id = c.id and lower(t.name) = lower(e ->> 'name') and t.removed_at is not null)
      ) || coalesce((
        select jsonb_agg(jsonb_build_object('name', x.name, 'category', x.category)) from jsonb_to_recordset($3::jsonb) as x(name text, category text)
        where not exists (select 1 from jsonb_array_elements(c.tech) e2 where lower(e2 ->> 'name') = lower(x.name))
      ), '[]'::jsonb),
      -- The site was read for technology now (the home page): a category it doesn't show is missing, not unknown.
      tech_read_at = now(), tech_pages = 1
     where c.id = $1 and c.workspace_id = $2 and jsonb_typeof(c.tech) = 'array'`,
    [t.company_id, t.workspace_id, JSON.stringify(stackTech([], tools))],
  );
  await q.query("update public.companies set tech_read_at = now(), tech_pages = 1 where id = $1 and workspace_id = $2 and jsonb_typeof(tech) <> 'array'", [t.company_id, t.workspace_id]);
  await markChecked(q, { workspaceId: t.workspace_id, companyId: t.company_id }, "tools", { tools: tools.length, rules: RULESET_VERSION });
  // Local compute phase 1 (docs/local-compute-plan.md): the scan also goes to the public facts store, once per change.
  await recordTechFact(q, t.domain ?? t.website, tools, evidenceUrl);
  return [...toolSignals(change, { at, url }), ...versionSignals(stored, change.rows, { at, url })];
}

/** One company's watch: its site, job board, tools and infrastructure, then its signals. Returns the signals added (manual runs call it directly). */
export function makeWatchOne(deps: WatchDeps) {
  const snapshot =
    deps.snapshot ?? ((website: string, opts: { onHome: (html: string, headers: Record<string, string>) => void }) => snapshotSite(website, { onHome: opts.onHome, render: deps.render ?? null }));
  const readHiring = deps.hiring ?? ((boards: AtsBoard[]) => findHiringJobs(boards));
  const readTools = deps.tools ?? detectTools;
  const now = deps.now ?? Date.now;
  return async (t: Target, intent: IntentContext, ctx: JobContext): Promise<number> => {
    let snap: (SiteSnapshot & { tools?: DetectedTool[] }) | null = null;
    let tools: DetectedTool[] | undefined;
    const wantTools = !(intent.off.has("tool_change") && intent.off.has("advertising"));
    try {
      snap = await snapshot(t.website, {
        onHome: (html, headers) => {
          if (!wantTools) return;
          try {
            tools = readTools(html, headers);
          } catch {
            tools = undefined; // a fingerprint failed: no tool changes this week
          }
        },
      });
      if (wantTools && snap?.tools) tools = snap.tools;
    } catch (e) {
      ctx.log.warn("signal watch: site not read", { company_id: t.company_id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
    }
    // The Infrastructure tab: the certificate and the http:// redirect, after the home page answered.
    let infra: WatchExtra["infra"];
    if (snap?.home && deps.infra !== false) {
      try {
        infra = await readInfra(snap.home, deps.infra || {});
      } catch {
        infra = undefined;
      }
    }
    let hiring: HiringSummary | null | undefined;
    let jobs: Job[] | undefined;
    // Only a site we could read says anything about its job board.
    if (snap?.pages.length) {
      const boards = snap.boards.length ? snap.boards : t.hiring?.board_url ? detectAtsBoards(t.hiring.board_url) : [];
      try {
        const read = boards.length ? await readHiring(boards) : null;
        if (read && "summary" in read) {
          hiring = read.summary;
          jobs = read.jobs;
        } else hiring = read;
        // No job board, but JobPosting data on their careers page: that's their board.
        if (!hiring && snap.jobPostings) {
          hiring = summariseJobs(snap.jobPostings.jobs, websiteBoard(snap.jobPostings.url), new Date(now()).toISOString());
          jobs = snap.jobPostings.jobs;
        }
      } catch {
        hiring = undefined; // the board failed this time: keep last week's summary
      }
    }
    // feat/ai-profiles hook: each post's needs with the Mac's models, outside the transaction (fresh ones reused).
    const needs = hiring && jobs?.length ? (await prepareJobNeeds(deps.db, t, jobPosts(jobs, hiring), { signal: ctx.signal }).catch(() => null))?.needs : undefined;
    // Without a snapshot the company is still marked checked, so a broken site isn't retried every run.
    const added = (await deps.db.asService((q) => recordWatch(q, t, snap, hiring, { jobs, tools: snap?.pages.length ? tools : undefined, infra, intent, ...(needs ? { needs } : {}) }))).length;
    // feat/ai-profiles hook: the company's profile on a schedule (and Check buying intent), when it has gone stale (30 days).
    if (snap?.pages.length) await deps.db.asService((q) => queueProfile(q, t.workspace_id, t.company_id)).catch(() => undefined);
    return added;
  };
}

export function makeWatchSignals(deps: WatchDeps) {
  const watchOne = makeWatchOne(deps);
  const now = deps.now ?? Date.now;
  return async (_payload: unknown, ctx: JobContext) => {
    const targets = await deps.db.asService(async (q) =>
      (
        await q.query<Target>("select * from public.signal_watch_targets($1, $2, $3::interval)", [
          deps.perWorkspace ?? WATCH_PER_WORKSPACE,
          deps.perRun ?? WATCH_PER_RUN,
          WATCH_STALE,
        ])
      ).rows,
    );
    if (!targets.length) return;
    const deadline = now() + (deps.timeBudgetMs ?? WATCH_TIME_BUDGET_MS);
    const contexts = new Map<string, Promise<IntentContext>>();
    const intentOf = (ws: string) => {
      if (!contexts.has(ws)) contexts.set(ws, deps.db.asService((q) => loadIntentContext(q, ws)));
      return contexts.get(ws)!;
    };
    const results = await politeMap(
      targets,
      async (t) => {
        return watchOne(t, await intentOf(t.workspace_id), ctx);
      },
      {
        concurrency: deps.concurrency ?? WATCH_CONCURRENCY,
        keyOf: (t) => (t.domain ? hostOf(t.domain) : t.website).toLowerCase(),
        gapMs: 2_000,
        shouldStop: () => stopping(ctx) || now() > deadline,
      },
    );
    const done = results.filter((r) => r.ok);
    const signals = done.reduce((n, r) => n + (r.ok ? r.value : 0), 0);
    ctx.log.info("signal watch done", {
      companies: targets.length,
      checked: done.length,
      failed: results.filter((r) => !r.ok && "error" in r).length,
      skipped: results.filter((r) => !r.ok && "skipped" in r).length,
      signals,
    });
  };
}
