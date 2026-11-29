// Runs many jobs with a concurrency cap and politeness per key (a domain):
// jobs for the same domain run one at a time with a gap between them, so a
// bulk enrichment never hammers one website or mail server.

export type PoliteOptions<T> = {
  concurrency: number;
  keyOf: (item: T) => string;
  /** Wait between two jobs for the same key. */
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Stop starting new jobs once this says so (time budget, cancellation). */
  shouldStop?: () => boolean;
};

export type PoliteResult<R> = { ok: true; value: R } | { ok: false; error: string } | { ok: false; skipped: true };

export async function politeMap<T, R>(items: T[], fn: (item: T) => Promise<R>, opts: PoliteOptions<T>): Promise<PoliteResult<R>[]> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const groups = new Map<string, number[]>();
  items.forEach((item, i) => {
    const k = opts.keyOf(item).toLowerCase();
    groups.set(k, [...(groups.get(k) ?? []), i]);
  });
  const queue = [...groups.values()];
  const results: PoliteResult<R>[] = items.map(() => ({ ok: false, skipped: true }) as const);
  const worker = async () => {
    for (;;) {
      const group = queue.shift();
      if (!group) return;
      for (let j = 0; j < group.length; j++) {
        if (opts.shouldStop?.()) return;
        if (j > 0 && opts.gapMs) await sleep(opts.gapMs);
        const i = group[j]!;
        try {
          results[i] = { ok: true, value: await fn(items[i]!) };
        } catch (e) {
          results[i] = { ok: false, error: e instanceof Error ? e.message : "Unknown error" };
        }
      }
    }
  };
  const n = Math.max(1, Math.min(opts.concurrency, queue.length));
  await Promise.all(Array.from({ length: n }, worker));
  return results;
}
