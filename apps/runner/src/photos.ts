// Lends the made-up feed its photographs. They sit in packages/scenes/photos here and in the image, and beside the script in the Mac app's packed helper.
import { existsSync, readFileSync } from "node:fs";
import { lendPhotos } from "@climbos/scenes";

const folder = ["./photos/", "../../../packages/scenes/photos/"].map((at) => new URL(at, import.meta.url)).find((at) => existsSync(at));

/** One photograph by name, or null when it isn't there: the feed then shows its drawing. */
export function photoFile(name: string): Uint8Array | null {
  const file = folder && /^[a-z-]+$/.test(name) ? new URL(`${name}.jpg`, folder) : null;
  return file && existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
}
lendPhotos(photoFile);
