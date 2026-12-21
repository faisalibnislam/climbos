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
