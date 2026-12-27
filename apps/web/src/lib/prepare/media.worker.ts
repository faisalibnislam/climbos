// Prepares a film or a recording away from the page, so its buttons and its progress bar never wait for a picture. Asked by media.ts, which ends it to stop it.
import type { MediaKind } from "@climbos/engine/media";
import { CannotPrepare, prepareHere, type MediaAnswer } from "./work";

const say = (a: MediaAnswer) => self.postMessage(a);
self.onmessage = async (e: MessageEvent<{ file: File; kind: MediaKind }>) => {
  const { file, kind } = e.data;
  try {
    say({ done: await prepareHere(file, { kind }, { progress: (p, what) => say({ p, what }), signal: new AbortController().signal }) });
  } catch (error) {
    // Errors lose their kind on the way to the page, so the sentence and the cause go as words.
    say({ refused: error instanceof CannotPrepare ? error.message : null, cause: String((error as Error)?.cause ?? error) });
  }
};
