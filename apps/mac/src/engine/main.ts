import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openWorkspaceDb } from "./db";
import { HelperRegistry } from "./helpers";
import type { EngineStatus } from "./protocol";
import { serveRpc } from "./rpc";
import { SyncController } from "./sync";

// The climbOS engine: one Node process that owns the local database, sync,
// jobs and helper processes. The Tauri shell starts it, talks to it over
// stdin/stdout, and stops it on quit (docs/Plan.md 10.4).

const VERSION = process.env.CLIMBOS_VERSION ?? "0.1.0";
// The shell passes the platform's app data folder; this default is for running the engine on its own.
const DATA_DIR = process.env.CLIMBOS_DATA_DIR ?? join(homedir(), "Library", "Application Support", "app.climbos.climbOS");
const startedAt = Date.now();

const HELPER_PIDS = join(DATA_DIR, "helpers.json");
mkdirSync(DATA_DIR, { recursive: true });
// Helpers a crash left running are stopped before anything else starts.
HelperRegistry.stopLeftovers(HELPER_PIDS);
const helpers = new HelperRegistry(HELPER_PIDS);
let shuttingDown = false;

const rpc = serveRpc(
  process.stdin,
  process.stdout,
  {
    ping: () => "pong",
    status: () => status(),
    "sync.state": () => sync.current,
    "sync.retry": () => {
      sync.retryNow();
      return sync.current;
    },
    shutdown: () => {
      setImmediate(() => void shutdown(0));
      return "stopping";
    },
  },
  () => void shutdown(0),
);

rpc.emit({ event: "launch", step: "starting" });
rpc.emit({ event: "launch", step: "opening_workspace" });
const workspace = openWorkspaceDb(join(DATA_DIR, "workspace.db"));

// No sync service exists yet; until it does, changes stay on this Mac and the
// indicator says so.
const sync = new SyncController({ transport: null, pendingChanges: () => workspace.pendingChanges() });
sync.onChange((state) => rpc.emit({ event: "sync", state }));
sync.start();

rpc.emit({ event: "ready", status: status() });

function status(): EngineStatus {
  return {
    version: VERSION,
    dataDir: DATA_DIR,
    databasePath: workspace.path,
    databaseBytes: workspace.sizeBytes(),
    pendingChanges: workspace.pendingChanges(),
    startedAt,
    helpers: helpers.list(),
  };
}

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  sync.stop();
  await helpers.stopAll();
  try {
    workspace.close();
  } catch {
    // Already closed.
  }
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
