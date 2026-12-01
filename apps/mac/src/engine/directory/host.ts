import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createShellClient, type ShellClient, type ShellEvent } from "../shell";

// Where the Directory's Rust module runs (docs/mac-architecture-plan.md stage
// 2, src-tauri/directory): DuckDB, the import readers, the clean-up rules and
// the Tantivy search index. In the app the Tauri shell answers the engine's
// `duck.*` and `dir.*` requests itself; without it (tests, the bench, a bare
// `node dist-engine/main.mjs`) the engine starts `climbos-dirhost`, the same
// module answering the same lines over its own stdin/stdout.

export type DirHost = {
  request<T = unknown>(command: string, params?: unknown, timeoutMs?: number): Promise<T>;
  /** Streamed events of one topic (import progress); returns the unsubscribe function. */
  on(topic: string, handler: (event: ShellEvent) => void): () => void;
  /** The process DuckDB runs in (the app's shell, or climbos-dirhost). */
  pid(): number | null;
  close(): void;
};

/** No statement is cut short by a timeout: a 300M-row step takes many minutes (the engine interrupts what it stops). */
export const NO_TIMEOUT = 2 ** 31 - 1;

let shared: DirHost | null = null;
let shellClient: ShellClient | null = null;

/** The engine's shell client (main.ts), used when the engine runs inside the app. */
export function useShell(shell: ShellClient): void {
  if (shell.available) shellClient = shell;
}

/** The Directory's Rust module: the app's shell when there is one, else a climbOS dirhost process of this engine's own. */
export function dirHost(): DirHost {
  if (shared) return shared;
  if (shellClient) {
    const s = shellClient;
    shared = { request: (c, p, t) => s.request(c, p, t ?? NO_TIMEOUT), on: (t, h) => s.on(t, h), pid: () => null, close: () => {} };
    return shared;
  }
  shared = spawnDirHost();
  return shared;
}

/** A dirhost process of its own (tests that need a separate DuckDB). */
export function spawnDirHost(bin = dirHostBinary()): DirHost {
  let proc: ChildProcess | null = null;
  let client: ShellClient | null = null;
  const start = () => {
    const p = spawn(bin, [], { stdio: ["pipe", "pipe", "inherit"] });
    const c = createShellClient((line) => p.stdin!.write(line), true);
    createInterface({ input: p.stdout! }).on("line", (line) => {
      let m: { method?: string; params?: unknown };
      try {
        m = JSON.parse(line) as typeof m;
      } catch {
        return;
      }
      const h = m.method ? c.handlers[m.method] : undefined;
      if (h) void h(m.params);
    });
    p.on("exit", () => {
      c.close("The Directory's DuckDB stopped.");
      if (proc === p) {
        proc = null;
        client = null;
      }
    });
    p.stdin!.on("error", () => {});
    // The engine's tests and bench end without closing it: don't keep Node running for it.
    p.unref();
    (p.stdin as unknown as { unref?: () => void }).unref?.();
    (p.stdout as unknown as { unref?: () => void }).unref?.();
    proc = p;
    client = c;
  };
  const listeners: [string, (e: ShellEvent) => void][] = [];
  let pending = 0;
  const hold = (on: boolean) => {
    const p = proc as (ChildProcess & { stdout: { ref?: () => void; unref?: () => void } }) | null;
    if (!p) return;
    if (on) {
      p.ref();
      p.stdout?.ref?.();
    } else {
      p.unref();
      p.stdout?.unref?.();
    }
  };
  const ensure = () => {
    if (!client) {
      start();
      for (const [t, h] of listeners) client!.on(t, h);
    }
    return client!;
  };
  return {
    request: <T>(command: string, params?: unknown, timeoutMs?: number): Promise<T> => {
      const c = ensure();
      // A request waiting for an answer keeps Node running (the process is unref'd while idle).
      if (pending++ === 0) hold(true);
      return c.request<T>(command, params, timeoutMs ?? NO_TIMEOUT).finally(() => {
        if (--pending === 0) hold(false);
      });
    },
    on: (topic, handler) => {
      listeners.push([topic, handler]);
      const off = client?.on(topic, handler);
      return () => {
        off?.();
        const i = listeners.findIndex(([t, h]) => t === topic && h === handler);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    pid: () => proc?.pid ?? null,
    close: () => {
      proc?.stdin?.end();
      proc = null;
      client = null;
    },
  };
}

/**
 * climbos-dirhost: CLIMBOS_DIRHOST, else beside the bundled engine (dist-engine/climbos-dirhost), else the Cargo
 * build in src-tauri/target (release, then debug), built with `cargo build -p climbos-directory --release` when it
 * isn't there or is older than the Rust sources.
 */
export function dirHostBinary(): string {
  if (process.env.CLIMBOS_DIRHOST) return process.env.CLIMBOS_DIRHOST;
  const here = dirname(fileURLToPath(import.meta.url));
  const beside = join(here, "climbos-dirhost");
  if (existsSync(beside)) return beside;
  const tauri = findUp(here, join("src-tauri", "Cargo.toml"));
  if (!tauri) throw new Error("climbos-dirhost isn't built (no src-tauri found). Set CLIMBOS_DIRHOST.");
  const root = dirname(tauri);
  const release = join(root, "target", "release", "climbos-dirhost");
  if (!existsSync(release) || statSync(release).mtimeMs < newestSource(join(root, "directory"))) {
    const r = spawnSync("cargo", ["build", "-q", "-p", "climbos-directory", "--release", "--bin", "climbos-dirhost"], { cwd: root, stdio: "inherit" });
    if (r.status !== 0) throw new Error("Building climbos-dirhost failed (cargo build -p climbos-directory --release).");
  }
  return release;
}

function findUp(from: string, rel: string): string | null {
  for (let d = from; ; d = dirname(d)) {
    if (existsSync(join(d, rel))) return join(d, rel);
    if (dirname(d) === d) return null;
  }
}

function newestSource(dir: string): number {
  let t = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "target") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(rs|toml)$/.test(e.name)) t = Math.max(t, statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return t;
}
