// The team's uploaded files, read before a test starts: what they are called, and how large their pictures really are.
// Nobody has checked these files, so what a picture is comes from its own bytes, never from its name or type.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import { isPicture, type SubjectFile } from "@climbos/engine";
import { PAGE_PICTURE, PAGE_PIXELS, PAGE_WIDTHS, PICTURE, pictureSize } from "@climbos/scenes";
import { cloud, CloudError } from "./cloud";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
export type Here = { token: string; team: NonNullable<Args<"web", "runs.create">["team"]> };
const NOT_THERE = "One of those files isn’t available. Upload it again.";
/** How long reading a test's files may take in all. */
const READ_SECONDS = 30;

/** Two files with one name stay apart: the second becomes "name (2).pdf". */
export function apart<T extends { name: string }>(files: T[]): T[] {
  const seen = new Set<string>();
  return files.map((f) => {
    let name = f.name;
    for (let n = 2; seen.has(name); n++) { const dot = f.name.lastIndexOf("."); name = dot > 0 ? `${f.name.slice(0, dot)} (${n})${f.name.slice(dot)}` : `${f.name} (${n})`; }
    seen.add(name);
    return { ...f, name };
  });
}
/** The team's own files with these ids, in this order. */
export async function filesOf(here: Here, ids: string[]): Promise<SubjectFile[]> {
  const own = ids.length ? await cloud("assets.info", { ...here, ids }) : [];
  if (own.length !== ids.length) return bad(NOT_THERE);
  return ids.map((id) => { const f = own.find((o) => o.id === id)!; return { name: f.name, mime: f.mime, size: f.size, asset: id }; });
}

export type Size = { width: number; height: number };
/** The size a picture's own bytes give, however large. Null when they are no picture climbOS can show. */
export const anySize = (bytes: Uint8Array): Size | null => pictureSize(bytes, "", { side: Infinity, pixels: Infinity });

/** Bytes as they arrive, up to where `enough` says so. A picture's size is near its start, so the rest of a large one stays where it is. */
async function bytesOf(r: Response, enough: (bytes: Uint8Array) => boolean): Promise<Uint8Array> {
  const reader = r.body?.getReader();
  let bytes = new Uint8Array(0), size = 0, next = 64 * 1024;
  for (;;) {
    const { done, value } = reader ? await reader.read() : { done: true as const, value: undefined };
    if (done || !value) return bytes.subarray(0, size);
    if (size + value.byteLength > bytes.length) { const larger = new Uint8Array(Math.max(size + value.byteLength, bytes.length * 2)); larger.set(bytes.subarray(0, size)); bytes = larger; }
    bytes.set(value, size); size += value.byteLength;
    if (size < next) continue;
    if (enough(bytes.subarray(0, size))) { await reader!.cancel().catch(() => {}); return bytes.subarray(0, size); }
    next = size * 2;
  }
}
/** What these files hold, in their order: a picture as far as its size, anything else whole. All of them together take 30 seconds at most. */
export async function readFiles(here: Here, files: SubjectFile[]): Promise<Uint8Array[]> {
  if (!files.length) return [];
  const found = await cloud("assets.sources", { ...here, ids: files.map((f) => f.asset) });
  // A timer of our own rather than AbortSignal.timeout, so the wait is the same one the tests' clock moves.
  const late = new AbortController(), timer = setTimeout(() => late.abort(new Error("timed out")), READ_SECONDS * 1000);
  try {
    return await Promise.all(files.map(async (f) => {
      const at = found.find((x) => x.id === f.asset), got = at && (await fetch(at.url, { signal: late.signal }));
      if (!got?.ok) return bad(NOT_THERE);
      return await bytesOf(got, (bytes) => isPicture(f.mime) && anySize(bytes) !== null);
    }));
  } catch (e) {
    if (late.signal.aborted) return bad("Reading the files took too long. Try again.");
    if (e instanceof CloudError) throw e;
    return bad(NOT_THERE);
  } finally { clearTimeout(timer); late.abort(); }
}

export const millions = (n: number) => (n / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 0 });
/** The size of a picture a scene shows, by its own bytes. Refuses one that is no picture, or too large. */
export function scenePicture(f: Pick<SubjectFile, "name" | "mime">, bytes: Uint8Array): Size {
  const size = pictureSize(bytes, f.mime), real = size ?? anySize(bytes);
  if (!size && real && Math.max(real.width, real.height) <= PICTURE.side && real.width * real.height > PICTURE.pixels) return bad(`${f.name} is ${Math.ceil((real.width * real.height) / 1_000_000)} million pixels. A picture can be ${millions(PICTURE.pixels)} million at most.`);
  return size ?? bad(`${f.name} isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.`);
}
/** The width the test server can draw a large picture down to. Its height follows, and no picture is made larger. */
const DRAWN_WIDTH = Math.min(...PAGE_WIDTHS);
/**
 * Refuses a Page test that would play with pictures missing: one that is no picture, one too large on its own, or more than a page shows
 * together, counted at the size the test server draws them. A PDF's pages can't be measured here: the test server counts those. `more` are pictures on their way in, such as a link's.
 */
export async function checkPagePictures(here: Here, files: SubjectFile[], more: { name: string; bytes: Uint8Array }[] = []): Promise<void> {
  const pictures = files.filter((f) => isPicture(f.mime)), read = await readFiles(here, pictures);
  let drawn = 0;
  for (const { name, bytes } of [...pictures.map((f, i) => ({ name: f.name, bytes: read[i]! })), ...more]) {
    const size = anySize(bytes);
    if (!size || size.width < 1 || size.height < 1) return bad(`${name} isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF.`);
    const most = Math.max(size.width, size.height) > PAGE_PICTURE.side ? `${PAGE_PICTURE.side.toLocaleString("en-US")} pixels a side` : size.width * size.height > PAGE_PICTURE.pixels ? `${millions(PAGE_PICTURE.pixels)} million pixels` : null;
    if (most) return bad(`${name} is too large to show. A picture on a page can be ${most} at most.`);
    const width = Math.min(size.width, DRAWN_WIDTH);
    drawn += width * Math.ceil((size.height * width) / size.width);
  }
  if (drawn > PAGE_PIXELS) return bad("These pictures are too large to show together. Use fewer or shorter pictures.");
}
