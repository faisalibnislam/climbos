// A picture somebody adds, opened and made small in their own browser: what a test shows never has to be larger than Claude sees it, and the original stays on their computer.
import { emptyFile } from "./empty-file";
export type Picture = { blob: Blob; width: number; height: number; /** A pale picture with holes in it got a dark ground, or nobody could see it. */ dark?: true };
export const CANT_OPEN = "This picture can’t be opened, so try another one.";
export async function jpeg(canvas: HTMLCanvasElement, wrong: string): Promise<Blob> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.88));
  if (!blob) throw new Error(wrong);
  return blob;
}
/** The colour behind a picture with holes in it: paper, or dark where what is on it is nearly white. */
export function groundOf(pixels: Uint8ClampedArray): "#ffffff" | "#24282b" {
  let clear = 0, seen = 0, light = 0;
  for (let i = 0; i < pixels.length; i += 4) { const a = pixels[i + 3]!; if (a < 128) { clear++; continue; } seen++; light += 0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!; }
  return seen && clear > (pixels.length / 4) * 0.05 && light / seen > 225 ? "#24282b" : "#ffffff";
}
/** Opens a picture and makes it a JPEG whose longest side is at most `side`. Refuses what can't be shown, in one sentence. A smaller one keeps its size. */
export async function readPicture(file: File, side: number): Promise<Picture> {
  if (/^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name)) throw new Error("This is a HEIC photo, so save it as a JPEG and add that.");
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("Use a PNG, JPEG, WebP or GIF picture.");
  const none = emptyFile(file);
  if (none) throw new Error(none);
  if (file.size > 25 * 1024 * 1024) throw new Error("This picture is over 25 MB, so save a smaller one.");
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(CANT_OPEN); });
  const by = Math.min(1, side / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement("canvas"), c = canvas.getContext("2d")!;
  canvas.width = Math.max(1, Math.round(bitmap.width * by)); canvas.height = Math.max(1, Math.round(bitmap.height * by));
  c.imageSmoothingQuality = "high";
  let ground = "#ffffff";
  if (file.type !== "image/jpeg") {
    const small = document.createElement("canvas"), s = small.getContext("2d", { willReadFrequently: true })!;
    small.width = Math.min(64, canvas.width); small.height = Math.min(64, canvas.height); s.drawImage(bitmap, 0, 0, small.width, small.height);
    ground = groundOf(s.getImageData(0, 0, small.width, small.height).data);
  }
  // A picture with holes in it gets paper behind it, not black.
  c.fillStyle = ground; c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { blob: await jpeg(canvas, CANT_OPEN), width: canvas.width, height: canvas.height, ...(ground === "#ffffff" ? {} : { dark: true as const }) };
}
