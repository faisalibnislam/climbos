// Phone photos and long screenshots made smaller before a page is drawn. A page is 1280 pixels wide and is pictured at no more than double
// that, so nobody sees a difference, and the test's browser holds a fraction of the memory.
import { pictureSize } from "@climbos/scenes";
import sharp from "sharp";

const WIDEST = 2560;
/** The largest picture opened here: a page shows none larger. */
const MOST = { side: 30_000, pixels: 64_000_000 };
/** The most pixels a frame of a moving picture may have to be kept moving. */
const MOST_MOVING = 16_000_000;
const SECONDS = 30;

let line: Promise<unknown> = Promise.resolve();
/** The picture 2560 pixels wide when it is wider, upright and in its own format. The same bytes when it is narrower, or can't be made smaller. One at a time on the whole machine. */
export function shrunk(bytes: Uint8Array): Promise<Uint8Array> {
  // Its own header first: only a PNG, JPEG, GIF or WebP of a sane size is ever opened.
  const size = pictureSize(bytes, "", MOST);
  if (!size || Math.max(size.width, size.height) <= WIDEST) return Promise.resolve(bytes);
  return inLine(() => shrink(bytes).catch(() => bytes));
}
/** One picture at a time on the whole machine. `work` never throws. */
function inLine<T>(work: () => Promise<T>): Promise<T> {
  const next = line.then(work);
  line = next;
  return next;
}

/**
 * Whether the picture can be read to its end, so a file cut short or damaged past its header isn't shown half grey. Small faults that a browser
 * shrugs off, such as extra bytes, are fine. A moving picture is read up to its first frame. One at a time on the whole machine.
 */
export function whole(bytes: Uint8Array): Promise<boolean> {
  if (!pictureSize(bytes, "", MOST)) return Promise.resolve(false);
  return inLine(() => sharp(bytes, { limitInputPixels: MOST.pixels, sequentialRead: true, failOn: "error" }).resize(16, 16, { fit: "fill" }).timeout({ seconds: SECONDS }).raw().toBuffer().then(() => true, () => false));
}

async function shrink(bytes: Uint8Array): Promise<Uint8Array> {
  const open = () => sharp(bytes, { limitInputPixels: MOST.pixels, sequentialRead: true });
  const { width, height, format, pages = 1, autoOrient } = await open().metadata();
  // A photo stored lying down is as wide as it is seen.
  if (autoOrient.width <= WIDEST || (pages > 1 && width * height <= MOST_MOVING)) return bytes;
  const small = open().autoOrient().resize({ width: WIDEST, withoutEnlargement: true }).timeout({ seconds: SECONDS });
  const out = format === "jpeg" ? small.jpeg({ quality: 88 }) : format === "webp" ? small.webp({ quality: 90 }) : small.png();
  return new Uint8Array(await out.toBuffer());
}
