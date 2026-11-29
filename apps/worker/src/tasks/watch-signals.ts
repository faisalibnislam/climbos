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

import {
  detectAtsBoards,
  findHiring,
  hiringSignal,
  hostOf,
  pageChangeSignal,
  politeMap,
  snapshotSite,
  type AtsBoard,
  type HiringSummary,
  type SignalDraft,
  type SiteSnapshot,
} from "@climbos/leads";
import type { Database, Queryable } from "../db";
import { stopping, type JobContext } from "./context";

export const WATCH_PER_WORKSPACE = 200;
export const WATCH_PER_RUN = 600;
export const WATCH_CONCURRENCY = 3;
/** A company is looked at again after this long (just under a week, so the weekly run always finds it). */
export const WATCH_STALE = "6 days";
export const WATCH_TIME_BUDGET_MS = 45 * 60_000;

export type WatchDeps = {
  db: Database;
  snapshot?: (website: string) => Promise<SiteSnapshot>;
  hiring?: (boards: AtsBoard[]) => Promise<HiringSummary | null>;
  perWorkspace?: number;
  perRun?: number;
  concurrency?: number;
  timeBudgetMs?: number;
  now?: () => number;
};

type Target = { workspace_id: string; company_id: string; website: string; domain: string | null; hiring?: HiringSummary | null };
type Prev = { kind: string; hash: string; content: string };

/** Writes one company's snapshots, hiring and signals in one transaction. Returns the signals added. */
export async function recordWatch(q: Queryable, t: Target, snap: SiteSnapshot | null, hiring: HiringSummary | null | undefined): Promise<SignalDraft[]> {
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
  for (const s of signals) {
    await q.query("insert into public.company_signals (workspace_id, company_id, kind, title, detail) values ($1, $2, $3, $4, $5::jsonb)", [
      t.workspace_id,
      t.company_id,
      s.kind,
      s.title.slice(0, 300),
      JSON.stringify(s.detail),
    ]);
  }
  if (hiring !== undefined) {
    await q.query("update public.companies set hiring = $3::jsonb, signals_checked_at = now() where id = $1 and workspace_id = $2", [
      t.company_id,
      t.workspace_id,
      hiring ? JSON.stringify(hiring) : null,
    ]);
  } else {
    await q.query("update public.companies set signals_checked_at = now() where id = $1 and workspace_id = $2", [t.company_id, t.workspace_id]);
  }
  return signals;
}

export function makeWatchSignals(deps: WatchDeps) {
  const snapshot = deps.snapshot ?? ((website: string) => snapshotSite(website));
  const readHiring = deps.hiring ?? ((boards: AtsBoard[]) => findHiring(boards));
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
    const results = await politeMap(
      targets,
      async (t) => {
        let snap: SiteSnapshot | null = null;
        try {
          snap = await snapshot(t.website);
        } catch (e) {
          ctx.log.warn("signal watch: site not read", { company_id: t.company_id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
        }
        let hiring: HiringSummary | null | undefined;
        // Only a site we could read says anything about its job board.
        if (snap?.pages.length) {
          const boards = snap.boards.length ? snap.boards : t.hiring?.board_url ? detectAtsBoards(t.hiring.board_url) : [];
          try {
            hiring = boards.length ? await readHiring(boards) : null;
          } catch {
            hiring = undefined; // the board failed this time: keep last week's summary
          }
        }
        // Without a snapshot the company is still marked checked, so a broken site isn't retried every run.
        return (await deps.db.asService((q) => recordWatch(q, t, snap, hiring))).length;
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
