// A small MP4 built box by box, for tests. `turn` is the header's turning table: upright, a quarter turn or left out.
export type Bytes = number[];
export const be32 = (n: number): Bytes => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const word = (s: string): Bytes => [...s].map((c) => c.charCodeAt(0));
export const zeros = (n: number): Bytes => new Array<number>(n).fill(0);
export const box = (type: string, ...inside: Bytes[]): Bytes => { const body = inside.flat(); return [...be32(body.length + 8), ...word(type), ...body]; };
export const ONE = be32(0x10000), NONE = be32(0), END = be32(0x40000000);
export const UPRIGHT = [ONE, NONE, NONE, NONE, ONE, NONE, NONE, NONE, END].flat(), QUARTER = [NONE, ONE, NONE, be32(0xffff0000), NONE, NONE, NONE, NONE, END].flat();
export const mp4 = (seconds: number, w = 1080, h = 1920, turn = UPRIGHT) => new Uint8Array([
  ...box("ftyp", word("isom"), be32(512), word("isom")),
  ...box("moov", box("mvhd", be32(0), zeros(8), be32(1000), be32(seconds * 1000), zeros(80)), box("trak", box("tkhd", be32(7), zeros(36), turn, be32(w * 65536), be32(h * 65536)), box("mdia", box("hdlr", zeros(8), word("vide"), zeros(13))))),
  ...box("mdat", zeros(64)),
]);
