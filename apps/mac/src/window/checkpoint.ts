// Checkpoints for the window's database. PGlite runs Postgres in single-user mode: there is no checkpointer process,
// so nothing folds the write-ahead log (<data>/pg/pg_wal) back into the tables while climbOS runs, and the window is
// never closed cleanly when climbOS quits. Every launch then replays the whole log since the last checkpoint, and the
// log only stops growing when a replay ends. On 2026-12-02 a busy hour left 2.7 GB of log, and the next launch spent
// about 10 minutes replaying it on "Starting climbOS" (and failed on the owner's Mac). A CHECKPOINT every few minutes
// (sooner after heavy writing) keeps the log, and so the replay at the next launch, to seconds.

export type CheckpointDb = { exec(sql: string): Promise<unknown> };

/** Check this often whether a checkpoint is due. */
export const CHECK_EVERY_MS = 30_000;
/** Checkpoint once this much log has been written since the last one... */
export const CHECKPOINT_AFTER_BYTES = 64 * 1024 * 1024;
/** ...or once any has been written and this long has passed. */
export const CHECKPOINT_AFTER_MS = 5 * 60_000;

/** Whether a checkpoint is due, from the log written and the time since the last one. */
export function checkpointDue(walBytesSince: number, msSince: number): boolean {
  if (walBytesSince <= 0) return false;
  return walBytesSince >= CHECKPOINT_AFTER_BYTES || msSince >= CHECKPOINT_AFTER_MS;
}

/**
 * Runs a checkpoint now, then whenever one is due. `walBytes` is the log written so far (pg-direct.ts counts it); with
 * no count (the in-memory filesystem), a checkpoint runs every CHECKPOINT_AFTER_MS. Returns `stop`, and `now` for a
 * checkpoint on demand (before climbOS quits).
 */
export function startCheckpoints(
  db: CheckpointDb,
  walBytes: (() => number) | null,
  log: (m: string) => void,
  clock: { now(): number; every(fn: () => void, ms: number): () => void } = {
    now: () => Date.now(),
    every: (fn, ms) => {
      const t = setInterval(fn, ms);
      return () => clearInterval(t);
    },
  },
): { stop(): void; now(): Promise<void> } {
  let lastBytes = walBytes?.() ?? 0;
  let lastAt = clock.now();
  let running: Promise<void> | null = null;
  let stopped = false;

  const run = (why: string): Promise<void> => {
    if (running) return running;
    const bytes = walBytes?.() ?? 0;
    const t0 = clock.now();
    running = db
      .exec("checkpoint")
      .then(() => {
        const mb = Math.round((bytes - lastBytes) / 1e6);
        lastBytes = bytes;
        lastAt = clock.now();
        log(`checkpoint (${why}): ${mb} MB of log in ${lastAt - t0} ms`);
      })
      .catch((e: unknown) => log(`checkpoint failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        running = null;
      });
    return running;
  };

  // Right away: what a replay at launch just recovered is folded in, so the next launch doesn't replay it again.
  void run("opened");
  const cancel = clock.every(() => {
    if (stopped) return;
    const since = walBytes ? walBytes() - lastBytes : 1;
    if (checkpointDue(since, clock.now() - lastAt)) void run(since >= CHECKPOINT_AFTER_BYTES ? "log size" : "interval");
  }, CHECK_EVERY_MS);

  return {
    stop() {
      stopped = true;
      cancel();
    },
    now: () => run("on demand"),
  };
}
