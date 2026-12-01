import { controlsFor } from "./compute/controls";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getHeapStatistics, writeHeapSnapshot } from "node:v8";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { readConfig } from "../../../worker/src/config";
import { CRONTAB, QUEUES } from "../../../worker/src/crontab";
import { startAlertNotifier } from "./alert-notifier";
import { createDatabase, type Queryable } from "../../../worker/src/db";
import { createLog } from "../../../worker/src/log";
import { buildWorker } from "../../../worker/src/setup";
import { setProfileModels } from "../../../worker/src/profiles";
import { loadReacherConfig } from "../../../worker/src/platform-keys";
import { searchFor } from "../../../worker/src/search";
import { reacherVerify } from "@climbos/leads";
import { openLocalDirectory, type LocalDirectory } from "./directory";
import { useShell } from "./directory/host";
import { makeRustOvertureQuery } from "./directory/overture";
import { runDirectoryCheck } from "./directory/check";
import { openLocalData, type LocalData } from "./data";
import { HelperRegistry } from "./helpers";
import { traceSlowStatements } from "./perf-trace";
import { startAnalyzer } from "./analyze";
import { JobRunner } from "./jobs";
import { CloudRelay, DEFAULT_RELAY } from "./sync/cloud";
import { SyncCenter, syncCenterApi } from "./sync/center";
import { nodeDownloads } from "./sync/center-downloads";
import { LanSync } from "./sync/lan";
import { shellMdns } from "./sync/mdns";
import { makeShellRenderer, runPageReaderCheck } from "./page-reader";
import { createShellClient } from "./shell";
import { MODELS } from "@climbos/leads/models";
import { LocalModelsService } from "./models/service";
import { topicsRpc } from "./topics-rpc";
import { modelsApi } from "./models/api";
import { ModelManager } from "./models/manager";
import { HfClient } from "../../../../packages/plan/src/ai/manager";
import { startAiRouter } from "./models/router-start";
import { aiAdminView, saveAiSettings } from "./models/ai-admin";
import { installSync, pendingCount } from "./sync/store";
import { loadTeam, newDeviceId, newTeam, PairingCodes, saveTeam, type Team } from "./sync/team";
import { LocalAuth } from "./local-supabase/auth";
import { openLocalPg, type LocalPg } from "./local-supabase/pg";
import { loadSchema, type SchemaCache } from "./local-supabase/schema";
import { startLocalServer, type LocalServer } from "./local-supabase/server";
import { LocalStorage } from "./local-supabase/storage";
import { admitToTeam, IS_TEAM_ADMIN_SQL } from "./team-roles";
import type { EngineStatus, LaunchProgress, LocalUser } from "./protocol";
import { startupStep } from "./startup-steps";
import { serveRpc } from "./rpc";
import { SyncController } from "./sync";
import { flushErrorTracking, reportProblem, startErrorTracking, webServerEnv } from "./error-tracking";
import { Account, SIGNED_OUT_NOTICE } from "./account/account";
import { AuthService, defaultAuthUrl, type Role, type TeamBundle } from "./account/convex";
import { applyTeamRole, linkLocalPerson } from "./account/local-person";
import { teamApi } from "./account/team-api";
import { leadsApi } from "./desktop-api/leads";
import { bundleOf } from "./account/team-setup";
import { outreachApi } from "./desktop-api/outreach";
import { aiApi } from "./desktop-api/ai";
import { engageApi, isEngagePath } from "./desktop-api/engage";
import { openInBrowser } from "./account/google-signin";
import { desktopApi } from "./desktop-api";
import { siteIntent } from "./site";
import { HttpSiteRelay } from "./site/relay";
import { outreachLinks } from "./outreach-links";
import { startLocalCompute } from "./compute";
import { searchRpc } from "./search/rpc";
import { ValueIndexer, ValueVectors } from "./search/values";
import { directoryTitles } from "./search/directory-titles";

// The climbOS engine: one Node process that owns the local database (Postgres
// in-process, with the web app's migrations), a local stand-in for Supabase,
// the web app's own server, sync, jobs and helper processes. The Tauri shell
// starts it, talks to it over stdin/stdout, and stops it on quit
// (docs/Plan.md 10.4 and 10.16).

// stdout carries messages to the app; anything a library prints goes to stderr instead.
console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);

declare const __CLIMBOS_APP_VERSION__: string;
// The version people see (apps/mac/VERSION, baked in by scripts/build-engine.mjs); the shell's is Tauri's semver form.
const VERSION = typeof __CLIMBOS_APP_VERSION__ === "string" ? __CLIMBOS_APP_VERSION__ : (process.env.CLIMBOS_VERSION ?? "0.0.0");
const DATA_DIR = process.env.CLIMBOS_DATA_DIR ?? join(homedir(), "Library", "Application Support", "app.climbos.climbOS");
// Shared with the worker tasks and the interface server: Common Crawl's rank index lives under it (<data dir>/commoncrawl).
process.env.CLIMBOS_DATA_DIR ??= DATA_DIR;
// dist-engine/main.mjs sits in apps/mac during development and in the app's resources when installed.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = existsSync(join(ROOT, "migrations")) ? join(ROOT, "migrations") : join(ROOT, "..", "..", "supabase", "migrations");
const WEB_SERVER = join(ROOT, "dist-web", "apps", "web", "server.js");
const PUBLISHABLE_KEY = "sb_publishable_climbos_local";
const startedAt = Date.now();
// Crash and error reports (Sentry), when this build has a DSN; first, so start-up failures are caught too.
await startErrorTracking();

mkdirSync(DATA_DIR, { recursive: true });
const HELPER_PIDS = join(DATA_DIR, "helpers.json");
// Helpers a crash left running are stopped before anything else starts.
HelperRegistry.stopLeftovers(HELPER_PIDS);
const helpers = new HelperRegistry(HELPER_PIDS);

let pg: LocalPg | null = null;
let server: LocalServer | null = null;
let schema: SchemaCache | null = null;
let auth: LocalAuth | null = null;
let user: LocalUser | null = null;
let webPort: number | null = null;
let launch: LaunchProgress = { step: "starting", detail: "Starting the engine" };
/** Why start-up stopped, once it has (failStartup). */
let startupError: string | null = null;
const MINUTE = 60_000;
let shuttingDown = false;
let pending = 0;
let jobs: JobRunner | null = null;
const TEAM_FILE = join(DATA_DIR, "team.json");
const DEVICE_FILE = join(DATA_DIR, "device.json");
const DEVICE_NAME = hostname().replace(/\.local$/, "");
let team: Team | null = loadTeam(TEAM_FILE) ?? (process.env.CLIMBOS_TEAM_JSON ? (JSON.parse(process.env.CLIMBOS_TEAM_JSON) as Team) : null);
let lan: LanSync | null = null;
let cloud: CloudRelay | null = null;
const relayUrl = () => team?.relayUrl ?? process.env.CLIMBOS_RELAY_URL ?? DEFAULT_RELAY;
let isSender = false;
/** Holds the team's sending lease right now: only then does scheduled outside-world work run here. */
let holdsLease = false;
let leaseHolder: string | null = null;
/** The cloud device: never the chosen sender, takes over sending while the chosen Mac is away (owner rule: always a cloud fallback). */
const STANDBY = process.env.CLIMBOS_STANDBY === "1";
/** No interface: the cloud device runs only sync and jobs. */
const HEADLESS = process.env.CLIMBOS_HEADLESS === "1";
// LanSync still answers pairing requests; people no longer pair (they sign in with Google), so no code is ever shown.
const codes = new PairingCodes();
let closeWorker: (() => void) | null = null;
let directory: LocalDirectory | null = null;
/** Admin › Data (data/): its RPCs, jobs and hourly housekeeping. */
let data: LocalData | null = null;
/** First-party website intent (site/): pulls each site's events from the relay, and Admin › Websites' endpoints. */
let sites: ReturnType<typeof siteIntent> | null = null;
/** Local compute phase 1 (compute/): the idle monitor, capability report and the team budget for paid calls. */
let localCompute: ReturnType<typeof startLocalCompute> | null = null;

let sync = new SyncController({ transport: null, pendingChanges: () => pending });
/** The top bar's sync icon and popup (sync/center.ts). */
let center: SyncCenter | null = null;

// ---------------------------------------------------------------- Google sign-in (account/)

/** For development and automated tests only: "Name <email>" signs in without Google. */
const DEV_USER = /^(.+?)\s*<([^>]+)>$/.exec(process.env.CLIMBOS_DEV_USER ?? "");
/** People sign in with Google on every computer with a window; the headless cloud device has no person. */
const NEEDS_SIGNIN = !HEADLESS && !DEV_USER;
const authService = new AuthService(defaultAuthUrl());

const account = new Account({
  service: authService,
  identityFile: join(DATA_DIR, "identity.json"),
  deviceId: () => deviceId(),
  deviceName: DEVICE_NAME,
  localTeamId: () => team?.teamId ?? null,
  localBundle: () => (team ? bundleOf(team, relayUrl()) : null),
  setLaunch: (p) => setLaunch(p),
  joinTeam: (bundle) => joinTeam(bundle),
  createTeam: async () => {
    if (team) throw new Error("This computer is already in a team.");
    const keys = localKeys();
    team = newTeam(deviceId(), keys.connectionsKey, keys.unsubscribeSecret, process.env.CLIMBOS_RELAY_URL ?? DEFAULT_RELAY);
    saveTeam(TEAM_FILE, team);
    await pg!.db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, true) on conflict (device_id) do nothing", [team.deviceId, DEVICE_NAME]);
    lan?.setTeam(team);
    return bundleOf(team, relayUrl());
  },
  linkPerson: async (person) => {
    if (!auth || !pg) throw new Error("climbOS is still starting.");
    user = await linkLocalPerson(pg.db, auth, user, person);
    rpc.emit({ event: "focus" });
  },
  applyOwnRole: async (role: Role) => {
    if (user && pg) await applyTeamRole(pg.db, user.id, role);
  },
  clearPerson: () => {
    const was = user;
    user = null;
    // The web app's sessions for them stop working (sessionAllowed below); their refresh tokens too.
    if (was && auth) void auth.signOut(was.id).catch(() => {});
    // Signed back in while running: open the web app again.
    void account.waitForSignIn().then(() => {
      if (webPort) setLaunch({ step: "ready" });
    });
  },
  showSignIn: () => rpc.emit({ event: "show_launch" }),
  uploadedTeam: {
    get: async () => (pg ? ((await pg.db.query<{ value: string }>("select value from climbos_local.settings where key = 'auth_team_uploaded'")).rows[0]?.value ?? null) : null),
    set: async (teamId) => {
      if (pg) await setSetting("auth_team_uploaded", teamId);
    },
  },
});

/** Signed in (or a development/headless run that doesn't sign in): only then does this computer sync and send. */
const signedIn = () => !NEEDS_SIGNIN || account.identity !== null;

/**
 * Joins the team whose bundle the sign-in service handed out (what pairing
 * used to do): saves it with this computer's device id, forgets this
 * computer's own starting rows, and copies the team's data.
 */
async function joinTeam(bundle: TeamBundle): Promise<void> {
  if (team) throw new Error("This computer is already in a team.");
  const id = deviceId();
  setLaunch({ step: "joining_team", detail: "Joining your team" });
  team = { teamId: bundle.teamId, teamKey: bundle.teamKey, connectionsKey: bundle.connectionsKey, unsubscribeSecret: bundle.unsubscribeSecret, deviceId: id, ...(bundle.relayUrl ? { relayUrl: bundle.relayUrl } : {}) };
  // This computer's own starting rows mustn't overwrite the team's: forget them and take the team's.
  await pg!.db.exec("delete from climbos_sync.changes; delete from climbos_sync.versions; update climbos_sync.state set baseline_done = true");
  saveTeam(TEAM_FILE, team);
  lan!.setTeam(team);
  setLaunch({ step: "joining_team", detail: "Looking for your team on this network and in the climbOS cloud" });
  const t0 = Date.now();
  while (lan!.teammates().length === 0 && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 250));
  setLaunch({ step: "joining_team", detail: "Copying your team's data" });
  let copied = 0;
  for (;;) {
    const before = copied;
    const r = await lan!.pullAll();
    copied += r.applied;
    copied += (await cloud!.round().catch(() => ({ applied: 0 }))).applied;
    setLaunch({ step: "joining_team", detail: `Copying your team's data · ${copied.toLocaleString("en-US")} changes` });
    if (copied === before) break;
  }
  await pg!.db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, false) on conflict (device_id) do nothing", [id, DEVICE_NAME]);
}

// ---------------------------------------------------------------- requests to the shell (page reader, mDNS) and native dialogs

/** The Tauri shell's own services (shell.ts): the page reader and mDNS. Unavailable without the shell. */
const shell = createShellClient((line) => process.stdout.write(line), process.env.CLIMBOS_SHELL === "tauri");
/** The local AI models for enrichment (stage 2b), once the database is open. */
let localModels: LocalModelsService | null = null;
/** The model manager (Admin › Local AI models): versions, update checks, gates on this Mac, switches and rollbacks. */
let modelManager: ModelManager | null = null;
const MODEL_KIND: Record<string, string> = Object.fromEntries(MODELS.map((m) => [m.name, m.kind]));

/**
 * Why the Directory's AI clean-up waits before its next model batch: the models' own rules (battery below 20%, memory
 * pressure), then the person using the Mac (input in the last 5 seconds, from the shell's idle monitor).
 */
async function aiCleanPausedBecause(): Promise<string | null> {
  const why = (await localModels?.pausedBecause().catch(() => null)) ?? null;
  if (why) return why;
  const live = await localCompute?.compute.live().catch(() => null);
  const idle = live?.reading.hidIdleMs;
  return typeof idle === "number" && idle < 5000 ? "You're using the Mac: model work waits until it's quiet for a few seconds." : null;
}
// Smart search's value vectors (search/values.ts), filled in the background.
let valueIndexer: ValueIndexer | null = null;
// The Directory's DuckDB, readers and search index are the shell's too (directory/host.ts, stage 2).
useShell(shell);
// The app closed its end (it quit or crashed): nothing more can be sent, and the engine is stopping anyway.
process.stdout.on("error", () => shell.close("The app has closed."));

/** With CLIMBOS_PERF_TRACE=1: how long the event loop is held up (a held-up loop is a stuttering window). */
const loopDelay = process.env.CLIMBOS_PERF_TRACE === "1" ? monitorEventLoopDelay({ resolution: 10 }) : null;
loopDelay?.enable();

const pickRequests = new Map<string, (path: string | null) => void>();

/** Asks the Tauri shell for its native Open panel; resolves with the chosen path, or null when cancelled. */
function shellPickFile(title: string): Promise<string | null> {
  const requestId = randomBytes(8).toString("hex");
  return new Promise((resolve) => {
    pickRequests.set(requestId, resolve);
    process.stdout.write(`${JSON.stringify({ event: "pick_file", requestId, title, extensions: ["csv", "tsv", "txt", "sql", "gz", "db", "sqlite", "sqlite3", "xlsx", "json", "ndjson", "jsonl", "parquet"] })}\n`);
  });
}

function deviceId(): string {
  if (team) return team.deviceId;
  if (existsSync(DEVICE_FILE)) return (JSON.parse(readFileSync(DEVICE_FILE, "utf8")) as { deviceId: string }).deviceId;
  const id = newDeviceId();
  writeFileSync(DEVICE_FILE, JSON.stringify({ deviceId: id }));
  return id;
}

const rpc = serveRpc(
  process.stdin,
  process.stdout,
  {
    ping: () => "pong",
    // The shell's answers to page-reader and mDNS requests, and its streamed mDNS events (shell.ts).
    ...shell.handlers,
    /** The shell's answer to a pick_file request. */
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
    launch: (): LaunchProgress => (startupError ? { ...launch, error: startupError } : launch),
    "sync.state": () => sync.current,
    "sync.retry": () => {
      sync.retryNow();
      return sync.current;
    },
    "user.get": () => user,
    "team.get": () => (team ? { teamId: team.teamId, deviceId: team.deviceId, isSender } : null),
    /** The sign-in screen's Sign in with Google (and Use a different Google account): progress and outcome arrive as launch steps. */
    "auth.google": () => {
      if (!pg || !auth) throw new Error("climbOS is still starting.");
      account.start();
      return launch;
    },
    "auth.cancel": () => {
      account.cancel();
      return null;
    },
    /** A one-time address that opens the web app signed in as this computer's user. */
    "launch.url": (p) => {
      if (!server || !user) throw new Error("climbOS isn't ready yet.");
      // CLIMBOS_DEV_NEXT (development only) opens another page first.
      const next = String((p as { next?: string } | undefined)?.next ?? process.env.CLIMBOS_DEV_NEXT ?? "/app");
      return `${server.baseUrl}/__climbos/launch?token=${server.newLaunchToken()}&next=${encodeURIComponent(next)}`;
    },
    /** Memory figures for scripts/perf-check.mjs (process and V8 heap), and how long the event loop was held up since the last call. */
    "perf.memory": () => {
      const loop = loopDelay ? { p50: loopDelay.percentile(50) / 1e6, p99: loopDelay.percentile(99) / 1e6, max: loopDelay.max / 1e6 } : null;
      loopDelay?.reset();
      return { ...process.memoryUsage(), heap: getHeapStatistics(), loop };
    },
    /** A V8 heap snapshot in the data folder, for scripts/perf-check.mjs --heap (CLIMBOS_PERF_TRACE=1 only: it pauses the engine for seconds). */
    "perf.snapshot": () => {
      if (process.env.CLIMBOS_PERF_TRACE !== "1") throw new Error("Heap snapshots need CLIMBOS_PERF_TRACE=1.");
      return writeHeapSnapshot(join(DATA_DIR, `engine-${Date.now()}.heapsnapshot`));
    },
    shutdown: () => {
      setImmediate(() => void shutdown(0));
      return "stopping";
    },
  },
  () => void shutdown(0),
);

sync.onChange((state) => rpc.emit({ event: "sync", state }));

/**
 * Start-up stopped: said on stderr, sent to the window, and kept, so a launch page that loads after the event (or
 * missed it) still shows it from the `launch` request instead of "Starting" forever.
 */
function failStartup(message: string): void {
  startupError = message;
  process.stderr.write(`[engine] start-up failed: ${message}\n`);
  rpc.emit({ event: "error", message });
}

function setLaunch(next: LaunchProgress) {
  launch = next;
  rpc.emit({ event: "launch", ...next });
  if (next.step === "ready") rpc.emit({ event: "ready", status: status() });
}

function dirSize(dir: string): number {
  let total = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      total += e.isDirectory() ? dirSize(p) : statSync(p).size;
    }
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
    pendingChanges: pending,
    startedAt,
    helpers: helpers.list(),
    baseUrl: server?.baseUrl ?? null,
    user,
  };
}

/**
 * Makes `u` this computer's user and puts them on the team (one role for the
 * whole team, migration 20261201060000): on a brand-new database the first
 * person becomes the Owner, because the Mac app is only used by our own team
 * (docs/Plan.md 10.0); later people become Members (or the role an Owner or
 * Admin added their email with) until an Owner or Admin changes it in
 * Settings › Team.
 */
async function adopt(u: LocalUser): Promise<LocalUser> {
  await setSetting("local_user", JSON.stringify(u));
  await admitToTeam(pg!.db, u.id);
  return u;
}

async function setSetting(key: string, value: string) {
  await pg!.db.query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, value]);
}

type LocalKeys = { secretKey: string; storageSecret: string; connectionsKey: string; unsubscribeSecret: string };

/** Keys this computer generates once: the local service key, storage link signing, and the web app's CONNECTIONS_KEY and UNSUBSCRIBE_SECRET. */
function localKeys(): LocalKeys {
  const file = join(DATA_DIR, "local-keys.json");
  const saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<LocalKeys>) : {};
  const keys: LocalKeys = {
    secretKey: saved.secretKey ?? `sb_secret_${randomBytes(24).toString("base64url")}`,
    storageSecret: saved.storageSecret ?? randomBytes(32).toString("base64url"),
    connectionsKey: saved.connectionsKey ?? randomBytes(32).toString("base64"),
    unsubscribeSecret: saved.unsubscribeSecret ?? randomBytes(32).toString("base64url"),
  };
  if (JSON.stringify(saved) !== JSON.stringify(keys)) writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

/** What the web app and the worker read from their environment, pointed at this computer. */
function appEnv(keys: LocalKeys): Record<string, string> {
  return {
    SUPABASE_URL: server!.baseUrl,
    SUPABASE_SECRET_KEY: keys.secretKey,
    // The team's, so every Mac can open connections and unsubscribe links the others made.
    CONNECTIONS_KEY: team?.connectionsKey ?? keys.connectionsKey,
    UNSUBSCRIBE_SECRET: team?.unsubscribeSecret ?? keys.unsubscribeSecret,
    APP_URL: server!.baseUrl,
  };
}

/** The worker's database interface over this computer's PGlite. */
function workerDatabase() {
  return createDatabase((fn) => pg!.db.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) } as Queryable)));
}

/** Runs the worker's task list (apps/worker) on the local database. */
async function startJobs(keys: LocalKeys): Promise<void> {
  const env = {
    ...process.env,
    ...appEnv(keys),
    // Required by the worker's settings check; the Mac app doesn't use a network database.
    DATABASE_URL: "postgres://localhost/climbos-local",
    WORKER_CONCURRENCY: "4",
    // Pages that scripts build are read by the app's own page reader (page-reader.ts), not a headless Chrome.
    CLIMBOS_RENDER: "off",
  };
  const config = readConfig(env);
  const log = createLog({ level: config.logLevel, write: (line) => process.stderr.write(`[jobs] ${line}\n`) });
  const db = workerDatabase();
  // Outreach unsubscribe links point at the team's relay, so they work while every Mac is off (outreach-links.ts).
  const links = outreachLinks({ db, log, team: () => team, relayUrl });
  await links.refresh().catch(() => null);
  // Pages that scripts build: a hidden app window renders them (the shell's page reader); without the shell, plain reads only.
  const render = shell.available ? makeShellRenderer(shell, { onError: (error) => log.warn("page reader unavailable", { error }) }) : null;
  // Enrichment's website lookup asks the Parquet Directory (merged companies) instead of directory_people.
  // The local AI models (stage 2b): after a website is read, and for news headlines the rules can't place; each step has its switch.
  const models = localModels;
  // Overture runs on the Rust DuckDB (no @duckdb/node-api in the Mac app).
  const overtureQuery = config.overture.enabled ? makeRustOvertureQuery({ memoryLimit: `${config.overture.memoryLimitMb}MB`, threads: config.overture.threads }) : null;
  // feat/ai-profiles: company profiles and job-post needs use the Mac's models through this provider (rules only without it).
  if (models && shell.available) setProfileModels({ profile: models.profileModels, needs: models.needsModels, slot: models.runInSlot });
  const worker = buildWorker(config, db, log, {
    render,
    overtureQuery,
    outreachLinks: links.links,
    ...(directory ? { directoryDomain: (name: string) => directory!.model.companyDomain(name) } : {}),
    ...(models && shell.available
      ? {
          refineFacts: models.refineFacts,
          classifyHeadlines: models.classifyHeadlines,
          intel: { embed: models.embedForTopics, localProblems: models.suggestProblems },
          topics: { embed: models.embedForCompanies, knn: models.knn, label: models.labelGroup },
          businessProfile: { models: models.businessProfileModels() },
        }
      : {}),
    // The business profile re-rank waits while this Mac's background work is paused (Admin › Devices).
    computePaused: async () => {
      const id = team?.deviceId;
      return id ? (await controlsFor((sql, params) => pg!.db.query(sql, params), id)).paused : false;
    },
  });
  closeWorker = worker.close;
  // Local compute (compute/, docs/local-compute-plan.md): paid calls reserve from the team budget in the relay first.
  localCompute = startLocalCompute({
    shell,
    query: (text, params) => pg!.db.query(text, params),
    db,
    team: () => team,
    relayUrl,
    dataDir: DATA_DIR,
    models: async () => ((await localModels?.view())?.models ?? []).filter((m) => m.installed).map((m) => m.name),
    log: (m) => process.stderr.write(`${m}\n`),
  });
  // Directory jobs work on the Parquet directory on this computer (directory/) instead of Postgres: imports,
  // dataset deletions, enrichment of the merged records, rebuilds after a trust change, adding matching people to leads.
  if (directory) Object.assign(worker.taskList as Record<string, unknown>, directory.tasks);
  // Admin › Data's jobs (data/) and its hourly housekeeping.
  if (data) Object.assign(worker.taskList as Record<string, unknown>, data.tasks);
  // Website events: only the Mac holding the sending lease runs cron, so one Mac pulls each site's queue.
  sites = siteIntent({ db, relay: new HttpSiteRelay(() => team, relayUrl), log, pulls: () => holdsLease, relayUrl });
  Object.assign(worker.taskList as Record<string, unknown>, sites.tasks);
  Object.assign(worker.taskList as Record<string, unknown>, links.tasks);
  jobs = new JobRunner(pg!.db, worker.taskList as never, log, { crontab: [...CRONTAB.split("\n"), ...(data?.crontab ?? []), ...sites.crontab, ...links.crontab], concurrency: config.concurrency, cronEnabled: async () => {
    await leaseTick();
    return holdsLease;
  } });
  await jobs.start();
  await jobs.add("sweep_job_requests", {}, { jobKey: "sweep_job_requests", queue: QUEUES.maintenance });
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

async function startWeb(keys: LocalKeys): Promise<void> {
  if (!existsSync(WEB_SERVER)) {
    rpc.emit({ event: "error", message: "The web app isn't built yet. Run: pnpm --filter @climbos/mac web:build" });
    setLaunch({ step: "starting_web", detail: "Waiting for the web app to be built (pnpm --filter @climbos/mac web:build)" });
    return;
  }
  const port = await freePort();
  setLaunch({ step: "starting_web", detail: "Starting the climbOS interface" });
  // A small young generation, as the shell gives the engine (src-tauri/src/lib.rs ENGINE_NODE_FLAGS).
  const child = helpers.start("web app", process.execPath, ["--max-semi-space-size=4", WEB_SERVER], {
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
      // The bundled server's packages are real copies (the app bundle can't hold pnpm's symlinks); this is where Node finds their dependencies.
      NODE_PATH: join(ROOT, "dist-web", "node_modules", ".pnpm", "node_modules"),
    },
  });
  child.once("exit", (code) => {
    webPort = null;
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
}

/** /__climbos/ endpoints for the web UI: the sync indicator and Admin › Devices. */
async function localApi(method: string, path: string, body: unknown, caller: { role: string; claims: { sub?: string } }): Promise<{ status: number; body: unknown }> {
  if (caller.role !== "authenticated" || !caller.claims.sub) return { status: 401, body: { message: "Sign in first." } };
  // Area endpoints for the desktop bundle (desktop-api/): each answers its own /__climbos/<area>/… paths, else null.
  const leads = await leadsApi(method, path, body, { db: pg!.db });
  if (leads) return leads;
  // Admin › Websites: relay status and "Check now" (site/index.ts), Owner and Admins.
  if (sites && path.startsWith("/__climbos/sites/")) {
    const r = await sites.api(method, path, body, async () => (await pg!.as("authenticated", caller.claims as Record<string, unknown>, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]?.ok === true);
    if (r) return r;
  }
  // Engage and Understand's service-role writes (desktop-api/engage.ts).
  if (isEngagePath(path)) return engageApi(method, path, body, caller, pg!);
  // Settings and Admin in the desktop bundle (desktop-api/): admin secrets, account deletion, one-click connections.
  const desktop = await desktopApi(method, path, body, caller, {
    pg: pg!,
    removeFiles: (bucket, paths) => void new LocalStorage(join(DATA_DIR, "storage"), localKeys().storageSecret).remove(bucket, paths),
    listFiles: (bucket, prefix) => new LocalStorage(join(DATA_DIR, "storage"), localKeys().storageSecret).list(bucket, prefix),
    env: () => ({ ...process.env, ...appEnv(localKeys()) }),
    signOut: () => void account.signOut(),
    openUrl: (url) => void openInBrowser(url).catch((e: unknown) => process.stderr.write(`[connections] couldn't open the browser: ${e instanceof Error ? e.message : String(e)}\n`)),
  });
  if (desktop) return desktop;
  const online = new Set(lan?.teammates().map((p) => p.deviceId) ?? []);
  // Settings › Team (account/team-api.ts): the team list and changes, through the sign-in service.
  if (path === "/__climbos/team" || path.startsWith("/__climbos/team/")) {
    return teamApi(method, path, body, {
      service: authService,
      identity: () => account.identity,
      db: pg!.db,
      onSignedOut: () => void account.signedOutByService(),
      onOwnRole: (role) => void account.ownRoleChanged(role),
    });
  }
  // Outreach in the desktop bundle (desktop-api/outreach.ts).
  const outreach = await outreachApi(method, path, { env: process.env, connectServed: () => existsSync(join(dirname(WEB_SERVER), "next-server.js")) });
  if (outreach) return outreach;
  // AI for the desktop window (desktop-api/ai.ts): runs a feature with the workspace's key.
  if (path.startsWith("/__climbos/ai/")) {
    const out = await aiApi(method, path, body, caller, { pg: pg!, db: workerDatabase(), env: () => ({ ...process.env, ...appEnv(localKeys()) }), log: (m, d) => process.stderr.write(`[ai] ${m} ${d ?? ""}\n`) });
    if (out) return out;
  }
  // The account menu's Sign out (through the web app's /auth/sign-out): answered first, then the window goes to the sign-in screen.
  if (method === "POST" && path === "/__climbos/session/signout") {
    setTimeout(() => void account.signOut(), 50);
    return { status: 200, body: { ok: true } };
  }
  // The sync center: status, item lists, Sync now, Retry, Pause and diagnostics (sync/center.ts).
  const sc = await syncCenterApi(center, method, path, body, caller);
  if (sc) return sc;
  if (method === "GET" && path === "/__climbos/sync") {
    const size = await pg!.db.query<{ n: number }>("select count(*)::int as n from climbos_team.devices where device_id <> $1", [team?.deviceId ?? ""]);
    return {
      status: 200,
      body: { state: sync.current, pending, teammates: size.rows[0]!.n, teammatesOnline: online.size, isSender, sendingHere: holdsLease, leaseHolder, cloud: { ok: cloud?.lastError === null && cloud?.lastOk !== null, lastOk: cloud?.lastOk ?? null, error: cloud?.lastError ?? null } },
    };
  }
  // Owner or Admin (one team role, migration 20261201060000).
  const isOwner = async () => {
    const r = await pg!.as("authenticated", caller.claims as Record<string, unknown>, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL));
    return r.rows[0]?.ok === true;
  };
  if (method === "GET" && path === "/__climbos/devices") {
    const r = await pg!.db.query<{ device_id: string; name: string; is_sender: boolean; added_at: string; last_seen: string | null }>(
      "select d.device_id, d.name, d.is_sender, d.added_at::text, s.at::text as last_seen from climbos_team.devices d left join climbos_sync.seen s using (device_id) order by d.added_at",
    );
    return {
      status: 200,
      body: { canManage: await isOwner(), thisDevice: team?.deviceId ?? null, devices: r.rows.map((d) => ({ ...d, online: d.device_id === team?.deviceId || online.has(d.device_id) })) },
    };
  }
  // Admin › Local AI models: the catalogue, downloads, checks, updates, rollbacks, overrides and the step switches (Owners and Admins change them).
  if (path === "/__climbos/models" || path.startsWith("/__climbos/models/")) {
    if (!localModels) return { status: 503, body: { message: "Still starting." } };
    const query = (sql: string, params?: unknown[]) => pg!.db.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>;
    const models = localModels;
    return modelsApi(models, method, path, body, {
      canManage: isOwner,
      actor: () => caller.claims.sub ?? null,
      manager: modelManager,
      ai: { view: () => aiAdminView({ query, models, relay: () => localCompute?.budget ?? null }), save: (b) => saveAiSettings(query, b, user?.id ?? null) },
    });
  }
  if (method === "POST" && path === "/__climbos/sync/retry") {
    sync.retryNow();
    return { status: 200, body: { state: sync.current } };
  }
  if (method === "POST" && path === "/__climbos/devices/cloud-setup") {
    // The team bundle for the cloud device (owner rule: always a cloud fallback). It holds the team key: shown once, to an owner, on their own Mac.
    if (!(await isOwner())) return { status: 403, body: { message: "Only owners and admins can set up cloud sending." } };
    if (!team) return { status: 409, body: { message: "This Mac isn't in a team yet." } };
    return { status: 200, body: { teamJson: JSON.stringify({ ...team, deviceId: newDeviceId(), relayUrl: relayUrl() }) } };
  }
  if (method === "POST" && path === "/__climbos/devices/sender") {
    if (!(await isOwner())) return { status: 403, body: { message: "Only owners and admins can choose the sending Mac." } };
    const id = String((body as { deviceId?: string } | undefined)?.deviceId ?? "");
    const r = await pg!.db.query("update climbos_team.devices set is_sender = (device_id = $1) where exists (select 1 from climbos_team.devices where device_id = $1) returning device_id", [id]);
    if (!r.rows.length) return { status: 404, body: { message: "No such Mac." } };
    await refreshSyncFacts();
    return { status: 200, body: { ok: true } };
  }
  // Local compute (compute/api.ts): each Mac's pause and caps, capabilities, the team budget.
  const compute = await localCompute?.api(method, path, body, { isAdmin: isOwner, email: () => user?.email ?? null });
  if (compute) return compute;
  return { status: 404, body: { message: "Not found." } };
}

/** Renews or takes the sending lease every 20 s (docs/Plan.md 10.8a). */
let leaseTick: () => Promise<void> = async () => {};

function startLease(): void {
  const tick = async () => {
    if (!team || shuttingDown) return;
    if ((!isSender && !STANDBY) || !signedIn()) {
      holdsLease = false;
      return;
    }
    try {
      const r = await cloud!.lease(isSender);
      if (r.granted !== holdsLease) process.stderr.write(`[sync] sending lease ${r.granted ? "held by this device" : `with ${r.holder}`}\n`);
      holdsLease = r.granted;
      leaseHolder = r.holder;
    } catch {
      // Can't reach the relay (or it doesn't know the team yet): the chosen sending Mac keeps sending on its own; a standby never does.
      holdsLease = isSender;
      leaseHolder = null;
    }
  };
  leaseTick = tick;
  void tick();
  const timer = setInterval(() => (shuttingDown ? clearInterval(timer) : void tick()), 20_000);
}

async function refreshSyncFacts(): Promise<void> {
  pending = await pendingCount(pg!.db);
  const me = await pg!.db.query<{ is_sender: boolean }>("select is_sender from climbos_team.devices where device_id = $1", [team?.deviceId ?? ""]);
  isSender = Boolean(me.rows[0]?.is_sender);
}

/** Pulls from teammates every few seconds; the sync indicator follows the controller's state. */
function startSync(): void {
  sync.stop();
  sync = new SyncController({
    transport: {
      // The local network first, and always the cloud relay too (owner rule): either one is enough to stay in sync.
      syncOnce: async () => {
        // Signed out (or removed from the team): this computer stops taking the team's changes until someone signs in.
        if (!signedIn()) return;
        // Nothing moves while sync is paused on this Mac (the sync center).
        await center!.round(async () => {
          const nearby = lan!.teammates().length;
          await lan!.pullAll();
          let cloudError: unknown = null;
          await cloud!.round().catch((e: unknown) => (cloudError = e));
          await refreshSyncFacts();
          if (cloudError && nearby === 0) throw cloudError;
          return { nearby };
        });
      },
    },
    pendingChanges: () => pending,
  });
  sync.onChange((state) => rpc.emit({ event: "sync", state }));
  sync.start();
  const timer = setInterval(() => {
    if (shuttingDown) clearInterval(timer);
    else sync.retryNow();
  }, 3000);
}

async function start(): Promise<void> {
  setLaunch({ step: "opening_workspace", detail: "Opening your database" });
  // Every step is timed on stderr and has a limit (startup-steps.ts): a stuck step shows on the launch screen.
  pg = await startupStep("opening_database", 10 * MINUTE, () =>
    openLocalPg(join(DATA_DIR, "pg"), MIGRATIONS, (done, total, name) => {
      if (total > 0) setLaunch({ step: "updating_database", detail: name ? `Updating your database · ${name.replace(/\.sql$/, "")}` : "Database up to date", done, total });
    }),
  );
  const db = pg;
  // scripts/perf-check.mjs: statements that hold up the engine (PGlite runs on its thread).
  if (process.env.CLIMBOS_PERF_TRACE === "1") traceSlowStatements(pg.db as never, (line) => process.stderr.write(`${line}\n`));
  // PGlite has no autovacuum: keep the planner's statistics fresh ourselves (analyze.ts).
  startAnalyzer({ db: db.db as never, log: (m) => process.stderr.write(`[database] ${m}\n`), stopped: () => shuttingDown });
  await startupStep("local_tables", MINUTE, () => db.db.exec(`
    create table if not exists climbos_local.settings (key text primary key, value text not null);
    create table if not exists climbos_local.outbox (
      id bigserial primary key, idempotency_key text not null unique, kind text not null, payload jsonb not null,
      created_at timestamptz not null default now(), attempts int not null default 0, rejected_reason text
    );
  `));
  pending = (await db.db.query<{ n: number }>("select count(*)::int as n from climbos_local.outbox where rejected_reason is null")).rows[0]!.n;
  schema = await startupStep("loading_schema", 2 * MINUTE, () => loadSchema(db.db));
  localModels = new LocalModelsService({
    shell,
    dataDir: DATA_DIR,
    query: (text, params) => pg!.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
    log: (m) => process.stderr.write(`[models] ${m}\n`),
  });
  // The model manager: this Mac's model versions (pinned, checksummed), the daily update check, gates on this Mac,
  // automatic switches with rollback, and the report the team's Admins see. The service reads its catalogue.
  modelManager = new ModelManager({
    models: localModels,
    shell,
    query: (text, params) => pg!.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
    hf: new HfClient((url, init) => fetch(url, init)),
    deviceId: () => team?.deviceId ?? null,
    notify: shell.available ? (n) => shell.request("notify", n, 10_000).then(() => undefined) : undefined,
    log: (m) => process.stderr.write(`[models] ${m}\n`),
  });
  await modelManager.load();
  localModels.catalog = modelManager;
  if (shell.available) modelManager.start();
  // The AI router (stage 2b, "Local AI for every feature"): local models first, cloud AI held to the team's limits.
  startAiRouter({ shell, models: localModels, dataDir: DATA_DIR, db: db.db, relay: () => localCompute?.budget ?? null, notify: shell.available ? (n) => shell.request("notify", n, 10_000).then(() => undefined) : undefined });
  const keys = localKeys();
  const localAuth = await startupStep("opening_sign_in", MINUTE, () => LocalAuth.open(db, join(DATA_DIR, "auth-key.json"), "climbos-local"));
  auth = localAuth;
  const storage = new LocalStorage(join(DATA_DIR, "storage"), keys.storageSecret);
  setLaunch({ step: "opening_workspace", detail: "Opening the directory" });
  directory = await startupStep("opening_directory", 3 * MINUTE, () => openLocalDirectory({
    // In the app, the shell shows the system's Open panel; run on its own, the engine falls back to AppleScript.
    ...(process.env.CLIMBOS_SHELL === "tauri" ? { pickFile: () => shellPickFile("Choose contact data to import") } : {}),
    dataDir: DATA_DIR,
    pg: db,
    storageRoot: join(DATA_DIR, "storage"),
    log: { info: (m, meta) => process.stderr.write(`[directory] ${m} ${JSON.stringify(meta ?? {})}\n`), warn: (m, meta) => process.stderr.write(`[directory] ${m} ${JSON.stringify(meta ?? {})}\n`) },
    // Keys from Admin › API keys (read when a run starts, with this team's key to open them), the shared search service.
    enrich: {
      loadReacher: async () => {
        const cfg = await loadReacherConfig({ query: (text: string, params?: unknown[]) => pg!.db.query(text, params) } as unknown as Queryable, { ...process.env, ...appEnv(localKeys()) });
        return cfg ? (email: string) => reacherVerify(email, cfg) : null;
      },
      searchService: async () => searchFor(workerDatabase(), { ...process.env, ...appEnv(localKeys()) })(null),
    },
    // The AI clean-up after imports (directory/ai-clean/): local models through the shell, waiting while the Mac is in
    // use, on battery below 20% or short of memory.
    aiClean: {
      models: async () => (localModels && shell.available ? localModels.cleanModels() : null),
      throttle: { pausedBecause: () => aiCleanPausedBecause() },
      // Smart search's title store gets the title vectors the pass works out (one e5 pass for both).
      shareTitleVectors: (titles, vectors) =>
        shell.available ? new ValueVectors({ shell, dataDir: DATA_DIR, embed: async () => null }).addEmbedded("title", titles, vectors) : Promise.resolve(0),
      modelsInstalled: async () => {
        const v = await localModels?.view().catch(() => null);
        if (!v) return null;
        const has = (kind: string) => v.models.some((m) => m.installed && m.forThisMac && MODEL_KIND[m.name] === kind);
        return { embed: has("embed"), entities: has("entities"), llm: has("llm") };
      },
    },
  }));
  // Release launch checks: import a file into the Directory and search it (directory/check.ts).
  if (process.env.CLIMBOS_DIRECTORY_CHECK) {
    const file = process.env.CLIMBOS_DIRECTORY_CHECK;
    const d = directory;
    void runDirectoryCheck(d, pg, file, DATA_DIR).catch((e: unknown) => process.stderr.write(`[directory] check failed: ${String(e)}\n`));
  }
  const dir = directory;
  data = await startupStep("opening_data_admin", 2 * MINUTE, () => openLocalData({
    pg: db,
    directory: dir,
    dataDir: DATA_DIR,
    pgDir: join(DATA_DIR, "pg"),
    // The name in this Mac's device record (what Admin › Devices shows), not today's hostname: macOS renumbers
    // the hostname (…-2674 becomes …-3687) when another device on the network claims it.
    deviceName: async () => {
      const r = await pg!.db.query<{ name: string }>("select name from climbos_team.devices where device_id = $1", [deviceId()]).catch(() => null);
      return r?.rows[0]?.name ?? DEVICE_NAME;
    },
    log: { info: (m, meta) => process.stderr.write(`[data] ${m} ${JSON.stringify(meta ?? {})}\n`), warn: (m, meta) => process.stderr.write(`[data] ${m} ${JSON.stringify(meta ?? {})}\n`) },
  }));
  const saved = (await pg.db.query<{ value: string }>("select value from climbos_local.settings where key = 'local_user'")).rows[0];
  user = saved ? (JSON.parse(saved.value) as LocalUser) : null;

  // Smart search (docs/intelligence-reference.md "Search"): meaning and Qwen for the search boxes and ⌘K.
  const models = localModels;
  const values = new ValueVectors({ shell, dataDir: DATA_DIR, embed: (t) => models.embedForSearch(t) });
  const smartSearch = searchRpc({
    pg: db,
    values: shell.available ? values : null,
    embed: shell.available ? (t) => models.embedForSearch(t) : null,
    generate: shell.available ? (p, s, o) => models.generateForSearch(p, s, o) : null,
    directorySearch: dir.rpc.get("climbos_directory_search"),
    log: (m) => process.stderr.write(`[search] ${m}\n`),
  });
  if (shell.available) {
    const background = new ValueVectors({ shell, dataDir: DATA_DIR, embed: (t) => models.embedValues(t) });
    const titles = directoryTitles(dir, DATA_DIR);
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
      { canRun: async () => !(await models.pausedBecause()) && (await models.switches()).search && (await models.models()).has.embed, log: (m) => process.stderr.write(`[search] ${m}\n`) },
    );
    valueIndexer.start();
  }
  const localData = data;
  server = await startupStep("starting_local_server", MINUTE, () => startLocalServer({
    pg: db,
    auth: localAuth,
    storage,
    schema: () => schema!,
    publishableKey: PUBLISHABLE_KEY,
    secretKey: keys.secretKey,
    nextPort: () => webPort,
    currentUser: () => user,
    // Only the signed-in person's sessions work: after Sign out (or removal) the web app's old cookie stops.
    sessionAllowed: (sub) => user?.id === sub,
    startupStatus: () => launch.detail ?? "Starting",
    localApi,
    // Admin › Data's calls, and its wrapper round the Directory's erase (an erasure reaches every layer and is logged).
    rpcOverrides: new Map([...dir.rpc, ...localData.rpc, ...topicsRpc(db), ...smartSearch]),
  }));

  process.stderr.write(`[engine] local server at ${server.baseUrl}\n`);
  // Team sync: capture changes, find teammates on this network, and on first launch start or join a team.
  const freshSync = !(await pg.db.query("select 1 from pg_namespace where nspname = 'climbos_sync'")).rows.length;
  await startupStep("installing_sync", 2 * MINUTE, () => installSync(db.db, deviceId()));
  // A cloud device starting from its team bundle (CLIMBOS_TEAM_JSON) on an empty disk is like a joining Mac: take the team's rows, not its own starting ones.
  if (freshSync && team && !existsSync(TEAM_FILE)) {
    await pg.db.exec("delete from climbos_sync.changes; delete from climbos_sync.versions; update climbos_sync.state set baseline_done = true");
  }
  // Teammates on this network are found by the shell's mDNS (Rust, sync/mdns.ts); without the shell, cloud sync only.
  lan = new LanSync(pg.db, team, codes, DEVICE_NAME, { log: (m) => process.stderr.write(`[sync] ${m}\n`), mdns: shell.available ? shellMdns(shell) : null, paused: () => center?.paused() ?? false });
  cloud = new CloudRelay(pg.db, () => team, relayUrl);
  const relay = cloud;
  await startupStep("installing_cloud_sync", MINUTE, () => relay.install());
  center = new SyncCenter({
    db: pg.db,
    deviceId: () => team?.deviceId ?? null,
    deviceName: DEVICE_NAME,
    version: VERSION,
    platform: `${process.platform} ${process.arch}`,
    relayUrl,
    controller: () => sync.current,
    cloud: () => cloud,
    nearby: () => lan?.teammates().map((p) => p.deviceId) ?? [],
    networkOn: () => process.env.CLIMBOS_LAN !== "off",
    isSender: () => isSender,
    sendingHere: () => holdsLease,
    leaseHolder: () => leaseHolder,
    retryNow: () => sync.retryNow(),
    isAdmin: async (caller) => (await pg!.as("authenticated", caller.claims as Record<string, unknown>, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]?.ok === true,
    userId: () => (shuttingDown ? null : (user?.id ?? null)),
    notify: shell.available ? (n) => shell.request("notify", n, 10_000).then(() => undefined) : undefined,
    downloads: nodeDownloads({ dataDir: DATA_DIR, env: process.env, model: () => localModels?.installProgress() ?? null }),
    log: (m) => process.stderr.write(`[sync] ${m}\n`),
  });
  const syncCenter = center;
  await startupStep("installing_sync_center", MINUTE, () => syncCenter.install());
  // CLIMBOS_LAN=off (tests) leaves only the cloud path.
  const nearby = lan;
  if (process.env.CLIMBOS_LAN !== "off") await startupStep("finding_teammates", MINUTE, () => nearby.start());
  // For development and automated tests only: start a team without the first-run screen.
  if (!team && process.env.CLIMBOS_DEV_TEAM === "start") {
    const keys0 = localKeys();
    team = newTeam(deviceId(), keys0.connectionsKey, keys0.unsubscribeSecret, process.env.CLIMBOS_RELAY_URL ?? DEFAULT_RELAY);
    saveTeam(TEAM_FILE, team);
    await pg.db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, true) on conflict (device_id) do nothing", [team.deviceId, DEVICE_NAME]);
    lan.setTeam(team);
  }
  if (NEEDS_SIGNIN) {
    // Every launch with a saved sign-in checks it (5 s); offline carries on with it.
    if (account.identity) setLaunch({ step: "opening_workspace", detail: "Checking your sign-in" });
    const checked = await startupStep("checking_sign_in", MINUTE, () => account.checkAtLaunch());
    const id = account.identity;
    if (id && team) {
      // The local person is the signed-in Google person (they may still be the pre-Google local person).
      if (!user || user.email.toLowerCase() !== id.email.toLowerCase()) await linkLocalPerson(pg.db, auth, user, id).then((u) => (user = u));
    } else {
      account.needSignIn(checked === "signed_out" ? SIGNED_OUT_NOTICE : undefined);
      await account.waitForSignIn();
    }
    account.startChecks();
  } else if (!team && !HEADLESS) {
    failStartup("Development runs without Google sign-in need CLIMBOS_DEV_TEAM=start.");
    return;
  }
  // For development and automated tests only: "Name <email>" skips Google sign-in.
  if (!user && DEV_USER) {
    user = await adopt(await auth.ensureUser(DEV_USER[2]!.trim().toLowerCase(), DEV_USER[1]!.trim()));
  }
  startSync();
  startLease();
  center.start();
  if (STANDBY && team) {
    await pg.db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, 'climbOS cloud', false) on conflict (device_id) do nothing", [team.deviceId]);
  }
  if (HEADLESS) {
    await startJobs(keys).catch((e: unknown) => rpc.emit({ event: "error", message: `Background jobs couldn't start: ${e instanceof Error ? e.message : String(e)}` }));
    setLaunch({ step: "ready" });
    return;
  }
  await startupStep("starting_web", 2 * MINUTE, () => startWeb(keys));
  await startJobs(keys).catch((e: unknown) => rpc.emit({ event: "error", message: `Background jobs couldn't start: ${e instanceof Error ? e.message : String(e)}` }));
  // macOS notifications for this Mac's person: High and Very High alerts, through the shell (alert-notifier.ts).
  if (shell.available) {
    startAlertNotifier({
      query: (text, params) => pg!.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
      shell,
      userId: () => (shuttingDown ? null : (user?.id ?? null)),
      log: (m) => process.stderr.write(`[alerts] ${m}\n`),
    });
  }
  if (!webPort) return;
  if (user) setLaunch({ step: "ready" });
  else account.needSignIn();
}

// A launch check of the page reader (page-reader.ts), when asked for.
if (shell.available && process.env.CLIMBOS_PAGE_READER_CHECK) {
  void runPageReaderCheck(shell, process.env.CLIMBOS_PAGE_READER_CHECK, DATA_DIR).catch((e: unknown) => process.stderr.write(`[page reader] check failed: ${String(e)}\n`));
}

start().catch((e: unknown) => failStartup(`climbOS couldn't start: ${e instanceof Error ? e.message : String(e)}`));

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  account.cancel();
  account.stopChecks();
  await modelManager?.stop().catch(() => {});
  sync.stop();
  center?.stop();
  // No more requests to the shell: it withdraws this Mac's mDNS announcement itself when the engine stops (mdns.rs reset).
  shell.close();
  await lan?.stop().catch(() => {});
  await jobs?.stop().catch(() => {});
  closeWorker?.();
  valueIndexer?.stop();
  localCompute?.stop();
  data?.close();
  await directory?.close().catch(() => {});
  await helpers.stopAll();
  try {
    await server?.close();
  } catch {
    // Already closed.
  }
  try {
    await pg?.close();
  } catch {
    // Already closed.
  }
  await flushErrorTracking();
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
