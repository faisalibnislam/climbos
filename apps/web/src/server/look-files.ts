// The files of a team's own look, checked before they are stored. A picture is drawn again from its pixels, so nothing else in the file is kept. A font is kept as it is, and only ever shown to people as a font.
import sharp from "sharp";
import type { Picture } from "@climbos/engine/brand";
import { CloudError } from "./cloud";

const MOST_PICTURE = 3_000_000, MOST_FONT = 1_000_000, LONGEST = 1200, ICON = 128;
const limits = { limitInputPixels: 40_000_000 };

/** Any picture as a PNG: a browser icon in a square, the rest at most 1200 pixels long. */
export async function drawPicture(raw: Buffer, picture: Picture): Promise<Buffer> {
  if (raw.length > MOST_PICTURE) throw new CloudError("invalid", "Use a picture under 3 MB.");
  try {
    // A packed drawing could unpack to anything, so only one that can be read as it is counts.
    if (raw[0] === 0x1f && raw[1] === 0x8b) throw new Error("format");
    const { format, width, height } = await sharp(raw, { limitInputPixels: false }).metadata();
    if (!["png", "jpeg", "webp", "svg"].includes(format)) throw new Error("format");
    // A drawing has no pixels of its own, so it is drawn at the size that is kept, whatever size it says it is. It is given as bytes without an address, so the drawing program runs no script and opens no file and no other address.
    const image = format === "svg" ? sharp(raw, { ...limits, density: Math.min(100_000, Math.max(1, (72 * LONGEST) / Math.max(width, height))) }) : sharp(raw, limits);
    const sized = picture === "icon" ? image.rotate().resize({ width: ICON, height: ICON, fit: "contain", background: "#00000000" }) : image.rotate().resize({ width: LONGEST, height: LONGEST, fit: "inside", withoutEnlargement: true });
    return await sized.timeout({ seconds: 20 }).png({ compressionLevel: 9 }).toBuffer();
  } catch { throw new CloudError("invalid", "Use a PNG, JPEG, WebP or SVG picture of at most 40 megapixels."); }
}

const FONTS: Record<string, string> = { "774f4632": "font/woff2", "774f4646": "font/woff", "00010000": "font/ttf", "4f54544f": "font/otf" };
/** The type of a font, by its first bytes. */
export function readFont(raw: Buffer): string {
  if (raw.length > MOST_FONT) throw new CloudError("invalid", "Use a font under 1 MB.");
  const type = FONTS[raw.subarray(0, 4).toString("hex")];
  if (!type) throw new CloudError("invalid", "Use a WOFF2, WOFF, TTF or OTF font.");
  return type;
}
