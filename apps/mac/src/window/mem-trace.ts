import type { PGlite } from "@electric-sql/pglite";

// Where the background window's memory goes (CLIMBOS_MEM_TRACE=1; checks only, off in normal use):
// every query that reads more than `bigReadBytes` of database files through the shell, or grows
// PGlite's WebAssembly heap, is logged with its SQL, and a line every few seconds gives the heap,
// what was read and written through the shell since the last line, and the jobs running. Each read
// through the shell is a synchronous request whose answer (a string, then bytes) is garbage once
// copied into Postgres, so bytes read is the best measure of the window's short-lived memory.

/** CLIMBOS_MEM_TRACE=park:<point> (checks only): start-up stops for good before that point (a start-up step's name,
 * "migrations", "worker_tasks" or "jobs"), so the window's memory there can be read with footprint(1). */
let parkPoint: string | null = null;
export function setParkPoint(memTrace: string | null | undefined): boolean {
  parkPoint = memTrace?.startsWith("park:") ? memTrace.slice(5) : null;
  return parkPoint !== null;
}
export async function parkAt(point: string): Promise<void> {
  if (parkPoint !== point) return;
  console.log(`[mem] parked before ${point}`);
  await new Promise<never>(() => {});
}

export type FsStats = { requests: number; readBytes: number; writeBytes: number; chunkHits: number };

type Raw = (message: Uint8Array, options?: unknown) => Promise<unknown>;

const td = new TextDecoder();
const MB = 1024 * 1024;

/** The SQL in a protocol message (Query 'Q' or Parse 'P'), shortened for the log. */
export function sqlOf(message: Uint8Array): string {
  const kind = String.fromCharCode(message[0] ?? 0);
  let text = "";
  if (kind === "Q") text = td.decode(message.subarray(5, message.indexOf(0, 5)));
  else if (kind === "P") {
    const nameEnd = message.indexOf(0, 5);
    text = td.decode(message.subarray(nameEnd + 1, message.indexOf(0, nameEnd + 1)));
  } else return `(${kind})`;
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

export function heapBytes(db: PGlite): number {
  const mod = (db as unknown as { mod?: { HEAPU8?: Uint8Array } }).mod;
  return mod?.HEAPU8?.buffer.byteLength ?? 0;
}

/** Calls and bytes by kind since the last line (IPC commands, events, queries). */
const counters = new Map<string, { n: number; bytes: number }>();
/** On while tracing: then events and replies are also measured (JSON length), which costs a little. */
export let tracing = false;
/** Bytes of a value as JSON, only while tracing. */
export const jsonBytes = (v: unknown): number => {
  if (!tracing) return 0;
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return 0;
  }
};
export function count(name: string, bytes = 0): void {
  const c = counters.get(name) ?? { n: 0, bytes: 0 };
  c.n++;
  c.bytes += bytes;
  counters.set(name, c);
}

const sizeOf = (v: unknown): number => (v instanceof ArrayBuffer ? v.byteLength : ArrayBuffer.isView(v) ? v.byteLength : typeof v === "string" ? v.length : 0);

/** Counts every Tauri command this window calls (all of @tauri-apps/api's invoke goes through here). */
function countInvokes(): void {
  const internals = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (!internals) return;
  const real = internals.invoke.bind(internals);
  const counted = async (cmd: string, args?: unknown, opts?: unknown) => {
    const out = await real(cmd, args, opts);
    count(`invoke ${cmd}`, sizeOf(out) + sizeOf(args));
    return out;
  };
  // Read-only in some Tauri versions: then the commands go uncounted.
  try {
    Object.defineProperty(internals, "invoke", { value: counted, configurable: true, writable: true });
  } catch {
    // Not counted.
  }
}

export function traceMemory(db: PGlite, stats: () => FsStats | null, opts: { running: () => string[]; log: (line: string) => void; everyMs?: number; bigReadBytes?: number }): () => void {
  const big = opts.bigReadBytes ?? 4 * MB;
  const target = db as unknown as { execProtocolRaw: Raw };
  const raw = target.execProtocolRaw.bind(db) as Raw;
  // Queries arrive one message at a time (Parse, Bind, Execute…): the SQL is in the Parse, the work in the Execute.
  let lastSql = "";
  target.execProtocolRaw = async (message, options) => {
    const s0 = stats();
    const r0 = s0?.readBytes ?? 0;
    const h0 = heapBytes(db);
    const t0 = performance.now();
    const k = String.fromCharCode(message[0] ?? 0);
    if (k === "Q" || k === "P") lastSql = sqlOf(message);
    try {
      const out = await raw(message, options);
      count("pg message", sizeOf(out));
      return out;
    } finally {
      const read = (stats()?.readBytes ?? 0) - r0;
      const grew = heapBytes(db) - h0;
      if (read >= big || grew > 0) opts.log(`[mem] query read ${(read / MB).toFixed(1)} MB, heap +${(grew / MB).toFixed(1)} MB, ${Math.round(performance.now() - t0)} ms: ${lastSql}`);
    }
  };
  tracing = true;
  countInvokes();
  let last = stats() ?? { requests: 0, readBytes: 0, writeBytes: 0, chunkHits: 0 };
  const timer = setInterval(() => {
    const now = stats();
    if (!now) return;
    opts.log(
      `[mem] heap ${(heapBytes(db) / MB).toFixed(0)} MB, read +${((now.readBytes - last.readBytes) / MB).toFixed(1)} MB in ${now.requests - last.requests} requests (${now.chunkHits - last.chunkHits} cached), written +${((now.writeBytes - last.writeBytes) / MB).toFixed(1)} MB; running: ${opts.running().join(", ") || "nothing"}`,
    );
    last = { ...now };
    const top = [...counters.entries()].sort((a, b) => b[1].bytes - a[1].bytes || b[1].n - a[1].n).slice(0, 12);
    if (top.length) opts.log(`[mem] calls: ${top.map(([k, c]) => `${k} ×${c.n} ${(c.bytes / 1024).toFixed(0)} KB`).join("; ")}`);
    counters.clear();
  }, opts.everyMs ?? 2000);
  return () => {
    clearInterval(timer);
    target.execProtocolRaw = raw;
  };
}
