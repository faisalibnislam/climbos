import { cpus, totalmem } from "node:os";

// Boost (owner, 2026-12-02): heavy Directory work (imports and their merge, search table and keyword index builds,
// deletes, rebuilds, the AI clean-up's DuckDB steps, enrichment runs) uses much more of the Mac while it is plugged in
// and nobody has touched it for a few minutes, and drops back to the everyday limits the moment someone uses it, so
// the Mac stays smooth. This file is the one place that decides which limits apply now.
//
// - decideBoost / limitsFor / profileFor: pure functions (cores, memory, power, idle time -> limits), tested alone.
// - BoostGovernor: holds the current profile while heavy jobs run. Duck.heavy() holds it (duck.ts); it re-reads the
//   Mac's state every 15 s (every 5 s while boosted), and at once when the shell's idle monitor says someone touched
//   the Mac (compute.rs announces that within a quarter of a second).
// - stepTime: "merge 12.3M rows in 4m12s (boost: 16 threads, 12 GB)" lines for climbOS's log.
//
// Boost never changes how work is split into batches: batch sizes and partition budgets are still worked out from the
// everyday caps, so dropping back in the middle of a step is always safe. It adds threads, and memory room before
// DuckDB spills to disk. The 10 GB free-disk floor and the spill rules stay as they are (duck.ts).

/** The Mac counts as idle for boost after this long without keyboard, mouse or trackpad input (as compute.rs). */
export const BOOST_IDLE_MS = 3 * 60_000;
/** No boost on Macs with less memory than this (an 8 GB Mac has no room to spare). */
export const BOOST_MIN_MEMORY = 16 * 1024 ** 3;
/** How often the Mac's state is read again while heavy jobs run on the everyday limits. */
export const CHECK_EVERY_MS = 15_000;
/** And while boosted (the shell's stop event usually comes first; this covers when it can't, e.g. offline). */
export const CHECK_BOOSTED_EVERY_MS = 5_000;

const GB = 1024 ** 3;

export type Machine = { cores: number; memory: number };

/** What the shell's idle monitor reads (compute/capability.ts Reading); null when it can't be read. */
export type Conditions = {
  power: "ac" | "battery" | "ups" | "unknown";
  hidIdleMs: number | null;
  lowPower?: boolean;
  thermal?: "nominal" | "fair" | "serious" | "critical" | "unknown";
} | null;

export type Limits = {
  profile: "everyday" | "boost";
  /** DuckDB threads for heavy jobs. */
  duckThreads: number;
  /** DuckDB's memory cap for heavy jobs, in bytes. */
  duckMemory: number;
  /** ONNX Runtime intra-op threads for the embedding and people models (e5, GLiNER). */
  modelThreads: number;
  /** Tantivy writer threads for a keyword index build, and its memory in bytes. */
  indexThreads: number;
  indexMemory: number;
};

export function thisMachine(): Machine {
  return { cores: Math.max(1, cpus().length), memory: totalmem() };
}

/** Today's heavy-job DuckDB cap: an eighth of memory, 1-8 GB (duck.ts defaultMemoryLimit). */
const everydayDuckMemory = (memory: number) => Math.min(8, Math.max(1, Math.floor((memory / GB) * 0.125))) * GB;

export function limitsFor(m: Machine, boost: boolean): Limits {
  const cores = Math.max(1, m.cores);
  const everyday: Limits = {
    profile: "everyday",
    duckThreads: Math.min(8, Math.max(1, cores - 2)),
    duckMemory: everydayDuckMemory(m.memory),
    modelThreads: Math.min(4, Math.max(1, Math.floor(cores / 2))),
    indexThreads: Math.min(4, cores),
    indexMemory: 256 * 1024 ** 2,
  };
  if (!boost) return everyday;
  return {
    profile: "boost",
    // A couple of cores stay free for the interface; at most 16 (each thread keeps Parquet buffers outside the cap).
    duckThreads: Math.max(everyday.duckThreads, Math.min(16, Math.max(1, cores - 2))),
    // A quarter of memory, at most 16 GB, never below the everyday cap.
    duckMemory: Math.max(everyday.duckMemory, Math.min(16, Math.floor(m.memory / GB / 4)) * GB),
    modelThreads: Math.max(everyday.modelThreads, Math.min(8, Math.max(1, Math.floor(cores / 2)))),
    indexThreads: Math.max(everyday.indexThreads, Math.min(8, Math.max(1, Math.floor(cores / 2)))),
    indexMemory: 512 * 1024 ** 2,
  };
}

/** Whether to boost now, and why (or why not) in plain words. Anything that can't be read counts as "don't". */
export function decideBoost(m: Machine, c: Conditions, idleMs = BOOST_IDLE_MS): { boost: boolean; why: string } {
  if (m.memory < BOOST_MIN_MEMORY) return { boost: false, why: "this Mac has less than 16 GB of memory" };
  if (limitsFor(m, true).duckThreads <= limitsFor(m, false).duckThreads && limitsFor(m, true).duckMemory <= limitsFor(m, false).duckMemory)
    return { boost: false, why: "this Mac has nothing more to give" };
  if (!c) return { boost: false, why: "can't read whether the Mac is plugged in and idle" };
  if (c.power !== "ac") return { boost: false, why: c.power === "unknown" ? "can't tell whether the Mac is plugged in" : "the Mac is on battery" };
  if (c.lowPower) return { boost: false, why: "Low Power Mode is on" };
  if (c.thermal === "serious" || c.thermal === "critical") return { boost: false, why: "the Mac is running hot" };
  if (typeof c.hidIdleMs !== "number") return { boost: false, why: "can't tell when the Mac was last used" };
  if (c.hidIdleMs < idleMs) return { boost: false, why: "someone is using the Mac" };
  return { boost: true, why: `plugged in and nobody has used the Mac for ${Math.floor(c.hidIdleMs / 60_000)} min` };
}

export function profileFor(m: Machine, c: Conditions, idleMs = BOOST_IDLE_MS): Limits & { why: string } {
  const d = decideBoost(m, c, idleMs);
  return { ...limitsFor(m, d.boost), why: d.why };
}

/** "16 GB", "512 MB". */
export function bytesText(b: number): string {
  return b >= GB ? `${Math.round((b / GB) * 10) / 10} GB` : `${Math.round(b / 1024 ** 2)} MB`;
}

/** "DuckDB 16 threads, 12 GB; AI models 8 threads; keyword index 8 threads". */
export function limitsText(l: Limits): string {
  return `DuckDB ${l.duckThreads} threads, ${bytesText(l.duckMemory)}; AI models ${l.modelThreads} threads; keyword index ${l.indexThreads} threads, ${bytesText(l.indexMemory)}`;
}

/** "4m12s", "12.3s", "1h04m". */
export function durationText(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 100) / 10}s`;
  const s = Math.round(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

export type BoostSource = {
  current(): Limits;
  /** While held (heavy jobs running) the governor follows the Mac's state; returns the release. */
  hold(): () => void;
  onChange(fn: (l: Limits) => void): () => void;
};

export type BoostWiring = {
  /** The Mac's power and idle time now (the shell's idle monitor), or null when it can't be read. */
  read: () => Promise<Conditions>;
  /** Called the moment the shell says the Mac must stop background work (someone touched it); returns the unsubscribe. */
  onInput?: (fn: () => void) => () => void;
  /** Tells the shell the new limits (ONNX Runtime threads for model sessions loaded from now on). */
  applyShell?: (l: Limits) => Promise<unknown>;
};

const defaultLog = (m: string) => {
  // Tests run many imports: only the log lines they ask for.
  if (!process.env.VITEST) process.stderr.write(`${m}\n`);
};

export class BoostGovernor implements BoostSource {
  private limits: Limits;
  private wiring: BoostWiring | null = null;
  private holds = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private offInput: (() => void) | null = null;
  private listeners = new Set<(l: Limits) => void>();
  private chain: Promise<unknown> = Promise.resolve();
  /** When each profile started (the last few hundred changes), for "boost for 3m of it" in the step log. */
  private history: { at: number; limits: Limits }[] = [];
  private lastWhy = "";

  constructor(
    private readonly o: { machine?: Machine; now?: () => number; log?: (m: string) => void; everyMs?: number; boostedEveryMs?: number; idleMs?: number } = {},
  ) {
    this.limits = limitsFor(this.machine(), false);
    this.history.push({ at: this.now(), limits: this.limits });
  }

  private machine(): Machine {
    return this.o.machine ?? thisMachine();
  }
  private now(): number {
    return this.o.now?.() ?? Date.now();
  }
  private log(m: string): void {
    (this.o.log ?? defaultLog)(m);
  }

  /** Connects the governor to the shell's idle monitor (main.ts, window-main.ts); null disconnects it (everyday only). */
  configure(w: BoostWiring | null): void {
    this.offInput?.();
    this.offInput = null;
    this.wiring = w;
    if (w && this.holds > 0) this.listen();
    void this.check();
  }

  current(): Limits {
    return this.limits;
  }

  everyday(): Limits {
    return limitsFor(this.machine(), false);
  }

  onChange(fn: (l: Limits) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  hold(): () => void {
    this.holds++;
    if (this.holds === 1) {
      this.listen();
      void this.check();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      if (this.holds > 0) return;
      this.stopTimer();
      this.offInput?.();
      this.offInput = null;
      // No heavy job left: back to everyday at once.
      void this.serial(async () => this.set(limitsFor(this.machine(), false), "no heavy job is running"));
    };
  }

  /** Reads the Mac's state now and switches when the decision changed. */
  check(): Promise<Limits> {
    return this.serial(async () => {
      if (this.holds === 0 || !this.wiring) {
        this.set(limitsFor(this.machine(), false), this.holds === 0 ? "no heavy job is running" : "the Mac's state can't be read here");
        return this.limits;
      }
      const c = await this.wiring.read().catch(() => null);
      // Released while reading: stays everyday.
      if (this.holds === 0) return this.limits;
      const p = profileFor(this.machine(), c, this.o.idleMs);
      const { why, ...limits } = p;
      this.set(limits, why);
      this.schedule();
      return this.limits;
    });
  }

  /** Milliseconds spent boosted between `since` and now. */
  boostedMs(since: number, until = this.now()): number {
    let total = 0;
    for (let i = 0; i < this.history.length; i++) {
      const h = this.history[i]!;
      if (h.limits.profile !== "boost") continue;
      const end = this.history[i + 1]?.at ?? until;
      const from = Math.max(h.at, since);
      const to = Math.min(end, until);
      if (to > from) total += to - from;
    }
    return total;
  }

  /** "boost: 16 threads, 12 GB", "everyday: 8 threads, 6 GB", or "boost for 3m10s of it: ...; else ..." since `since`. */
  describe(since: number, until = this.now()): string {
    const b = limitsFor(this.machine(), true);
    const e = limitsFor(this.machine(), false);
    const boosted = this.boostedMs(since, until);
    const span = Math.max(0, until - since);
    const of = (l: Limits) => `${l.duckThreads} threads, ${bytesText(l.duckMemory)}`;
    if (boosted <= 0) return `everyday: ${of(e)}`;
    if (boosted >= span - 1000) return `boost: ${of(b)}`;
    return `boost for ${durationText(boosted)} of it: ${of(b)}; else ${of(e)}`;
  }

  private set(next: Limits, why: string): void {
    const changed = next.profile !== this.limits.profile || JSON.stringify(next) !== JSON.stringify(this.limits);
    if (!changed) {
      this.lastWhy = why;
      return;
    }
    this.limits = next;
    this.history.push({ at: this.now(), limits: next });
    if (this.history.length > 300) this.history.splice(0, this.history.length - 300);
    this.log(next.profile === "boost" ? `[boost] Boost on (${why}): ${limitsText(next)}` : `[boost] Back to everyday limits (${why}): ${limitsText(next)}`);
    this.lastWhy = why;
    void this.wiring?.applyShell?.(next).catch((e: unknown) => this.log(`[boost] couldn't tell the app's shell: ${e instanceof Error ? e.message : String(e)}`));
    for (const fn of this.listeners) {
      try {
        fn(next);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /** Why the current profile applies (for status views and tests). */
  why(): string {
    return this.lastWhy;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  private listen(): void {
    if (this.offInput || !this.wiring?.onInput) return;
    this.offInput = this.wiring.onInput(() => {
      if (this.limits.profile === "boost") void this.check();
    });
  }

  private schedule(): void {
    this.stopTimer();
    if (this.holds === 0) return;
    const ms = this.limits.profile === "boost" ? (this.o.boostedEveryMs ?? CHECK_BOOSTED_EVERY_MS) : (this.o.everyMs ?? CHECK_EVERY_MS);
    this.timer = setTimeout(() => void this.check(), ms);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The engine's one governor (duck.ts uses it unless given another). */
export const boost = new BoostGovernor();

/** Wires the governor to the shell's idle monitor (compute/capability.ts LocalCompute) and the shell's model sessions. */
export function wireBoost(
  compute: { live(): Promise<{ reading: { power: string; hidIdleMs: number | null; lowPower?: boolean; thermal?: string } } | null>; onStop(fn: (reasons: string[]) => void): () => void } | null | undefined,
  shell: { available: boolean; request<T>(command: string, params?: unknown, timeoutMs?: number): Promise<T> },
  governor: BoostGovernor = boost,
): void {
  if (!compute || !shell.available) return governor.configure(null);
  governor.configure({
    read: async () => {
      const s = await compute.live();
      return s ? (s.reading as NonNullable<Conditions>) : null;
    },
    onInput: (fn) => compute.onStop(() => fn()),
    applyShell: (l) => shell.request("models.threads", { intra: l.modelThreads }, 5_000),
  });
}

/**
 * Threads and memory for a keyword index build (dir.index.build, text_index.rs): more while boosted, nothing extra
 * otherwise (the shell keeps its everyday 4 threads and 256 MB). Fixed for the build once it starts.
 */
export function indexResources(governor: BoostSource = boost): { threads?: number; memory?: number } {
  const l = governor.current();
  return l.profile === "boost" ? { threads: l.indexThreads, memory: l.indexMemory } : {};
}

/** A timer for one step of a job: `done("merge", rows)` gives "merge 12.3M rows in 4m12s (boost: 16 threads, 12 GB)". */
export function stepTime(governor: BoostGovernor = boost, now: () => number = Date.now) {
  let t0 = now();
  return {
    done(what: string, rows?: number): string {
      const t = now();
      const line = `${what}${typeof rows === "number" ? ` ${rowsText(rows)} rows` : ""} in ${durationText(t - t0)} (${governor.describe(t0, t)})`;
      t0 = t;
      return line;
    },
    restart(): void {
      t0 = now();
    },
  };
}

function rowsText(n: number): string {
  if (n >= 1e9) return `${Math.round(n / 1e8) / 10}B`;
  if (n >= 1e6) return `${Math.round(n / 1e5) / 10}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/** climbOS's log (stderr, which lands in <data>/logs/climbos.log); quiet in tests. */
export function boostLog(line: string): void {
  defaultLog(line);
}
