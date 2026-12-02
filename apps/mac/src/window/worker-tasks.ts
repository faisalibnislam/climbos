import { auditSite, pageSpeed } from "@climbos/seo";
import { OSM_ATTRIBUTION, type OvertureQuery, type PageRenderer } from "@climbos/leads";
import { readConfig } from "../../../worker/src/config";
import type { Database } from "../../../worker/src/db";
import { makeRunDue } from "../../../worker/src/journeys";
import { buildCoreHandlers } from "../../../worker/src/tasks/handlers";
import { makeOutreachTasks, outreachDepsFromEnv } from "../../../worker/src/tasks/outreach";
import type { PublicLinks } from "../../../worker/src/outreach/deps";
import { makeFindBusinesses } from "../../../worker/src/lead-find";
import { enrichDepsFromEnv, knownWebsite, type EnrichEnvOptions } from "../../../worker/src/tasks/enrich-company";
import { intentWatchDepsFromEnv, type IntentWatchDeps } from "../../../worker/src/tasks/intent-watch";
import type { IntelDeps } from "../../../worker/src/tasks/intel";
import type { TopicsDeps } from "../../../worker/src/tasks/topics";
import type { ProfileSuggestDeps } from "../../../worker/src/tasks/business-profile-suggest";
import type { Task } from "../engine/jobs-core";
import { RUST_ONLY_KINDS, WINDOW_TASK_KINDS } from "../engine/task-needs";
import { asTask, windowLog } from "./task-wrap";

// The worker's own tasks (apps/worker/src/tasks) running in the background window
// (docs/mac-architecture-plan.md stage 5, step 3): every kind task-needs.ts places in
// the window, built from the same code the Fly worker and the 1.1 engine run, with the
// @climbos/platform shims for Node's crypto, zlib and DNS and the shell's HTTP plugin
// for outside requests, and the outreach engine with @climbos/platform/mail. The other kinds still run in the engine (its `job.run`), with
// the reason next to each in task-needs.ts.

export type WorkerEnv = Record<string, string | undefined>;

/**
 * The shell's services for the tasks that need them (stage 5, step 4; shell-services.ts): the page reader, the local
 * models (workerModelDeps) and Overture on the shell's DuckDB, and the Directory's domain for a company name (asked
 * of the engine, which still holds the Directory). Built once per window; without them those kinds stay in the engine.
 */
export type ShellServices = {
  render: PageRenderer | null;
  overtureQuery: OvertureQuery | null;
  refineFacts?: EnrichEnvOptions["refineFacts"];
  classifyHeadlines?: IntentWatchDeps["classifyHeadlines"];
  intel?: Pick<IntelDeps, "embed" | "localProblems">;
  topics?: Omit<TopicsDeps, "db">;
  /** Business profile suggestions (profile relevance): the Mac's models through the router. */
  businessProfile?: Omit<ProfileSuggestDeps, "db">;
  /** Whether this Mac's background work is paused (Admin › Devices): the profile re-rank waits. */
  computePaused?: () => Promise<boolean>;
  directoryDomain?: (name: string) => Promise<string | null>;
};

/**
 * The window's share of the worker's task list. `env` is what the engine's worker reads
 * (settings, keys, APP_URL); deps that read it are built here, so call again when it changes.
 */
export function windowWorkerTasks(db: Database, env: WorkerEnv, write: (line: string) => void, kinds: readonly string[] = WINDOW_TASK_KINDS, services: ShellServices | null = null, unsubscribeLinks: (() => PublicLinks | null) | null = null): Record<string, Task> {
  const config = readConfig({ DATABASE_URL: "postgres://localhost/climbos-window", ...env } as NodeJS.ProcessEnv);
  const log = windowLog(write, "worker");
  const handlers = buildCoreHandlers({
    db,
    log,
    // Find's sources as the engine builds them (lead-find.ts), Overture on the shell's DuckDB.
    leads: { find: makeFindBusinesses(config, db, log, (config.overture.enabled ? services?.overtureQuery : null) ?? undefined), attribution: OSM_ATTRIBUTION },
    audits: {
      audit: (url, onPage) => auditSite(url, { maxPages: 30, timeBudgetMs: 40_000, onPage }),
      speed: (url) => pageSpeed(url, { strategy: "mobile", apiKey: config.pagespeedApiKey }),
    },
    journeys: config.journeys ? { runDue: makeRunDue(config.journeys, log) } : {},
    // Social posts run in Rust (RUST_ONLY_KINDS) and the Directory in the engine; their deps aren't built here.
    directory: { files: null },
    // The page reader and the local models through the shell, as buildWorker gives them in the engine.
    enrich: {
      ...enrichDepsFromEnv(env as NodeJS.ProcessEnv, { render: services?.render ?? null, ...(services?.refineFacts ? { refineFacts: services.refineFacts } : {}) }),
      ...(services?.directoryDomain ? { findKnownWebsite: knownWebsite({ db, offline: false, directoryDomain: services.directoryDomain }) } : {}),
    },
    watch: { render: services?.render ?? null },
    ...(services?.classifyHeadlines ? { intentWatch: { ...intentWatchDepsFromEnv(env as NodeJS.ProcessEnv), classifyHeadlines: services.classifyHeadlines } } : {}),
    ...(services?.intel ? { intel: services.intel } : {}),
    ...(services?.topics ? { topics: services.topics } : {}),
    ...(services?.businessProfile ? { businessProfile: services.businessProfile } : {}),
    ...(services?.computePaused ? { computePaused: services.computePaused } : {}),
  });
  // The outreach engine (stage 5): mail through @climbos/platform/mail; unsubscribe links from the window's team.
  const outreach = makeOutreachTasks(db, { ...outreachDepsFromEnv(db, env as NodeJS.ProcessEnv), ...(unsubscribeLinks ? { unsubscribe: unsubscribeLinks } : {}) }) as Record<string, (typeof handlers)[string]>;
  const out: Record<string, Task> = {};
  for (const kind of kinds) {
    if (RUST_ONLY_KINDS.includes(kind)) continue;
    const h = handlers[kind] ?? outreach[kind];
    if (h) out[kind] = asTask(kind, h, write);
  }
  return out;
}
