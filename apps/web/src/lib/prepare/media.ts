// A film, a song or a recording, made ready in the person's own browser: still pictures, small clips and what can be measured about the sound.
// The file itself is never sent anywhere. The work is in work.ts, and runs in a worker where the browser starts one.
import type { MediaKind } from "@climbos/engine/media";
import { CannotPrepare, HALFWAY, prepareHere, type MediaAnswer, type Prepared } from "./work";
export { CannotPrepare, type Prepared };

type On = { progress(p: number, what: string): void; signal: AbortSignal };
/** Everything a test needs from one file, or `CannotPrepare` with a sentence for the person. Stopping it by the signal throws the signal's reason. Nothing is given back until all of it is done, so a half-made file can't start a test. */
export async function prepareMedia(file: File, want: { kind: MediaKind }, on: On): Promise<Prepared> {
  on.signal.throwIfAborted();
  let worker: Worker;
  try { worker = new Worker(new URL("./media.worker.ts", import.meta.url), { type: "module" }); } catch { return await prepareHere(file, want, on); }
  let stop = () => {};
  try {
    const got = await new Promise<Prepared | null>((done, failed) => {
      let began = false;
      stop = () => failed(on.signal.reason);
      on.signal.addEventListener("abort", stop, { once: true });
      worker.onmessage = ({ data }: MessageEvent<MediaAnswer>) => {
        began = true;
        if (on.signal.aborted) return;
        if ("p" in data) on.progress(data.p, data.what);
        else if ("done" in data) done(data.done);
        else failed(new CannotPrepare(data.refused ?? HALFWAY, { cause: data.cause }));
      };
      // One that never said a word didn't load, and the page can do it. One that broke in the middle would break here too.
      worker.onerror = (e) => { e.preventDefault(); if (began) failed(new CannotPrepare(HALFWAY, { cause: e.message })); else done(null); };
      worker.postMessage({ file, kind: want.kind });
    });
    return got ?? (await prepareHere(file, want, on));
  } finally {
    on.signal.removeEventListener("abort", stop);
    // Its decoders and whatever they still hold go with it.
    worker.terminate();
  }
}
