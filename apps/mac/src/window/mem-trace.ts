// Where the background window's memory goes (CLIMBOS_MEM_TRACE=1; checks only, off in normal use): a line every few
// seconds with the calls and bytes this window exchanged with the shell (Tauri commands, events, database calls) and
// the jobs running. (Its hooks into PGlite's WebAssembly heap went with native PostgreSQL.)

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

export function traceMemory(opts: { running: () => string[]; log: (line: string) => void; everyMs?: number }): () => void {
  tracing = true;
  countInvokes();
  const timer = setInterval(() => {
    const top = [...counters.entries()].sort((a, b) => b[1].bytes - a[1].bytes || b[1].n - a[1].n).slice(0, 12);
    opts.log(`[mem] running: ${opts.running().join(", ") || "nothing"}${top.length ? `; calls: ${top.map(([k, c]) => `${k} ×${c.n} ${(c.bytes / 1024).toFixed(0)} KB`).join("; ")}` : ""}`);
    counters.clear();
  }, opts.everyMs ?? 2000);
  return () => clearInterval(timer);
}
