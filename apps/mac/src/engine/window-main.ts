import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";
import { readConfig } from "../../../worker/src/config";
import { createDatabase, type Queryable } from "../../../worker/src/db";
import { createLog } from "../../../worker/src/log";
import { loadReacherConfig } from "../../../worker/src/platform-keys";
import { searchFor } from "../../../worker/src/search";
import { buildWorker } from "../../../worker/src/setup";
import { topicsRpc } from "./topics-rpc";
import { MODELS } from "@climbos/leads/models";
import { searchRpc } from "./search/rpc";
import { backgroundModelWait } from "./models/background-gate";
import { startAiRouter } from "./models/router-start";
import { ModelManager } from "./models/manager";
import { HfClient } from "../../../../packages/plan/src/ai/manager";
import { controlsFor } from "./compute/controls";
import { setProfileModels } from "../../../worker/src/profiles";
import { ValueIndexer, ValueVectors } from "./search/values";
import { directoryTitles } from "./search/directory-titles";
import { reacherVerify } from "@climbos/leads";
import { idleAndPluggedIn, openLocalData, type LocalData } from "./data";
import { openLocalDirectory, type LocalDirectory } from "./directory";
import { useShell } from "./directory/host";
import { makeRustOvertureQuery } from "./directory/overture";
import { flushErrorTracking, reportError, reportProblem, startErrorTracking, webServerEnv } from "./error-tracking";
import { HelperRegistry } from "./helpers";
import { LocalAuth } from "./local-supabase/auth";
import type { LocalPg } from "./local-supabase/pg-core";
import { loadSchema, type SchemaCache } from "./local-supabase/schema";
import type { Caller } from "./local-supabase/gateway";
import { ENGINE_INTERNAL_URL } from "./local-supabase/client";
import { startLocalCompute } from "./compute";
import { wireBoost } from "./compute/boost";
import { createLocalHandler, routeInternalFetch, startLocalServer, type LocalServer } from "./local-supabase/server";
import { APP_SCHEME_ORIGIN, bundleRoot, contentSecurityPolicy, staticUi } from "./local-supabase/static-ui";
import { LocalStorage } from "./local-supabase/storage";
import { makeShellRenderer } from "./page-reader";
import type { EngineStatus, LaunchProgress, LocalUser, SyncState } from "./protocol";
import { remotePg } from "./remote-pg";
import { connectNative } from "./local-supabase/pg-native";
import { wrapLocalPg } from "./local-supabase/pg-core";
import { serveRpc } from "./rpc";
import { createShellClient, type ShellEvent } from "./shell";
import { forwardArrivals } from "./sync/arrivals";
import { fromBase64, toBase64, type Team } from "./sync/team-core";
import { DEFAULT_RELAY } from "./sync/cloud";
import { outreachLinks } from "./outreach-links";
import { IS_TEAM_ADMIN_SQL } from "./team-roles";
import { decodeWire } from "./wire";
import { engineEndpoints, workerModelDeps } from "./engine-api";
import { startupStep } from "./startup-steps";
import { openInBrowser } from "./account/google-signin";
import { LocalModelsService } from "./models/service";
import { startAlertNotifier } from "./alert-notifier";
import { runPageReaderCheck } from "./page-reader";
import { runDirectoryCheck } from "./directory/check";

// The engine when the background window owns the data (CLIMBOS_RUNTIME=window,
// docs/mac-architecture-plan.md stage 3; the default since stage 5). The window
// (src/window/) runs the database, the local Supabase stand-in, sync, Google
// sign-in and the job queue. This process keeps only what still needs Node:
// the engine's own endpoints (engine-api.ts), the Directory and Admin › Data,
// and the worker's tasks, which the window's job queue asks this process to
// run. It reaches the database through the window (remote-pg.ts). The UI
// protocol on stdio is main.ts's, so the launch screen works unchanged.
//
// The interface: with the desktop bundle (CLIMBOS_UI=vite, the default) the
// shell serves it on climbos://localhost (src-tauri/src/app_scheme.rs, stage 5
// step 1) and no local web server starts. The shell passes Supabase calls to
// the window and this process's endpoints here (`app.request`), as the person
// signed in; the worker's tasks reach Supabase through an address that never
// leaves this process (ENGINE_INTERNAL_URL). A Next.js or hybrid build still
// gets the local server on 127.0.0.1, which forwards Supabase calls to the window.

console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);

declare const __CLIMBOS_APP_VERSION__: string;
const VERSION = typeof __CLIMBOS_APP_VERSION__ === "string" ? __CLIMBOS_APP_VERSION__ : (process.env.CLIMBOS_VERSION ?? "0.0.0");
const DATA_DIR = process.env.CLIMBOS_DATA_DIR ?? join(homedir(), "Library", "Application Support", "app.climbos.climbOS");
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WEB_SERVER = join(ROOT, "dist-web", "apps", "web", "server.js");
const PUBLISHABLE_KEY = "sb_publishable_climbos_local";
const MINUTE = 60_000;
/** The desktop bundle (CLIMBOS_UI=vite), served by the local server itself: no interface process (stage 5). */
const BUNDLE = bundleRoot(WEB_SERVER);
const startedAt = Date.now();
/** Why background model work (the value indexer) waits now: launch time, the Mac's idle time and power (background-gate.ts). */
async function backgroundWaitNow(models: LocalModelsService): Promise<string | null> {
  const [status, live] = await Promise.all([models.readStatus(5_000).catch(() => null), localCompute?.compute.live().catch(() => null) ?? Promise.resolve(null)]);
  return backgroundModelWait({ startedAt, now: Date.now(), reading: status ? { hidIdleMs: live?.reading.hidIdleMs ?? null, onBattery: status.onBattery } : null });
}
await startErrorTracking();
// What the Rust side runs instead of this engine on native PostgreSQL (src-tauri/src/native_models.rs): the models
// manager, smart search's value indexer and the alerts notifier. Their endpoints and RPCs are answered in Rust then.
const RUST_OWNS = new Set((process.env.CLIMBOS_RUST_OWNS ?? "").split(",").filter(Boolean));

mkdirSync(DATA_DIR, { recursive: true });
const HELPER_PIDS = join(DATA_DIR, "helpers.json");
HelperRegistry.stopLeftovers(HELPER_PIDS);
const helpers = new HelperRegistry(HELPER_PIDS);

const shell = createShellClient((line) => process.stdout.write(line), process.env.CLIMBOS_SHELL === "tauri");
// Directory change rows folded in here (directory/merged.ts) move the sync center's "last applied" in the shell's Rust
// sync center (1.5), which the window's sync icon reads.
if (process.env.CLIMBOS_SHELL === "tauri") forwardArrivals((count) => void shell.request("sync.note_arrived", { count }).catch(() => {}));
// The Directory's DuckDB, readers and search index are the shell's (directory/host.ts, stage 2), in window mode too.
useShell(shell);
process.stdout.on("error", () => shell.close("The app has closed."));

let launch: LaunchProgress = { step: "starting", detail: "Starting climbOS" };
let syncState: SyncState = { kind: "not_set_up", pending: 0 };
let user: LocalUser | null = null;
let windowStatus: Record<string, unknown> = {};
let server: LocalServer | null = null;
let webPort: number | null = null;
/** The interface's address: climbos://localhost (the bundle, no local server) or the local server's. */
let baseUrl: string | null = null;
/** The interface can be opened (the bundle's routes are with the shell, or the local server and Next.js answer). */
let uiReady = false;
/** The engine's answers for the shell's climbos:// protocol (window mode with the bundle). */
let appHandler: ReturnType<typeof createLocalHandler> | null = null;
let shuttingDown = false;
let pg: LocalPg | null = null;
let directory: LocalDirectory | null = null;
let data: LocalData | null = null;
let closeWorker: (() => void) | null = null;
/** Local compute phase 1 (compute/): the idle monitor, capability report and the team budget for the engine's paid calls. */
let localCompute: ReturnType<typeof startLocalCompute> | null = null;
let started = false;
/** The local AI models for enrichment (stage 2b), once the window's database is reachable. */
let localModels: LocalModelsService | null = null;
const MODEL_KIND: Record<string, string> = Object.fromEntries(MODELS.map((m) => [m.name, m.kind]));
/** Smart search's value vectors (search/values.ts), filled in the background, as main.ts does. */
let valueIndexer: ValueIndexer | null = null;
/** The model manager (Admin › Local AI models), as main.ts: it owns the model files, so it runs where the downloads do. */
let modelManager: ModelManager | null = null;

/** Why the Directory's AI clean-up waits before its next model batch (as main.ts): the models' own rules, then input in the last 5 s. */
async function aiCleanPausedBecause(): Promise<string | null> {
  const why = (await localModels?.pausedBecause().catch(() => null)) ?? null;
  if (why) return why;
  const live = await localCompute?.compute.live().catch(() => null);
  const idle = live?.reading.hidIdleMs;
  return typeof idle === "number" && idle < 5000 ? "You're using the Mac: model work waits until it's quiet for a few seconds." : null;
}
let stopAlerts: (() => void) | null = null;
const jobAborts = new Map<string, AbortController>();

type WindowKeys = { secretKey: string; connectionsKey: string; unsubscribeSecret: string };

function setLaunch(next: LaunchProgress) {
  launch = next;
  rpc.emit({ event: "launch", ...next });
  if (next.step === "ready" && uiReady && user) rpc.emit({ event: "ready", status: status() });
}

const pickRequests = new Map<string, (path: string | null) => void>();
/** The shell's folder chooser (the working space for big imports): the same Open panel, for folders. */
function shellPickFolder(title: string): Promise<string | null> {
  const requestId = randomBytes(8).toString("hex");
  return new Promise((resolve) => {
    pickRequests.set(requestId, resolve);
    process.stdout.write(`${JSON.stringify({ event: "pick_file", requestId, title, folder: true })}\n`);
  });
}

function shellPickFile(title: string): Promise<string | null> {
  const requestId = randomBytes(8).toString("hex");
  return new Promise((resolve) => {
    pickRequests.set(requestId, resolve);
    process.stdout.write(`${JSON.stringify({ event: "pick_file", requestId, title, extensions: ["csv", "tsv", "txt", "sql", "gz", "db", "sqlite", "sqlite3", "xlsx", "json", "ndjson", "jsonl", "parquet"] })}\n`);
  });
}

function dirSize(dir: string): number {
  let total = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) total += e.isDirectory() ? dirSize(join(dir, e.name)) : statSync(join(dir, e.name)).size;
  } catch {
    // Missing folder.
  }
  return total;
}

function status(): EngineStatus {
  return {
    version: VERSION,
    dataDir: DATA_DIR,
    databasePath: join(DATA_DIR, "pg"),
    databaseBytes: dirSize(join(DATA_DIR, "pg")),
    pendingChanges: Number(windowStatus.pending ?? 0),
    startedAt,
    helpers: helpers.list(),
    baseUrl,
    user,
  };
}

const rpc = serveRpc(
  process.stdin,
  process.stdout,
  {
    ping: () => "pong",
    ...shell.handlers,
    "pick_file.result": (p) => {
      const { requestId, path } = (p ?? {}) as { requestId?: string; path?: string | null };
      const resolve = requestId ? pickRequests.get(requestId) : undefined;
      if (resolve) {
        pickRequests.delete(requestId!);
        resolve(path ?? null);
      }
      return null;
    },
    status: () => status(),
    launch: () => launch,
    "sync.state": () => syncState,
    "sync.retry": async () => (syncState = (await shell.request<SyncState>("window.sync.retry")) ?? syncState),
    "user.get": () => user,
    "team.get": () => (windowStatus.team as unknown) ?? null,
    "auth.google": async () => shell.request<LaunchProgress>("window.auth.google"),
    "auth.cancel": async () => shell.request("window.auth.cancel"),
    "launch.url": (p) => {
      if (!uiReady || !user) throw new Error("climbOS isn't ready yet.");
      const next = String((p as { next?: string } | undefined)?.next ?? process.env.CLIMBOS_DEV_NEXT ?? "/app");
      // The bundle on the shell's scheme: the shell answers as the person signed in, so no sign-in link or cookie.
      if (appHandler) return `${APP_SCHEME_ORIGIN}${next.startsWith("/") && !next.startsWith("//") ? next : "/app"}`;
      if (!server) throw new Error("climbOS isn't ready yet.");
      return `${server.baseUrl}/__climbos/launch?token=${server.newLaunchToken()}&next=${encodeURIComponent(next)}`;
    },
    /** A climbos:// request the shell passes here (src-tauri/src/app_scheme.rs): this engine's endpoints and RPCs. */
    "app.request": (p) => appRequest(p as AppRequest),
    /** Memory figures for scripts/perf-check.mjs (this process; the window's are WebKit's). */
    "perf.memory": () => ({ ...process.memoryUsage(), heap: getHeapStatistics(), loop: null }),
    shutdown: () => {
      setImmediate(() => void shutdown(0));
      return "stopping";
    },
  },
  () => void shutdown(0),
);

// ---------------------------------------------------------------- what the window tells the engine

shell.on("launch", (e: ShellEvent) => {
  const { topic: _t, ...p } = e;
  const next = p as unknown as LaunchProgress;
  // "Ready" only once the interface can be opened too (the window opens it with launch.url).
  if (next.step === "ready" && !uiReady) {
    launch = next;
    return;
  }
  setLaunch(next);
});
shell.on("sync", (e: ShellEvent) => {
  syncState = e.state as SyncState;
  rpc.emit({ event: "sync", state: syncState });
});
shell.on("user", (e: ShellEvent) => {
  user = (e.user as LocalUser | null) ?? null;
});
shell.on("error", (e: ShellEvent) => rpc.emit({ event: "error", message: String(e.message ?? "The background window stopped.") }));
shell.on("runtime", () => void start().catch((err: unknown) => rpc.emit({ event: "error", message: `climbOS couldn't start: ${err instanceof Error ? err.message : String(err)}` })));
// Questions from the background window about what only this engine holds (window/engine-ask.ts).
const ENGINE_ANSWERS: Record<string, (p: Record<string, unknown>) => Promise<unknown>> = {
  // The Directory's domain for a company name, for enrichment's website lookup in the window.
  "directory.companyDomain": async (p) => (directory ? directory.model.companyDomain(String(p.name ?? "")) : null),
};
shell.on("engine.ask", (e: ShellEvent) => {
  const id = String(e.id);
  const answer = ENGINE_ANSWERS[String(e.method)];
  void (answer ? answer((e.params as Record<string, unknown>) ?? {}) : Promise.reject(new Error(`No such question: ${String(e.method)}`)))
    .then(
      (result) => shell.request("window.answer", { id, result }, 10_000),
      (err: unknown) => shell.request("window.answer", { id, error: err instanceof Error ? err.message : String(err) }, 10_000),
    )
    .catch(() => {});
});
// The sync center's Mac notifications (window runtime.ts), posted by the shell as main.ts posts its own.
shell.on("notify", (e: ShellEvent) => void shell.request("notify", { title: String(e.title ?? ""), body: String(e.body ?? ""), link: String(e.link ?? "") }, 10_000).catch(() => {}));
shell.on("job.abort", (e: ShellEvent) => jobAborts.get(String(e.runId))?.abort());

// ---------------------------------------------------------------- the interface, the Directory and the worker's tasks

function appEnv(keys: WindowKeys): Record<string, string> {
  const supabase = appHandler || !server ? ENGINE_INTERNAL_URL : server.baseUrl;
  return { SUPABASE_URL: supabase, SUPABASE_SECRET_KEY: keys.secretKey, CONNECTIONS_KEY: keys.connectionsKey, UNSUBSCRIBE_SECRET: keys.unsubscribeSecret, APP_URL: supabase };
}

/** The person signed in on this Mac as a caller (anon when nobody is), as the window's data layer answers them. */
function personCaller(): Caller {
  return user ? { role: "authenticated", claims: { sub: user.id, email: user.email, role: "authenticated", aud: "authenticated" } } : { role: "anon", claims: { role: "anon" } };
}

type AppRequest = { method?: string; path?: string; headers?: Record<string, string>; body?: string | null };

/** One climbos:// request from the shell, answered as the person signed in: `{ status, headers, body }` (body base64). */
async function appRequest(p: AppRequest): Promise<{ status: number; headers: Record<string, string>; body: string | null }> {
  if (!appHandler) return { status: 503, headers: { "content-type": "application/json" }, body: toBase64(new TextEncoder().encode(JSON.stringify({ message: "climbOS is still starting." }))) };
  const method = String(p.method ?? "GET").toUpperCase();
  const path = String(p.path ?? "/");
  const body = method === "GET" || method === "HEAD" || !p.body ? undefined : (fromBase64(p.body) as Uint8Array<ArrayBuffer>);
  const request = new Request(`${ENGINE_INTERNAL_URL}${path.startsWith("/") ? path : `/${path}`}`, { method, headers: p.headers ?? {}, ...(body?.length ? { body } : {}) });
  const out = (await appHandler.handle(request, personCaller())) ?? new Response(JSON.stringify({ message: "Not found." }), { status: 404, headers: { "content-type": "application/json" } });
  const headers: Record<string, string> = {};
  out.headers.forEach((v, k) => (headers[k] = v));
  const bytes = new Uint8Array(await out.arrayBuffer());
  return { status: out.status, headers, body: bytes.length && method !== "HEAD" ? toBase64(bytes) : null };
}

function workerDatabase() {
  return createDatabase((fn) => pg!.db.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) } as Queryable)));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const r = request({ host: "127.0.0.1", port, path: "/api/health", method: "GET", timeout: 1000 }, (res) => {
      res.resume();
      resolve(true);
    });
    r.on("error", () => resolve(false));
    r.on("timeout", () => {
      r.destroy();
      resolve(false);
    });
    r.end();
  });
}

async function startWeb(keys: WindowKeys): Promise<void> {
  if (BUNDLE) {
    // The shell serves the bundle on climbos:// (app_scheme.rs); "ready" needs nothing more.
    uiReady = true;
    return;
  }
  if (!existsSync(WEB_SERVER)) {
    rpc.emit({ event: "error", message: "The web app isn't built yet. Run: pnpm --filter @climbos/mac web:build" });
    return;
  }
  const port = await freePort();
  setLaunch({ step: "starting_web", detail: "Starting the climbOS interface" });
  const child = helpers.start("web app", process.execPath, [WEB_SERVER], {
    cwd: dirname(WEB_SERVER),
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      CLIMBOS_LOCAL_SUPABASE_URL: server!.baseUrl,
      ...appEnv(keys),
      ...webServerEnv(),
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_PATH: join(ROOT, "dist-web", "node_modules", ".pnpm", "node_modules"),
    },
  });
  child.once("exit", (code) => {
    webPort = null;
    uiReady = false;
    if (!shuttingDown) {
      rpc.emit({ event: "error", message: `The climbOS interface stopped (code ${code ?? "none"}).` });
      reportProblem("The interface server stopped on its own", { exit_code: code ?? "none" });
    }
  });
  const t0 = Date.now();
  while (!(await answers(port))) {
    if (Date.now() - t0 > 60_000) {
      rpc.emit({ event: "error", message: "The climbOS interface didn't start within a minute." });
      return;
    }
    setLaunch({ step: "starting_web", detail: `Starting the climbOS interface · ${Math.round((Date.now() - t0) / 1000)} s` });
    await new Promise((r) => setTimeout(r, 200));
  }
  webPort = port;
  uiReady = true;
}

/** The worker's tasks (and the Directory's and Admin › Data's), run here when the window's job queue asks. */
async function serveJobs(keys: WindowKeys): Promise<void> {
  const env = { ...process.env, ...appEnv(keys), DATABASE_URL: "postgres://localhost/climbos-local", WORKER_CONCURRENCY: "4", CLIMBOS_RENDER: "off" };
  const config = readConfig(env);
  const log = createLog({ level: config.logLevel, write: (line) => process.stderr.write(`[jobs] ${line}\n`) });
  const render = shell.available ? makeShellRenderer(shell, { onError: (error) => log.warn("page reader unavailable", { error }) }) : null;
  // Overture runs on the Rust DuckDB (no @duckdb/node-api in the Mac app).
  const overtureQuery = config.overture.enabled ? makeRustOvertureQuery({ memoryLimit: `${config.overture.memoryLimitMb}MB`, threads: config.overture.threads }) : null;
  // Outreach unsubscribe links point at the team's relay, so they work while every Mac is off (outreach-links.ts).
  // The window's whole team (status relayTeam): its key signs relay calls, its secret signs unsubscribe links.
  const teamNow = () => (windowStatus.relayTeam as Team | null) ?? null;
  const links = outreachLinks({ db: workerDatabase(), log, team: teamNow, relayUrl: () => teamNow()?.relayUrl ?? process.env.CLIMBOS_RELAY_URL ?? DEFAULT_RELAY });
  await links.refresh().catch(() => null);
  const models = localModels;
  const worker = buildWorker(config, workerDatabase(), log, {
    render,
    overtureQuery,
    outreachLinks: links.links,
    ...(directory ? { directoryDomain: (name: string) => directory!.model.companyDomain(name) } : {}),
    // The local AI models (stage 2b, topic clustering), as main.ts gives them.
    ...workerModelDeps(models, shell.available),
    // The business profile re-rank waits while this Mac's background work is paused (Admin › Devices), as main.ts.
    computePaused: async () => {
      const id = (windowStatus.team as { deviceId?: string } | null)?.deviceId;
      return id ? (await controlsFor((sql, params) => pg!.db.query(sql, params), id)).paused : false;
    },
  });
  closeWorker = worker.close;
  // Local compute (compute/, docs/local-compute-plan.md), started as main.ts does: the engine's paid calls reserve from
  // the team budget in the relay first (the window's own tasks have their own client, runtime.ts).
  localCompute = startLocalCompute({
    monitor: !RUST_OWNS.has("compute"),
    shell,
    query: (text, params) => pg!.db.query(text, params),
    db: workerDatabase(),
    team: teamNow,
    relayUrl: () => teamNow()?.relayUrl ?? process.env.CLIMBOS_RELAY_URL ?? DEFAULT_RELAY,
    dataDir: DATA_DIR,
    models: async () => ((await localModels?.view())?.models ?? []).filter((m) => m.installed).map((m) => m.name),
    log: (m) => process.stderr.write(`${m}\n`),
  });
  // Boost (compute/boost.ts): heavy Directory jobs get more threads and memory while this Mac is plugged in and idle.
  wireBoost(localCompute.compute, shell);
  const tasks = worker.taskList as Record<string, (payload: unknown, helpers: unknown) => Promise<unknown>>;
  if (directory) Object.assign(tasks, directory.tasks);
  if (data) Object.assign(tasks, data.tasks);
  // Website events and the unsubscribe pull run in the window (stage 5); the outreach engine here only needs the
  // links, worked out again every few minutes in case the team or relay changed.
  const linksTimer = setInterval(() => void links.refresh().catch(() => null), 5 * 60_000);
  linksTimer.unref?.();
  shell.on("job.run", (e: ShellEvent) => {
    const runId = String(e.runId);
    const name = String(e.task);
    const job = decodeWire(e.job) as { id: string; task_identifier: string; attempts: number; max_attempts: number; queue_name: string | null; key: string | null; run_at: string };
    const abort = new AbortController();
    jobAborts.set(runId, abort);
    void (async () => {
      const task = tasks[name];
      if (!task) throw new Error(`No task named ${name}`);
      await task(decodeWire(e.payload), {
        job: { ...job, run_at: new Date(job.run_at) },
        abortSignal: abort.signal,
        logger: { info: (m: string) => log.info(m), warn: (m: string) => log.warn(m), error: (m: string) => log.error(m), debug: () => {} },
        addJob: (identifier: string, payload: object, spec?: { queueName?: string; jobKey?: string }) =>
          pg!.db.query("select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, job_key => $4)", [identifier, JSON.stringify(payload), spec?.queueName ?? null, spec?.jobKey ?? null]),
      });
    })().then(
      () => shell.request("window.job.done", { runId }),
      (err: unknown) => {
        if (job.attempts >= job.max_attempts) reportError(err, { task: name, attempts: job.attempts });
        return shell.request("window.job.done", { runId, error: err instanceof Error ? err.message : String(err) });
      },
    ).catch(() => {}).finally(() => jobAborts.delete(runId));
  });
  // The worker's settings go with the list: the window builds its own share of the tasks (stage 5) with the same.
  const workerEnv = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"));
  await shell.request("window.jobs.register", { tasks: Object.keys(tasks), crontab: [...(data?.crontab ?? [])], env: workerEnv });
}

/** Starts once the window's database is open. */
async function start(): Promise<void> {
  if (started) return;
  started = true;
  windowStatus = await shell.request<Record<string, unknown>>("window.status");
  user = (windowStatus.user as LocalUser | null) ?? null;
  const keys = windowStatus.keys as WindowKeys;
  // Native PostgreSQL (1.5.00): the engine connects to its socket itself (the shell passes the address); on the PGlite
  // fallback it goes through the window as before (remote-pg.ts).
  pg = process.env.CLIMBOS_PG_SOCKET && windowStatus.db === "native"
    ? wrapLocalPg(await connectNative({ socketDir: process.env.CLIMBOS_PG_SOCKET, port: Number(process.env.CLIMBOS_PG_PORT ?? 5432), database: process.env.CLIMBOS_PG_DATABASE ?? "climbos", user: process.env.CLIMBOS_PG_USER ?? "climbos_app", mode: "pool", max: 4, idleMs: 10_000, applicationName: "climbos-engine" }))
    : remotePg(shell);
  const schemaCache: { current: SchemaCache } = { current: await loadSchema(pg.db) };
  const auth = await LocalAuth.open(pg, join(DATA_DIR, "auth-key.json"), "climbos-local");
  const storage = new LocalStorage(join(DATA_DIR, "storage"), "unused-signing-secret");
  setLaunch({ step: "opening_workspace", detail: "Opening the directory" });
  directory = await startupStep("opening_directory", 3 * MINUTE, () => openLocalDirectory({
    ...(process.env.CLIMBOS_SHELL === "tauri"
      ? { pickFile: () => shellPickFile("Choose contact data to import"), pickFolder: () => shellPickFolder("Choose a folder for big imports' working files") }
      : {}),
    dataDir: DATA_DIR,
    pg: pg!,
    storageRoot: join(DATA_DIR, "storage"),
    log: { info: (m, meta) => process.stderr.write(`[directory] ${m} ${JSON.stringify(meta ?? {})}\n`), warn: (m, meta) => process.stderr.write(`[directory] ${m} ${JSON.stringify(meta ?? {})}\n`) },
    enrich: {
      loadReacher: async () => {
        const cfg = await loadReacherConfig({ query: (text: string, params?: unknown[]) => pg!.db.query(text, params) } as unknown as Queryable, { ...process.env, ...appEnv(keys) });
        return cfg ? (email: string) => reacherVerify(email, cfg) : null;
      },
      searchService: async () => searchFor(workerDatabase(), { ...process.env, ...appEnv(keys) })(null),
    },
    // The AI clean-up after imports (directory/ai-clean/), as main.ts: local models through the shell, waiting while
    // the Mac is in use, on battery below 20% or short of memory.
    aiClean: {
      models: async () => (localModels && shell.available ? localModels.cleanModels() : null),
      throttle: { pausedBecause: () => aiCleanPausedBecause() },
      shareTitleVectors: (titles, vectors) => (shell.available ? new ValueVectors({ shell, dataDir: DATA_DIR, embed: async () => null }).addEmbedded("title", titles, vectors) : Promise.resolve(0)),
      modelsInstalled: async () => {
        const v = await localModels?.view().catch(() => null);
        if (!v) return null;
        const has = (kind: string) => v.models.some((m) => m.installed && m.forThisMac && MODEL_KIND[m.name] === kind);
        return { embed: has("embed"), entities: has("entities"), llm: has("llm") };
      },
    },
  }));
  data = await startupStep("opening_data_admin", 2 * MINUTE, () => openLocalData({
    pg: pg!,
    directory: directory!,
    dataDir: DATA_DIR,
    pgDir: join(DATA_DIR, "pg"),
    deviceName: async () => {
      const team = windowStatus.team as { deviceId?: string } | null;
      const r = await pg!.db.query<{ name: string }>("select name from climbos_team.devices where device_id = $1", [team?.deviceId ?? ""]).catch(() => null);
      return r?.rows[0]?.name ?? "This Mac";
    },
    log: { info: (m, meta) => process.stderr.write(`[data] ${m} ${JSON.stringify(meta ?? {})}\n`), warn: (m, meta) => process.stderr.write(`[data] ${m} ${JSON.stringify(meta ?? {})}\n`) },
    // Backup alerts as Mac notifications too; the weekly test restore waits for the Mac to be idle and plugged in.
    notify: shell.available ? (n) => shell.request("notify", n, 10_000).then(() => undefined) : undefined,
    mayRunBackground: idleAndPluggedIn(async () => localCompute?.compute.live()),
  }));
  localModels = new LocalModelsService({
    shell,
    dataDir: DATA_DIR,
    query: (text, params) => pg!.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
    log: (m) => process.stderr.write(`[models] ${m}\n`),
  });
  // The model manager, as main.ts: pinned and checksummed versions, the daily update check, gates on this Mac, switches
  // with rollback. It stays here with the model files (staging and switching move files with node:fs); the background
  // window reads the catalogue it saves (window/model-catalog.ts) so both use the same versions.
  modelManager = new ModelManager({
    models: localModels,
    shell,
    query: (text, params) => pg!.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
    hf: new HfClient((url, init) => fetch(url, init)),
    deviceId: () => ((windowStatus.team as { deviceId?: string } | null)?.deviceId ?? null),
    notify: shell.available ? (n) => shell.request("notify", n, 10_000).then(() => undefined) : undefined,
    log: (m) => process.stderr.write(`[models] ${m}\n`),
    readOnly: RUST_OWNS.has("models"),
  });
  await modelManager.load();
  localModels.catalog = modelManager;
  if (shell.available) modelManager.start();
  // The AI router (main's local AI): local models first, cloud AI held to the team's limits, as main.ts starts it, for
  // the AI this engine still runs (engine-api.ts's /__climbos/ai/). The window starts its own for its tasks (services.ts).
  startAiRouter({ shell, models: localModels, dataDir: DATA_DIR, db: pg.db, relay: () => localCompute?.budget ?? null, notify: shell.available ? (n) => shell.request("notify", n, 10_000).then(() => undefined) : undefined });
  if (shell.available) setProfileModels({ profile: localModels.profileModels, needs: localModels.needsModels, slot: localModels.runInSlot });
  // Release launch checks: import a file into the Directory and search it (directory/check.ts).
  if (process.env.CLIMBOS_DIRECTORY_CHECK) {
    const d = directory;
    void runDirectoryCheck(d, pg, process.env.CLIMBOS_DIRECTORY_CHECK, DATA_DIR).catch((e: unknown) => process.stderr.write(`[directory] check failed: ${String(e)}\n`));
  }
  // Smart search (docs/intelligence-reference.md "Search"), as main.ts: meaning and Qwen for the search boxes and ⌘K.
  const models = localModels;
  const values = new ValueVectors({ shell, dataDir: DATA_DIR, embed: (t) => models.embedForSearch(t) });
  const smartSearch = searchRpc({
    pg: pg!,
    values: shell.available ? values : null,
    embed: shell.available ? (t) => models.embedForSearch(t) : null,
    generate: shell.available ? (p, s, o) => models.generateForSearch(p, s, o) : null,
    directorySearch: directory.rpc.get("climbos_directory_search"),
    log: (m) => process.stderr.write(`[search] ${m}\n`),
  });
  if (shell.available && !RUST_OWNS.has("search")) {
    const background = new ValueVectors({ shell, dataDir: DATA_DIR, embed: (t) => models.embedValues(t) });
    const titles = directoryTitles(directory, DATA_DIR);
    valueIndexer = new ValueIndexer(
      background,
      {
        ...titles,
        small: async () => {
          const q = async (sql: string) => (await pg!.db.query<{ v: string }>(sql)).rows.map((r) => r.v);
          return {
            title: await q("select distinct role as v from public.contacts where role is not null and length(role) between 2 and 120 limit 200000"),
            signal: await q("select distinct title as v from public.company_signals limit 200000"),
            tender: await q("select distinct title as v from public.tenders limit 200000"),
          };
        },
      },
      // Loads e5 into the shell: only when the Mac is idle and plugged in, never in the first minutes (background-gate.ts).
      { canRun: async () => !(await backgroundWaitNow(models)) && !(await models.pausedBecause()) && (await models.switches()).search && (await models.models()).has.embed, log: (m) => process.stderr.write(`[search] ${m}\n`) },
    );
    valueIndexer.start();
  }
  const overrides = new Map([...directory.rpc, ...data.rpc, ...topicsRpc(pg!), ...smartSearch]);
  schemaCache.current = await loadSchema(pg.db);

  // What the interface asks this engine, with or without a local server.
  const answers = {
    pg: pg!,
    auth,
    storage,
    schema: () => schemaCache.current,
    publishableKey: PUBLISHABLE_KEY,
    secretKey: keys.secretKey,
    sessionAllowed: (sub: string) => user?.id === sub,
    rpcOverrides: overrides,
    // Every Supabase call goes to the window, except RPCs answered here (the Directory, Admin › Data).
    supabase: async (req: Request) => {
      const url = new URL(req.url);
      const rpcName = /^\/rest\/v1\/rpc\/([^/]+)$/.exec(url.pathname)?.[1];
      if (rpcName && overrides.has(decodeURIComponent(rpcName))) return null;
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => (headers[k] = v));
      const body = req.method === "GET" || req.method === "HEAD" ? null : new Uint8Array(await req.arrayBuffer());
      const out = await shell.request<{ status: number; headers: Record<string, string>; body: string | null }>(
        "window.fetch",
        { method: req.method, url: `${url.pathname}${url.search}`, headers, body: body?.length ? toBase64(body) : null },
        120_000,
      );
      const noBody = out.status === 204 || out.status === 304 || req.method === "HEAD";
      return new Response(noBody || !out.body ? null : (fromBase64(out.body) as Uint8Array<ArrayBuffer>), { status: out.status, headers: out.headers });
    },
    // The endpoints that need Node answer here (engine-api.ts); everything else (team, sync, devices, sign-out,
    // Admin › Websites) is the window's.
    localApi: async (method: string, path: string, body: unknown, caller: Caller): Promise<{ status: number; body: unknown }> =>
      (await engineEndpoints(method, path, body, caller, {
        pg: pg!,
        workerDb: workerDatabase,
        env: () => ({ ...process.env, ...appEnv(keys) }),
        dataDir: DATA_DIR,
        // Only removal and listing use the folder here; the window signs storage links with its own secret.
        storageSecret: () => "unused-signing-secret",
        sites: () => null,
        models: () => localModels,
        modelManager: () => modelManager,
        compute: () => localCompute,
        signOut: () => void shell.request("window.local-api", { method: "POST", path: "/__climbos/session/signout", body: {}, caller }).catch(() => {}),
        openUrl: (url) => void openInBrowser(url).catch((e: unknown) => process.stderr.write(`[connections] couldn't open the browser: ${e instanceof Error ? e.message : String(e)}\n`)),
        connectServed: () => true,
        launch: () => launch,
        log: (line) => process.stderr.write(`${line}\n`),
      })) ?? shell.request<{ status: number; body: unknown }>("window.local-api", { method, path, body, caller }, 60_000),
  };

  if (BUNDLE) {
    // No local web server (stage 5, step 1): the shell serves the bundle on climbos:// and passes this engine's
    // endpoints and RPCs to `app.request`; the worker's tasks reach Supabase through ENGINE_INTERNAL_URL.
    appHandler = createLocalHandler(answers);
    routeInternalFetch(ENGINE_INTERNAL_URL, (req) => appHandler!.handle(req));
    baseUrl = APP_SCHEME_ORIGIN;
    const html = readFileSync(join(BUNDLE, "index.html"), "utf8");
    rpc.emit({ event: "app_ui", root: BUNDLE, csp: contentSecurityPolicy(html, webServerEnv().SENTRY_DSN, { scheme: true }), rpc: [...overrides.keys()] });
    process.stderr.write(`[engine] window mode: interface on ${APP_SCHEME_ORIGIN}, no local server\n`);
    // Checks only (scripts/window-check.mjs drives two Macs' data over HTTP with the secret key): the local server too.
    if (process.env.CLIMBOS_LOCAL_SERVER === "1") {
      server = await startLocalServer({ ...answers, nextPort: () => null, ui: null, currentUser: () => user, startupStatus: () => launch.detail ?? "Starting" });
      process.stderr.write(`[engine] window mode: local server at ${server.baseUrl} (CLIMBOS_LOCAL_SERVER=1, for checks)\n`);
    }
  } else {
    // A Next.js or hybrid build: its server talks to the local server on 127.0.0.1.
    server = await startupStep("starting_local_server", MINUTE, () => startLocalServer({ ...answers, nextPort: () => webPort, ui: null, currentUser: () => user, startupStatus: () => launch.detail ?? "Starting" }));
    baseUrl = server.baseUrl;
    process.stderr.write(`[engine] window mode: local server at ${server.baseUrl}\n`);
  }
  await startupStep("starting_web", 2 * MINUTE, () => startWeb(keys));
  await startupStep("starting_jobs", 2 * MINUTE, () => serveJobs(keys)).catch((e: unknown) => rpc.emit({ event: "error", message: `Background jobs couldn't start: ${e instanceof Error ? e.message : String(e)}` }));
  // macOS notifications for this Mac's person: High and Very High alerts, through the shell (alert-notifier.ts).
  if (shell.available && !RUST_OWNS.has("alerts")) {
    stopAlerts = startAlertNotifier({
      query: (text, params) => pg!.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
      shell,
      userId: () => (shuttingDown ? null : (user?.id ?? null)),
      log: (m) => process.stderr.write(`[alerts] ${m}\n`),
    });
  }
  // The window's facts this process reads (the sending lease for "Check now", the team for the relay), kept fresh.
  const refresh = setInterval(() => {
    if (shuttingDown) return clearInterval(refresh);
    void shell.request<Record<string, unknown>>("window.status", {}, 10_000).then((s) => (windowStatus = s)).catch(() => {});
  }, 20_000);
  // The window may have reached "ready" (or the sign-in screen) while the interface started.
  windowStatus = await shell.request<Record<string, unknown>>("window.status");
  user = (windowStatus.user as LocalUser | null) ?? user;
  if (uiReady) setLaunch((windowStatus.launch as LaunchProgress | undefined) ?? launch);
}

// A launch check of the page reader (page-reader.ts), when asked for.
if (shell.available && process.env.CLIMBOS_PAGE_READER_CHECK) {
  void runPageReaderCheck(shell, process.env.CLIMBOS_PAGE_READER_CHECK, DATA_DIR).catch((e: unknown) => process.stderr.write(`[page reader] check failed: ${String(e)}\n`));
}

// The window may already be running (an engine restart): ask it once.
void shell
  .request<Record<string, unknown>>("window.status", {}, 10_000)
  .then((s) => {
    if (s.launch) launch = s.launch as LaunchProgress;
    if (s.keys) return start();
  })
  .catch(() => {});

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  stopAlerts?.();
  shell.close();
  for (const a of jobAborts.values()) a.abort();
  closeWorker?.();
  valueIndexer?.stop();
  await modelManager?.stop().catch(() => {});
  localCompute?.stop();
  data?.close();
  await directory?.close().catch(() => {});
  await helpers.stopAll();
  await server?.close().catch(() => {});
  await flushErrorTracking();
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
