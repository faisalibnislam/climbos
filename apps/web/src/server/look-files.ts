// The files of a team's own look, checked before they are stored. A picture is drawn again from its pixels, so nothing else in the file is kept. A font is kept as it is, and only ever shown to people as a font.
import sharp from "sharp";
import type { Drawn, Picture } from "@climbos/engine/brand";
import { CloudError } from "./cloud";
import { drawing } from "./safe-svg";

const MOST_PICTURE = 3_000_000, MOST_FONT = 1_000_000, LONGEST = 1200, ICON = 128;
/** How a PNG, a JPEG and a WebP begin. */
const PIXELS = /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|RIFF[^]{4}WEBP)/;
const limits = { limitInputPixels: 40_000_000 };

/** Any picture as a PNG: a browser icon in a square, the rest at most 1200 pixels long. */
export async function drawPicture(raw: Buffer, picture: Picture): Promise<Buffer> {
  if (raw.length > MOST_PICTURE) throw new CloudError("invalid", "Use a picture under 3 MB.");
  // Before the drawing program sees any of it. A packed drawing can't be read as it is, so it counts as something else.
  const kind = PIXELS.test(raw.subarray(0, 12).toString("latin1")) ? "fine" : drawing(raw);
  if (kind === "heavy") throw new CloudError("invalid", "This drawing holds a picture, an effect or very many shapes. Export the logo as PNG and use that.");
  try {
    if (kind === "other") throw new Error("format");
    const { format, width, height } = await sharp(raw, { limitInputPixels: false }).metadata();
    if (!["png", "jpeg", "webp", "svg"].includes(format)) throw new Error("format");
    // A drawing has no pixels of its own, so it is drawn at the size that is kept, whatever size it says it is. It is given as bytes without an address, so the drawing program runs no script and opens no file and no other address.
    const image = format === "svg" ? sharp(raw, { ...limits, density: Math.min(100_000, Math.max(1, (72 * LONGEST) / Math.max(width, height))) }) : sharp(raw, limits);
    const sized = picture === "icon" ? image.rotate().resize({ width: ICON, height: ICON, fit: "contain", background: "#00000000" }) : image.rotate().resize({ width: LONGEST, height: LONGEST, fit: "inside", withoutEnlargement: true });
    return await sized.timeout({ seconds: 20 }).png({ compressionLevel: 9 }).toBuffer();
  } catch { throw new CloudError("invalid", "Use a PNG, JPEG, WebP or SVG picture of at most 40 megapixels."); }
}

/** The size of a picture that was drawn here, and the color of what shows in it. An email is written where no picture can be opened, and has to know that a white logo can't stand on white. */
export async function seen(png: Buffer): Promise<Drawn> {
  const { width, height } = await sharp(png).metadata(), { data, info } = await sharp(png).ensureAlpha().toColorspace("srgb").resize({ width: 80, height: 80, fit: "inside", withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]!, right = info.width - 1, low = info.height - 1, sum: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) { const alpha = data[i + 3]!; for (const c of [0, 1, 2] as const) sum[c] += data[i + c]! * alpha; sum[3] += alpha; }
  // One that is filled to its corners stands on a background of its own.
  if (!sum[3] || [at(0, 0), at(right, 0), at(0, low), at(right, low)].every((a) => a > 127)) return { width, height };
  return { width, height, shade: `#${sum.slice(0, 3).map((s) => Math.round(s / sum[3]).toString(16).padStart(2, "0")).join("")}` };
}

const FONTS: Record<string, string> = { "774f4632": "font/woff2", "774f4646": "font/woff", "00010000": "font/ttf", "4f54544f": "font/otf" };
/** The type of a font, by its first bytes. */
export function readFont(raw: Buffer): string {
  if (raw.length > MOST_FONT) throw new CloudError("invalid", "Use a font under 1 MB.");
  const type = FONTS[raw.subarray(0, 4).toString("hex")];
  if (!type) throw new CloudError("invalid", "Use a WOFF2, WOFF, TTF or OTF font.");
  return type;
}
