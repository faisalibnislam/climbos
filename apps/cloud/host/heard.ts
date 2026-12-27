// A film or a recording for a test on a Mac. climbOS listens to it (convex/play.ts), because Google's key never leaves Convex, and the Mac asks until it is done.
// What was written down is put together here by the same code as in the cloud.
import { ClaudeError, OwnFault, Stopped, type Run } from "@climbos/engine";
import type { At } from "./hosted";
import type { Hear } from "./here";
import { listenTo, Turn } from "./listen";
import type { Cloud } from "./send";

const LOST = "The work of this test couldn’t be loaded.";
const rest = (ms: number, signal: AbortSignal) => new Promise<void>((go, no) => {
  const stop = () => { clearTimeout(timer); no(signal.reason as Error); }, timer = setTimeout(() => { signal.removeEventListener("abort", stop); go(); }, ms);
  if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
});

/** `every` is how often it asks, in milliseconds. A Mac that goes away in between loses nothing: climbOS goes on listening, and the next to ask gets it. */
export const heardFor = (cloud: Cloud, uuid: string, lease: string, every = 3000): Hear => async (run: Pick<Run, "setup">, download: At["download"], signal: AbortSignal, say: (what: string) => void) => {
  const kept = new Map<string, string>();
  for (let first = true; ; first = false) {
    signal.throwIfAborted();
    const got = await cloud("listen.wanted", { uuid, lease, first }).catch((e: unknown) => { if (["offline", "server"].includes((e as { code?: string }).code ?? "")) return null; throw e; });
    signal.throwIfAborted();
    if (got && "kept" in got && got.kept) { for (const k of got.kept) kept.set(k.key, k.body); break; }
    if (got && "why" in got) {
      if (got.needs) throw new ClaudeError(got.why, { needs: got.needs });
      if (got.busy) throw new ClaudeError(got.why, { busy: true });
      throw got.ours ? new OwnFault(got.why) : new Error(got.why);
    }
    if (got?.said) say(got.said);
    await rest(every, signal);
  }
  const none = async () => { throw new Stopped(); };
  return await listenTo({ cloud, uuid, lease, turn: new Turn(), books: {
    // Everything is written down, so neither the key nor money is asked for.
    settings: async () => ({ key: null, model: "", links: true }), fresh: async () => null, take: async ({ key }) => { const body = kept.get(key); return body === undefined ? { no: LOST } : { kept: body }; },
    begin: none, keep: none, cut: none, drop: async () => null, unheard: async () => ({ charged: 1 }),
  } }, run, download, signal, () => {});
};
