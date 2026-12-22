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

/** A queue for work that takes a lot of memory: one at a time on the whole machine. A test that stops leaves at once, waiting or not; the next one starts when the work before it has really ended. */
export function queue(): <T>(work: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return async (work, signal) => {
    const turn = last.then(() => { signal?.throwIfAborted(); return work(); });
    last = turn.catch(() => {});
    if (!signal) return await turn;
    let stop!: () => void;
    const stopped = new Promise<never>((_, no) => { stop = () => no(signal.reason); });
    if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
    try { return await Promise.race([turn, stopped]); } finally { signal.removeEventListener("abort", stop); }
  };
}
