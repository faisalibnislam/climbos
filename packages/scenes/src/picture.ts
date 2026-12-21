// Whether a picture may be shown: its first bytes must be the type it claims, and its own header must give a sane size.
// Anything else (an SVG or a page labelled as a picture, a cut-off file, a picture far too big) shows as "Image not shown".

/** The widest or tallest picture shown, and the most pixels in all. */
const MOST_SIDE = 8000, MOST_PIXELS = 40_000_000;

type Size = { width: number; height: number };

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const le16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const be32 = (b: Uint8Array, at: number) => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;

function png(b: Uint8Array): Size | null {
  const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 24 || !SIGNATURE.every((x, i) => b[i] === x) || ascii(b, 12, 16) !== "IHDR") return null;
  return { width: be32(b, 16), height: be32(b, 20) };
}

function gif(b: Uint8Array): Size | null {
  if (b.length < 10 || !["GIF87a", "GIF89a"].includes(ascii(b, 0, 6))) return null;
  return { width: le16(b, 6), height: le16(b, 8) };
}

function webp(b: Uint8Array): Size | null {
  if (b.length < 25 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 12) !== "WEBP") return null;
  const chunk = ascii(b, 12, 16);
  // Lossy: a key frame's start code, then 14-bit width and height.
  if (chunk === "VP8 ") return b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff } : null;
  // Lossless: a signature byte, then width - 1 and height - 1 in 14 bits each.
  if (chunk === "VP8L") {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  // Extended: canvas width - 1 and height - 1 in 24 bits each.
  if (chunk === "VP8X") return b.length < 30 ? null : { width: le24(b, 24) + 1, height: le24(b, 27) + 1 };
  return null;
}

/** A JPEG's size is in its frame header (SOF), found by walking its segments. */
function jpeg(b: Uint8Array): Size | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let at = 2;
  while (at + 3 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    // Markers that stand alone, with no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = be16(b, at + 2);
    if (length < 2) return null;
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) return at + 9 <= b.length ? { height: be16(b, at + 5), width: be16(b, at + 7) } : null;
    at += 2 + length;
  }
  return null;
}

const READERS: Record<string, (b: Uint8Array) => Size | null> = { "image/png": png, "image/jpeg": jpeg, "image/gif": gif, "image/webp": webp };

/** The picture's size, when its bytes are the type it claims and the size is sane. Null when it must not be shown. */
export function pictureSize(bytes: Uint8Array, mime: string): Size | null {
  const size = READERS[mime.toLowerCase()]?.(bytes) ?? null;
  if (!size || size.width < 1 || size.height < 1 || size.width > MOST_SIDE || size.height > MOST_SIDE || size.width * size.height > MOST_PIXELS) return null;
  return size;
}

/** Whether a file may be shown as a picture. */
export const shown = (file: { bytes: Uint8Array; mime: string }): boolean => pictureSize(file.bytes, file.mime) !== null;
