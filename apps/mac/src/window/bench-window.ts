import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { MemfsFrontendFS } from "@electric-sql/pglite/memfs-frontend";
import { runBench, tryBench, type BenchResult } from "./bench";
import { ShellFilesBackend } from "./pg-files";
import { ShellDirectFS, xhrTransport } from "./pg-direct";
import { shell } from "./shell";

// The window side of the stage-3 benchmark (bench.ts), in the hidden
// background window (WKWebView on macOS): the shell's files in the data folder
// (what the app uses), IndexedDB, OPFS in a worker, and memory only.

const shellIo = { load: shell.pgLoad, apply: shell.pgApply };

/** How late a hidden window's 0 ms timers run (WebKit may slow pages nobody sees). */
async function timerLag(): Promise<number> {
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
  return Math.round(((performance.now() - t0) / 50) * 100) / 100;
}

function inWorker(migrations: { name: string; sql: string }[]): Promise<BenchResult> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./bench-worker.ts", import.meta.url), { type: "module" });
    const timer = setTimeout(() => reject(new Error("The OPFS benchmark didn't finish in 10 minutes")), 600_000);
    w.onmessage = (e: MessageEvent<{ log?: string; result?: BenchResult; error?: string }>) => {
      if (e.data.log) console.log(e.data.log);
      if (e.data.result) {
        clearTimeout(timer);
        w.terminate();
        resolve(e.data.result);
      }
      if (e.data.error) {
        clearTimeout(timer);
        w.terminate();
        reject(new Error(e.data.error));
      }
    };
    w.onerror = (e) => {
      clearTimeout(timer);
      reject(new Error(e.message || "The OPFS worker failed to start"));
    };
    w.postMessage({ migrations, name: `opfs-${Date.now()}` });
  });
}

export async function runWindowBench(status: (s: string) => void, only: string | null = null): Promise<void> {
  // CLIMBOS_PGLITE_BENCH=direct,files,memory runs only the variants whose names contain one of those words.
  const words = only && only !== "1" ? only.split(",").map((w) => w.trim()).filter(Boolean) : [];
  const wanted = (name: string) => !words.length || words.some((w) => name.includes(w));
  const log = (m: string) => {
    console.log(m);
    status(m);
  };
  log("benchmark: reading migrations");
  const migrations = await shell.migrations();
  log(`benchmark: ${migrations.length} migrations; measuring timers`);
  const stamp = Date.now();
  const lagBefore = await timerLag();
  log(`benchmark: hidden-window timer lag ${lagBefore} ms`);
  const results: BenchResult[] = [];
  const files = (dir: string, relaxed: boolean, fsync = false) => async () => {
    const backend = new ShellFilesBackend(shellIo, dir, fsync);
    return PGlite.create({ fs: new MemfsFrontendFS(backend), extensions: { pg_trgm }, ...(relaxed ? { relaxedDurability: true } : {}) });
  };
  // Stage 5: the files read and written on demand (pg-direct.ts), nothing held in the window.
  if (wanted("window: shell files on demand")) results.push(await tryBench("window: shell files on demand", () => runBench("window: shell files on demand", async () => PGlite.create({ fs: new ShellDirectFS(xhrTransport(`bench/direct-${stamp}`)), extensions: { pg_trgm } }), migrations, log)));
  if (wanted("window: shell files in the data folder")) results.push(await tryBench("window: shell files in the data folder", () => runBench("window: shell files in the data folder", files(`bench/files-${stamp}`, false), migrations, log)));
  if (wanted("window: shell files, fsync every flush")) results.push(await tryBench("window: shell files, fsync every flush", () => runBench("window: shell files, fsync every flush", files(`bench/fsync-${stamp}`, false, true), migrations, log)));
  if (wanted("window: shell files, relaxed")) results.push(await tryBench("window: shell files, relaxed", () => runBench("window: shell files, relaxed", files(`bench/relaxed-${stamp}`, true), migrations, log)));
  if (wanted("window: IndexedDB (idb://)")) results.push(await tryBench("window: IndexedDB (idb://)", () => runBench("window: IndexedDB (idb://)", () => PGlite.create(`idb://climbos-bench-${stamp}`, { extensions: { pg_trgm } }), migrations, log)));
  let mem: PGlite | null = null;
  if (wanted("window: memory only (no saving)")) results.push(
    await tryBench("window: memory only (no saving)", () =>
      runBench(
        "window: memory only (no saving)",
        async () => {
          if (!mem) {
            mem = await PGlite.create({ extensions: { pg_trgm } });
            // Kept open between the benchmark's "close" and "reopen".
            mem.close = async () => {};
          }
          return mem;
        },
        migrations,
        log,
      ),
    ),
  );
  if (wanted("window: OPFS in a worker (memfs2opfs)")) results.push(await tryBench("window: OPFS in a worker (memfs2opfs)", () => inWorker(migrations)));
  const lagAfter = await timerLag();
  const report = { at: new Date().toISOString(), userAgent: navigator.userAgent, hiddenWindowTimerLagMs: { before: lagBefore, after: lagAfter }, results };
  await shell.writeFile("bench-window.json", JSON.stringify(report, null, 2));
  log("benchmark written to bench-window.json");
}
