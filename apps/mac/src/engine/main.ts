import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig } from "../../../worker/src/config";
import { CRONTAB, QUEUES } from "../../../worker/src/crontab";
import { createDatabase, type Queryable } from "../../../worker/src/db";
import { createLog } from "../../../worker/src/log";
import { buildWorker } from "../../../worker/src/setup";
import { openLocalDirectory, type LocalDirectory } from "./directory";
import { HelperRegistry } from "./helpers";
import { JobRunner } from "./jobs";
import { LocalAuth } from "./local-supabase/auth";
import { openLocalPg, type LocalPg } from "./local-supabase/pg";
import { loadSchema, type SchemaCache } from "./local-supabase/schema";
import { startLocalServer, type LocalServer } from "./local-supabase/server";
import { LocalStorage } from "./local-supabase/storage";
import type { EngineStatus, LaunchProgress, LocalUser } from "./protocol";
import { serveRpc } from "./rpc";
import { SyncController } from "./sync";

// The climbOS engine: one Node process that owns the local database (Postgres
// in-process, with the web app's migrations), a local stand-in for Supabase,
// the web app's own server, sync, jobs and helper processes. The Tauri shell
// starts it, talks to it over stdin/stdout, and stops it on quit
// (docs/Plan.md 10.4 and 10.16).

// stdout carries messages to the app; anything a library prints goes to stderr instead.
console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);

const VERSION = process.env.CLIMBOS_VERSION ?? "0.1.0";
const DATA_DIR = process.env.CLIMBOS_DATA_DIR ?? join(homedir(), "Library", "Application Support", "app.climbos.climbOS");
// dist-engine/main.mjs sits in apps/mac during development and in the app's resources when installed.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = existsSync(join(ROOT, "migrations")) ? join(ROOT, "migrations") : join(ROOT, "..", "..", "supabase", "migrations");
const WEB_SERVER = join(ROOT, "dist-web", "apps", "web", "server.js");
const PUBLISHABLE_KEY = "sb_publishable_climbos_local";
const startedAt = Date.now();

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
let shuttingDown = false;
let pending = 0;
let jobs: JobRunner | null = null;
let closeWorker: (() => void) | null = null;
let directory: LocalDirectory | null = null;

const sync = new SyncController({ transport: null, pendingChanges: () => pending });

const rpc = serveRpc(
  process.stdin,
  process.stdout,
  {
    ping: () => "pong",
    status: () => status(),
    launch: () => launch,
    "sync.state": () => sync.current,
    "sync.retry": () => {
      sync.retryNow();
      return sync.current;
    },
    "user.get": () => user,
    "user.set": async (p) => {
      const { name, email } = (p ?? {}) as { name?: string; email?: string };
      const cleanEmail = String(email ?? "").trim().toLowerCase();
      const cleanName = String(name ?? "").trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) throw new Error("Enter a valid email address.");
      if (!cleanName) throw new Error("Enter your name.");
      if (!auth || !pg) throw new Error("climbOS is still starting.");
      user = await adopt(await auth.ensureUser(cleanEmail, cleanName));
      if (webPort) setLaunch({ step: "ready" });
      return user;
    },
    /** A one-time address that opens the web app signed in as this computer's user. */
    "launch.url": (p) => {
      if (!server || !user) throw new Error("climbOS isn't ready yet.");
      const next = String((p as { next?: string } | undefined)?.next ?? "/app");
      return `${server.baseUrl}/__climbos/launch?token=${server.newLaunchToken()}&next=${encodeURIComponent(next)}`;
    },
    shutdown: () => {
      setImmediate(() => void shutdown(0));
      return "stopping";
    },
  },
  () => void shutdown(0),
);

sync.onChange((state) => rpc.emit({ event: "sync", state }));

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
 * Makes `u` this computer's user. On a brand-new database the first person
 * becomes the platform owner (the Admin area's top role), because the Mac app
 * is only used by our own team (docs/Plan.md 10.0); later people are added by
 * an owner in Admin.
 */
async function adopt(u: LocalUser): Promise<LocalUser> {
  await setSetting("local_user", JSON.stringify(u));
  await pg!.db.query(
    `insert into public.platform_admins (user_id, role, added_by)
     select $1::uuid, 'owner', $1::uuid where not exists (select 1 from public.platform_admins)`,
    [u.id],
  );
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
    CONNECTIONS_KEY: keys.connectionsKey,
    UNSUBSCRIBE_SECRET: keys.unsubscribeSecret,
    APP_URL: server!.baseUrl,
  };
}

/** Runs the worker's task list (apps/worker) on the local database. */
async function startJobs(keys: LocalKeys): Promise<void> {
  const env = {
    ...process.env,
    ...appEnv(keys),
    // Required by the worker's settings check; the Mac app doesn't use a network database.
    DATABASE_URL: "postgres://localhost/climbos-local",
    WORKER_CONCURRENCY: "4",
  };
  const config = readConfig(env);
  const log = createLog({ level: config.logLevel, write: (line) => process.stderr.write(`[jobs] ${line}\n`) });
  const db = createDatabase((fn) => pg!.db.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) } as Queryable)));
  const worker = buildWorker(config, db, log);
  closeWorker = worker.close;
  // Directory imports read files on this computer into the Parquet directory (directory/import.ts) instead of Postgres.
  if (directory) (worker.taskList as Record<string, unknown>).directory_import = directory.importTask;
  jobs = new JobRunner(pg!.db, worker.taskList as never, log, { crontab: CRONTAB, concurrency: config.concurrency });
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
      NEXT_TELEMETRY_DISABLED: "1",
      // The bundled server's packages are real copies (the app bundle can't hold pnpm's symlinks); this is where Node finds their dependencies.
      NODE_PATH: join(ROOT, "dist-web", "node_modules", ".pnpm", "node_modules"),
    },
  });
  child.once("exit", (code) => {
    webPort = null;
    if (!shuttingDown) rpc.emit({ event: "error", message: `The climbOS interface stopped (code ${code ?? "none"}).` });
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

async function start(): Promise<void> {
  setLaunch({ step: "opening_workspace", detail: "Opening your database" });
  pg = await openLocalPg(join(DATA_DIR, "pg"), MIGRATIONS, (done, total, name) => {
    if (total > 0) setLaunch({ step: "updating_database", detail: name ? `Updating your database · ${name.replace(/\.sql$/, "")}` : "Database up to date", done, total });
  });
  await pg.db.exec(`
    create table if not exists climbos_local.settings (key text primary key, value text not null);
    create table if not exists climbos_local.outbox (
      id bigserial primary key, idempotency_key text not null unique, kind text not null, payload jsonb not null,
      created_at timestamptz not null default now(), attempts int not null default 0, rejected_reason text
    );
  `);
  pending = (await pg.db.query<{ n: number }>("select count(*)::int as n from climbos_local.outbox where rejected_reason is null")).rows[0]!.n;
  schema = await loadSchema(pg.db);
  const keys = localKeys();
  auth = await LocalAuth.open(pg, join(DATA_DIR, "auth-key.json"), "climbos-local");
  const storage = new LocalStorage(join(DATA_DIR, "storage"), keys.storageSecret);
  setLaunch({ step: "opening_workspace", detail: "Opening the directory" });
  directory = await openLocalDirectory({
    dataDir: DATA_DIR,
    pg,
    storageRoot: join(DATA_DIR, "storage"),
    log: { info: (m, meta) => process.stderr.write(`[directory] ${m} ${JSON.stringify(meta ?? {})}\n`), warn: (m, meta) => process.stderr.write(`[directory] ${m} ${JSON.stringify(meta ?? {})}\n`) },
  });
  const saved = (await pg.db.query<{ value: string }>("select value from climbos_local.settings where key = 'local_user'")).rows[0];
  user = saved ? (JSON.parse(saved.value) as LocalUser) : null;
  // For development and automated tests only: "Name <email>" skips the first-run question.
  const devUser = /^(.+?)\s*<([^>]+)>$/.exec(process.env.CLIMBOS_DEV_USER ?? "");
  if (!user && devUser) {
    user = await adopt(await auth.ensureUser(devUser[2]!.trim().toLowerCase(), devUser[1]!.trim()));
  }

  server = await startLocalServer({
    pg,
    auth,
    storage,
    schema: () => schema!,
    publishableKey: PUBLISHABLE_KEY,
    secretKey: keys.secretKey,
    nextPort: () => webPort,
    currentUser: () => user,
    startupStatus: () => launch.detail ?? "Starting",
    rpcOverrides: directory.rpc,
  });

  sync.start();
  await startWeb(keys);
  await startJobs(keys).catch((e: unknown) => rpc.emit({ event: "error", message: `Background jobs couldn't start: ${e instanceof Error ? e.message : String(e)}` }));
  if (!webPort) return;
  setLaunch(user ? { step: "ready" } : { step: "needs_user", detail: "Tell climbOS who's using this computer" });
}

start().catch((e: unknown) => {
  rpc.emit({ event: "error", message: `climbOS couldn't start: ${e instanceof Error ? e.message : String(e)}` });
});

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  sync.stop();
  await jobs?.stop().catch(() => {});
  closeWorker?.();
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
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
