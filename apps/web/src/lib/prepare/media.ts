// A film, a song or a recording, made ready in the person's own browser: still pictures, small clips and what can be measured about the sound.
// The file itself is never sent anywhere. The work is in work.ts, and runs in a worker where the browser starts one.
import type { MediaKind } from "@climbos/engine/media";
import { CannotPrepare, HALFWAY, prepareHere, type MediaAnswer, type Prepared } from "./work";
export { CannotPrepare, type Prepared };

type On = { progress(p: number, what: string): void; signal: AbortSignal };
/** A browser may stop in the middle without an error, at a picture its decoder can't take. After a minute without a word it is given up. Counted in small steps, as a computer that slept for hours wakes up with only one of them gone. */
const STEP = 5000, MOST_STEPS = 12;
const STUCK = "This browser got stuck on this file, so try it in Safari, Chrome or Edge on a computer, or save it as MP4 at 1080p or smaller and add that.";

/** Everything a test needs from one file, or `CannotPrepare` with a sentence for the person. Stopping it by the signal throws the signal's reason. Nothing is given back until all of it is done, so a half-made file can't start a test. A file that ends early gives what there is, with `missing`. */
export async function prepareMedia(file: File, want: { kind: MediaKind }, on: On): Promise<Prepared> {
  on.signal.throwIfAborted();
  const end = new AbortController(), stop = () => end.abort(on.signal.reason);
  on.signal.addEventListener("abort", stop, { once: true });
  let silent = 0;
  const watch = setInterval(() => { if (++silent >= MOST_STEPS) end.abort(new CannotPrepare(STUCK)); }, STEP);
  const over = new Promise<never>((_, failed) => end.signal.addEventListener("abort", () => failed(end.signal.reason), { once: true }));
  over.catch(() => {});
  const inner: On = { signal: end.signal, progress: (p, what) => { silent = 0; if (!end.signal.aborted) on.progress(p, what); } };
  try {
    return (await Promise.race([over, inWorker(file, want.kind, inner)])) ?? (await Promise.race([over, prepareHere(file, want, inner)]));
  } finally {
    clearInterval(watch);
    on.signal.removeEventListener("abort", stop);
  }
}

/** Null where no worker starts, and then the page can do it. */
function inWorker(file: File, kind: MediaKind, on: On): Promise<Prepared | null> {
  let worker: Worker;
  try { worker = new Worker(new URL("./media.worker.ts", import.meta.url), { type: "module" }); } catch { return Promise.resolve(null); }
  // Its decoders and whatever they still hold go with it.
  const stop = () => worker.terminate();
  on.signal.addEventListener("abort", stop, { once: true });
  return new Promise<Prepared | null>((done, failed) => {
    let began = false;
    worker.onmessage = ({ data }: MessageEvent<MediaAnswer>) => {
      began = true;
      if ("p" in data) on.progress(data.p, data.what);
      else if ("done" in data) done(data.done);
      else failed(new CannotPrepare(data.refused ?? HALFWAY, { cause: data.cause }));
    };
    // One that never said a word didn't load. One that broke in the middle would break here too.
    worker.onerror = (e) => { e.preventDefault(); if (began) failed(new CannotPrepare(HALFWAY, { cause: e.message })); else done(null); };
    worker.postMessage({ file, kind });
  }).finally(() => { on.signal.removeEventListener("abort", stop); stop(); });
}
