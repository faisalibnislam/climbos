import "server-only";
// Reads a visitor's picture from the store of pictures. Some networks can't reach that store, so browsers get pictures from climbOS's own address (app/faces) and this asks for them.
import { faceStore } from "@climbos/engine";

const TRIES = 3;
/** The picture, or null when the store didn't give it in three tries. */
export async function faceFile(id: string, size: 128 | 512): Promise<ArrayBuffer | null> {
  for (let n = 0; n < TRIES; n++) {
    const r = await fetch(faceStore(id, size), { cache: "force-cache", signal: AbortSignal.timeout(4000) }).catch(() => null);
    const bytes = r?.ok ? await r.arrayBuffer().catch(() => null) : null;
    if (bytes?.byteLength) return bytes;
  }
  return null;
}
