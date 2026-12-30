// What the members of the Design council are given, from what the runner saw and from pictures somebody added: the material, its pictures by name, and what stands on each.
import "server-only";
import sharp from "sharp";
import type { CouncilAsk, CouncilMaterial, CouncilPage, Seen, Thing } from "@climbos/engine/council-parts";
import { CloudError } from "./cloud";
import type { Looked, Other, Shot, Walked } from "./council-reader";
import { redrawn } from "./panel-run";

export type Picture = { name: string; jpeg: Uint8Array; /** What stands on it, as JSON. */ things?: string };
export type Gathered = { material: CouncilMaterial; pictures: Picture[] };
type Device = "desktop" | "phone";
const bytes = (jpeg: string) => new Uint8Array(Buffer.from(jpeg, "base64"));
/** One thing with a number, as a sign on the material that something was measured. All the rest is kept with the picture, since only whoever asks the members needs it. */
const sign = (things: readonly Thing[]) => { const one = things.find((t) => t.size !== undefined || t.contrast !== undefined); return one ? { things: [one] } : {}; };
const seen = (id: string, { jpeg: _, things, ...s }: Shot, of?: string): Seen => ({ id, ...s, ...sign(things), ...(of ? { of } : {}) });
const picture = (name: string, s: Shot): Picture => ({ name, jpeg: bytes(s.jpeg), ...(s.things.length ? { things: JSON.stringify(s.things) } : {}) });

/** Puts more pages of the same site and the rivals to what is there. One that couldn't be read is named and stops nothing. */
export function withOthers(g: Gathered, pages: readonly Other[], rivals: readonly Other[]): Gathered {
  const { material: m, pictures } = g, shots = [...m.shots], more = [...pictures], own: CouncilPage[] = [], theirs: CouncilPage[] = [], missed: NonNullable<CouncilMaterial["missed"]> = [];
  for (const o of pages) {
    if ("error" in o) { missed.push({ url: o.asked, why: o.error }); continue; }
    own.push({ id: `P${own.length + 2}`, url: o.url, title: o.title, text: o.text });
    if (o.shot) { const id = `S${shots.length + 1}`; shots.push(seen(id, o.shot, o.url)); more.push(picture(id, o.shot)); }
  }
  for (const o of rivals) {
    if ("error" in o) { missed.push({ url: o.asked, why: o.error, rival: true }); continue; }
    const id = `R${theirs.length + 1}`; theirs.push({ id, url: o.url, title: o.title, text: o.text });
    if (o.shot) more.push({ name: id, jpeg: bytes(o.shot.jpeg) });
  }
  return { material: { ...m, shots, ...(own.length ? { pages: own } : {}), ...(theirs.length ? { rivals: theirs } : {}), ...(missed.length ? { missed } : {}) }, pictures: more };
}
/** A page or a prototype, as it was seen. */
export const fromPage = (p: Looked): Gathered => ({ material: { title: p.title, url: p.url, text: p.text, shots: p.shots.map((s, n) => seen(`S${n + 1}`, s)) }, pictures: p.shots.map((s, n) => picture(`S${n + 1}`, s)) });

/** Each device has names of its own, so that its pictures can be kept before the other is through: S1 to S12 on a computer, S13 to S24 on a phone. */
const FIRST: Record<Device, number> = { desktop: 1, phone: 13 };
export const fromWalk = (device: Device, w: Walked) => ({ walk: { device, ended: w.ended, why: w.why }, title: w.title, shots: w.shots.map((s, n) => seen(`S${FIRST[device] + n}`, s)), pictures: w.shots.map((s, n) => picture(`S${FIRST[device] + n}`, s)) });

/** The longest side of a picture as it is kept, in pixels. Claude refuses a larger one when a request has more than twenty, as one about a flow has. */
const SIDE = 2000;
/** A picture from a browser, made smaller when a sharp screen drew more pixels than that. */
export async function fitting(jpeg: Uint8Array): Promise<Uint8Array> {
  const image = sharp(jpeg), size = await image.metadata().catch(() => null);
  return size && Math.max(size.width, size.height) > SIDE ? new Uint8Array(await image.resize({ width: SIDE, height: SIDE, fit: "inside" }).jpeg({ quality: 88 }).toBuffer()) : jpeg;
}
/** Taller than this many times its width, a picture is cut: Claude sees about 1,500 pixels of its longer side, and nobody could read it whole. Then a part is about twice as tall as wide, and as tall as allowed when there would be too many. */
const TALL = 3, PART = 2, MOST_PARTS = 24;
/** How much of a part stands in the next one too, so that what is cut in one is whole in the other. */
const OVERLAP = 0.05;
/** The stretches of a picture, from the top, in shares of it. */
function stretches(shape: number, part: number): { from: number; to: number }[] {
  if (shape <= TALL) return [{ from: 0, to: 1 }];
  const n = Math.ceil((shape - part * OVERLAP) / (part * (1 - OVERLAP))), size = 1 / (n - (n - 1) * OVERLAP);
  return Array.from({ length: n }, (_, i) => ({ from: i * size * (1 - OVERLAP), to: i === n - 1 ? 1 : i * size * (1 - OVERLAP) + size }));
}
/** Pictures somebody added: drawn again from their pixels, and a long one in parts that can be read, each with its place in the whole. One after the other, since a large one takes a lot of memory while it is open. */
export async function fromPictures(ask: Extract<CouncilAsk, { kind: "pictures" }>, get: (n: number) => Promise<Uint8Array | null>): Promise<Gathered> {
  const all: { file: Uint8Array; width: number; height: number }[] = [];
  for (let n = 1; n <= ask.count; n++) {
    const file = (await get(n)) ?? new Uint8Array(), { width, height } = await redrawn(file, n, async (image) => { const m = await image.metadata(); return { width: m.autoOrient.width, height: m.autoOrient.height }; });
    all.push({ file, width, height });
  }
  const parts = (part: number) => all.map((p) => stretches(p.height / p.width, part)), count = (x: ReturnType<typeof parts>) => x.reduce((n, y) => n + y.length, 0), fine = parts(PART), cuts = count(fine) <= MOST_PARTS ? fine : parts(TALL);
  if (count(cuts) > MOST_PARTS) { const longest = cuts.reduce((at, c, n) => (c.length > cuts[at]!.length ? n : at), 0); throw new CloudError("invalid", `Picture ${longest + 1} is too long to be read. Cut it into shorter ones and start again.`); }
  const shots: Seen[] = [], pictures: Picture[] = [];
  for (const [n, p] of all.entries()) for (const [i, s] of cuts[n]!.entries()) {
    const name = `S${shots.length + 1}`, top = Math.round(s.from * p.height), height = Math.min(p.height, Math.round(s.to * p.height)) - top;
    // It is turned upright before it is cut, so a photo that a phone took on its side isn't cut along the wrong edge.
    const jpeg = await redrawn(p.file, n + 1, async (image) => new Uint8Array(await (cuts[n]!.length > 1 ? image.extract({ left: 0, top, width: p.width, height }) : image).resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer()));
    shots.push({ id: name, device: "picture", width: p.width, height, at: i ? "down" : "top", part: { of: n + 1, n: i + 1, all: cuts[n]!.length, from: s.from, to: s.to } }); pictures.push({ name, jpeg });
  }
  return { material: { title: "", text: "", shots }, pictures };
}
