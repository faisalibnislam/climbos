// Visits that hold huge pictures take turns, so that a few of them at once don't use up the machine's memory.
import { PAGE_PICTURE, pictureSize, type Scene } from "@climbos/scenes";

/** Below this many pixels a visit is an ordinary one: it never waits and isn't counted. */
export const HEAVY = 12_000_000;
/**
 * The pixels held at once by huge visits, over every test on the machine. Measured on the server's 4 GB: a visitor holds about 1.1 GB for a page
 * of 70 million pixels, next to 0.8 GB while the next test's pictures are made smaller.
 */
export const ROOM = 100_000_000;

/** The pixels a visitor of this scene holds, or 0 for an ordinary one. */
export function heaviness(scene: Pick<Scene, "files">): number {
  let pixels = 0;
  for (const f of scene.files.values()) { const s = pictureSize(f.bytes, f.mime, PAGE_PICTURE); if (s) pixels += s.width * s.height; }
  return pixels < HEAVY ? 0 : pixels;
}

/** Gives out room in the order it was asked for. One that asks for more than there is goes alone. What it returns gives the room back; calling it again does nothing. */
export function room(most: number): (size: number, signal?: AbortSignal) => Promise<() => void> {
  let used = 0;
  const line: { size: number; go: () => void }[] = [];
  const next = () => { while (line[0] && used + line[0].size <= most) { const first = line.shift()!; used += first.size; first.go(); } };
  return async (asked, signal) => {
    signal?.throwIfAborted();
    const size = Math.min(asked, most);
    if (size <= 0) return () => {};
    await new Promise<void>((yes, no) => {
      const stop = () => { line.splice(line.indexOf(mine), 1); no(signal!.reason); next(); };
      const mine = { size, go: () => { signal?.removeEventListener("abort", stop); yes(); } };
      signal?.addEventListener("abort", stop, { once: true });
      line.push(mine); next();
    });
    let held = true;
    return () => { if (held) { held = false; used -= size; next(); } };
  };
}
/** Room for huge pictures, one for the whole machine, over every test it plays. */
export const seats = { take: room(ROOM) };
