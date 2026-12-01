// job_board_watch (daily cron, queue "jobs"; 1.1.02): public job boards as hiring
// signals (packages/leads/src/job-boards.ts has the rules and terms).
//
//   remoteok  Remote OK's feed of the newest jobs, read once a run (cached 12 hours)
//             and matched to every workspace's companies by exact name (marked
//             ambiguous: Remote OK gives no website).
//   usajobs   USAJOBS (needs the "usajobs" key slot, email:key): for each workspace's
//             companies with a .gov or .mil website, the least recently checked
//             USAJOBS_PER_WORKSPACE a run, the agency's postings of the last week.
//
// A posting already on the company's own careers board (companies.hiring) isn't
// counted again; each posting is one signal, once (dedupe key per posting).

import {
  boardSignals,
  cachedLookup,

  matchPostings,
  parseUsajobsKey,
  readRemoteOk,
  remoteOkClient,
  searchUsajobs,
  usajobsClient,
  type BoardCompany,
  type BoardPosting,
} from "@climbos/leads";
import type { SourceClient } from "@climbos/leads/intel-sources";
import type { Database, Queryable } from "../db";
import { insertSignals, loadIntentContext, markChecked } from "../intent";
import { recordSourceRun, settingOn } from "../intel-sources";
import { platformSecret } from "../platform-keys";
import { workerSourceCache } from "../sources";
import { boardPosts, ruleJobNeeds, writeJobNeeds } from "../profiles";
import { stopping, type JobContext } from "./context";
import { sourceRunOnly } from "./source-runs";

export const USAJOBS_PER_WORKSPACE = 20;
export const BOARD_COMPANIES = 20_000;
export const BOARD_TIME_BUDGET_MS = 20 * 60_000;

export type JobBoardWatchDeps = {
  db: Database;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  usajobsKey?: () => Promise<string | null>;
};

/** USAJOBS's "email:key": the admin console's "usajobs" slot, else USAJOBS_EMAIL and USAJOBS_API_KEY. */
export async function loadUsajobsKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "usajobs", env)) ?? (env.USAJOBS_EMAIL?.trim() && env.USAJOBS_API_KEY?.trim() ? `${env.USAJOBS_EMAIL.trim()}:${env.USAJOBS_API_KEY.trim()}` : null);
}

type Row = { id: string; name: string; domain: string | null; hiring: { titles?: string[] } | null };

export function makeJobBoardWatch(deps: JobBoardWatchDeps) {
  const now = deps.now ?? Date.now;
  return async (payload: unknown, ctx: JobContext) => {
    const only = sourceRunOnly(payload);
    const want = (b: "remoteok" | "usajobs") => !only || only.includes(b);
    const deadline = now() + BOARD_TIME_BUDGET_MS;
    const at = () => new Date(now()).toISOString();
    const clientDeps = { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) };
    const [remoteOn, usaOn] = await deps.db.asService(async (q) => [await settingOn(q, "source_remoteok"), await settingOn(q, "source_usajobs")]);
    const workspaces = await deps.db.asService(
      async (q) => (await q.query<{ id: string }>("select w.id from public.workspaces w where exists (select 1 from public.companies c where c.workspace_id = w.id) order by w.created_at")).rows,
    );
    const save = async (ws: string, company: string, drafts: ReturnType<typeof boardSignals>, matched: readonly { posting: BoardPosting }[] = []) => {
      const intent = await deps.db.asService((q) => loadIntentContext(q, ws));
      return (
        await deps.db.asService(async (q) => {
          const added = await insertSignals(q, { workspaceId: ws, companyId: company }, drafts, intent.off);
          // feat/ai-profiles hook: the postings' needs (title and tags; the boards give no text), as facts and hiring-need signals.
          if (matched.length) {
            const c = (await q.query<{ website: string | null; domain: string | null; name: string }>("select website, domain, name from public.companies where id = $1 and workspace_id = $2", [company, ws])).rows[0];
            if (c) added.push(...(await writeJobNeeds(q, { workspace_id: ws, company_id: company, ...c }, ruleJobNeeds(boardPosts(matched.map((m) => m.posting)), c.name), { off: intent.off })));
          }
          return added;
        })
      ).length;
    };

    if (remoteOn && want("remoteok")) {
      const usage = { requests: 0, items: 0, kept: 0, failures: 0 };
      let error: string | null = null;
      try {
        ctx.report?.({ stage: "Reading Remote OK's newest jobs", percent: 5 });
        const client: SourceClient = remoteOkClient(clientDeps);
        const { value: postings, cached } = await cachedLookup<BoardPosting[]>(workerSourceCache(deps.db), "job_board:remoteok:v1", 12 * 3_600_000, () => readRemoteOk({ client }));
        if (!cached) usage.requests += 1;
        usage.items = postings.length;
        for (const [i, w] of workspaces.entries()) {
          if (stopping(ctx) || now() > deadline) break;
          ctx.report?.({ stage: "Matching Remote OK jobs to companies", detail: `Workspace ${i + 1} of ${workspaces.length}`, percent: 10 + (i / Math.max(1, workspaces.length)) * 40 });
          const companies = await deps.db.asService(
            async (q) => (await q.query<Row>("select id, name, domain, hiring from public.companies where workspace_id = $1 and char_length(name) >= 5 limit $2", [w.id, BOARD_COMPANIES])).rows,
          );
          for (const [company, matches] of matchPostings(postings, companies as BoardCompany[])) usage.kept += await save(w.id, company, boardSignals(matches, { at: at() }), matches);
        }
      } catch (e) {
        usage.failures += 1;
        error = e instanceof Error ? e.message.slice(0, 200) : "Remote OK failed";
      }
      await deps.db.asService((q) => recordSourceRun(q, { source: "remoteok", ok: !error, error, usage }));
    }

    if (usaOn && want("usajobs")) {
      const auth = parseUsajobsKey(deps.usajobsKey ? await deps.usajobsKey() : await deps.db.asService((q) => loadUsajobsKey(q)));
      if (!auth) {
        if (only) ctx.report?.({ stage: "Nothing to do", detail: "USAJOBS needs its key (your-email:key) in Admin › Data sources." });
      } else {
        const client = usajobsClient(clientDeps);
        const usage = { requests: 0, items: 0, kept: 0, failures: 0 };
        let error: string | null = null;
        let refused = false;
        for (const [i, w] of workspaces.entries()) {
          if (refused || stopping(ctx) || now() > deadline) break;
          // Government agencies (a .gov or .mil website), the least recently checked first.
          const agencies = await deps.db.asService(
            async (q) =>
              (
                await q.query<Row>(
                  `select c.id, c.name, c.domain, c.hiring from public.companies c
                   left join public.company_intent_checks k on k.company_id = c.id and k.detector = 'usajobs'
                   where c.workspace_id = $1 and c.domain ~* '\\.(gov|mil)$' and (k.checked_at is null or k.checked_at < now() - interval '6 days')
                   order by k.checked_at nulls first limit $2`,
                  [w.id, USAJOBS_PER_WORKSPACE],
                )
              ).rows,
          );
          for (const [j, a] of agencies.entries()) {
            if (refused || stopping(ctx) || now() > deadline) break;
            ctx.report?.({ stage: "Checking USAJOBS", detail: `${a.name}, ${j + 1} of ${agencies.length}`, percent: 50 + ((i + j / Math.max(1, agencies.length)) / Math.max(1, workspaces.length)) * 50 });
            const where = { workspaceId: w.id, companyId: a.id };
            try {
              usage.requests += 1;
              const postings = await searchUsajobs(a.name, { auth, client });
              usage.items += postings.length;
              const matches = matchPostings(postings, [a as BoardCompany]).get(a.id) ?? [];
              usage.kept += await save(w.id, a.id, boardSignals(matches, { at: at(), max: 5 }), matches);
              await deps.db.asService((q) => markChecked(q, where, "usajobs", { at: at(), postings: matches.length }));
            } catch (e) {
              usage.failures += 1;
              error = e instanceof Error ? e.message.slice(0, 200) : "USAJOBS failed";
              await deps.db.asService((q) => markChecked(q, where, "usajobs", {}, error));
              if (/refused|slow down/i.test(error)) refused = true;
            }
          }
        }
        await deps.db.asService((q) => recordSourceRun(q, { source: "usajobs", ok: !refused, error, usage }));
      }
    }
  };
}
