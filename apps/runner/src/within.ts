export class TimeUp extends Error { constructor() { super("It took too long."); } }

/** Waits for a browser's work, but not past `seconds` and not once the test stops. */
export async function within<T>(seconds: number, work: Promise<T>, signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined, stop: (() => void) | undefined;
  const limit = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new TimeUp()), seconds * 1000);
    stop = () => no(signal!.reason);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
  });
  try { return await Promise.race([work, limit]); } finally { clearTimeout(timer); if (stop) signal?.removeEventListener("abort", stop); }
}

export type Alone = "pictures" | "videos";
/** Asked before such work begins. In one process its queue is enough. A test in a process of its own asks the runner (apart.ts). */
export const alone = { take: async (_what: Alone, _signal?: AbortSignal): Promise<() => void> => () => {} };
/** A queue for work that takes a lot of memory: one at a time on the whole machine. A test that stops leaves at once, waiting or not; the next one starts when the work before it has really ended. */
export function queue(what: Alone): <T>(work: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return async (work, signal) => {
    const turn = last.then(async () => { signal?.throwIfAborted(); const free = await alone.take(what, signal); try { return await work(); } finally { free(); } });
    last = turn.catch(() => {});
    if (!signal) return await turn;
    let stop!: () => void;
    const stopped = new Promise<never>((_, no) => { stop = () => no(signal.reason); });
    if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
    try { return await Promise.race([turn, stopped]); } finally { signal.removeEventListener("abort", stop); }
  };
}
