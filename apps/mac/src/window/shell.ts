import { invoke } from "@tauri-apps/api/core";
import { count, jsonBytes, tracing } from "./mem-trace";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// The background window's line to the Tauri shell (src-tauri/src/background.rs):
// the data folder's files, PGlite's files, the local network and the sign-in
// callback. Every command there checks it's called from this window.

export type BgConfig = {
  mode: "window" | "bench" | "off";
  dataDir: string;
  version: string;
  deviceName: string;
  relayUrl: string | null;
  authUrl: string | null;
  devUser: string | null;
  devTeam: string | null;
  lan: boolean;
  bench: string | null;
  jobs: boolean;
  /** The worker's tasks run here (CLIMBOS_WINDOW_TASKS, default on); off sends them all to the engine as in 1.1.x. */
  workerTasks?: boolean;
  /** CLIMBOS_RUN_TASKS: queue one job of each kind once the engine has registered (scripts/task-check.mjs). */
  runTasks?: string | null;
  /** CLIMBOS_NET_CHECK: try DNS and the pinned fetch through the shell at launch and log what happened (platform-net.ts). */
  netCheck?: string | null;
  /** CLIMBOS_MEM_TRACE: log the database's memory, reads through the shell and the queries behind them (mem-trace.ts). */
  memTrace?: string | null;
  /** How PGlite reaches its files (CLIMBOS_PG_FS): "direct" (on demand, pg-direct.ts) or "memfs" (all in memory, pg-files.ts). */
  pgFs: "direct" | "memfs";
};

export type HttpEvent = { id: string; port: number; method: string; path: string; body: string };
export type BridgeEvent = { requestId: string; command: string; params: unknown };

const bytes = (b: Uint8Array) => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.slice().buffer) as ArrayBuffer;

export const shell = {
  config: () => invoke<BgConfig>("bg_config"),

  pgLoad: async (dir: string) => new Uint8Array(await invoke<ArrayBuffer>("pgfs_load", { dir })),
  pgApply: (dir: string, body: Uint8Array) => invoke<void>("pgfs_apply", bytes(body), { headers: { "x-climbos-dir": dir } }),
  pgBackup: (from: string, to: string) => invoke<{ files: number; bytes: number }>("pgfs_backup", { from, to }),

  readFile: (name: string) => invoke<string | null>("data_file_read", { name }),
  writeFile: (name: string, contents: string) => invoke<void>("data_file_write", { name, contents }),
  removeFile: (name: string) => invoke<void>("data_file_remove", { name }),

  storagePut: (key: string, contentType: string, upsert: boolean, data: Uint8Array) =>
    invoke<void>("storage_put", bytes(data), { headers: { "x-climbos-key": key, "x-climbos-type": contentType, "x-climbos-upsert": String(upsert) } }),
  storageGet: async (key: string) => new Uint8Array(await invoke<ArrayBuffer>("storage_get", { key })),
  storageList: (bucket: string, prefix: string) => invoke<{ name: string; dir: boolean; size: number; mtime: number; ctime: number }[]>("storage_list", { bucket, prefix }),
  storageRemove: (keys: string[]) => invoke<void>("storage_remove", { keys }),

  migrations: () => invoke<{ name: string; sql: string }[]>("migrations"),

  httpReply: (id: string, status: number, body: string, contentType?: string) => invoke<void>("http_reply", { id, status, body, contentType: contentType ?? null }),
  loopbackStart: () => invoke<number>("loopback_start"),
  loopbackStop: (port: number) => invoke<void>("loopback_stop", { port }),
  lanListen: () => invoke<number>("lan_listen"),
  lanStop: (port: number) => invoke<void>("lan_stop", { port }),
  mdns: (command: string, params: unknown) => invoke<unknown>("bg_mdns", { command, params }),

  bridgeReply: (requestId: string, outcome: { result: unknown } | { error: string }) =>
    (tracing && count("reply bridge", jsonBytes(outcome)),
    invoke<void>("bridge_reply", { requestId, result: "result" in outcome ? (outcome.result ?? null) : null, error: "error" in outcome ? outcome.error : null })),
  bridgeEvent: (params: Record<string, unknown>) => invoke<void>("bridge_event", { params }),
  windowEvent: (event: "show_launch" | "focus") => invoke<void>("bg_window_event", { event }),
  /** The job kinds the shell's Rust runner claims now (src-tauri/src/tasks); this window's runner leaves them alone. */
  nativeTaskKinds: () => invoke<string[]>("tasks_native_kinds"),
  /** The worker environment for the Rust tasks (what this window's tasks read from process.env). */
  setTaskEnv: (env: Record<string, string>) => invoke<void>("tasks_set_env", { env }),

  on<T>(event: string, fn: (payload: T) => void): Promise<UnlistenFn> {
    return listen<T>(event, (e) => {
      count(`event ${event}`, jsonBytes(e.payload));
      fn(e.payload);
    });
  },
};
