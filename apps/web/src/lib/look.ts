// A look at a file before it uploads: how long a video is and how large a picture is, so one that can't be used is refused before anyone waits for it.
// The server reads the file again when the test starts; this only saves the wait.
import { isPicture, isVideo, KINDS, MOST_VIDEO_SECONDS, type SubjectType } from "@climbos/engine";
import { pictureSize } from "@climbos/scenes/picture";
import { cut } from "@climbos/cloud/cut";
import { EMAILS, mimeOf } from "@climbos/cloud/uploads";
import { MOST_NAMED, noSubject } from "./more-words";
import { readEml } from "./read-eml";
import { videoLength } from "./video-length";

export type Seen = { /** Why it can't be used. */ refused?: string; /** A picture's width and height. */ pixels?: [number, number]; /** Something to know about it, though it may work. */ note?: string; /** An email’s subject line and the address it is from. */ subject?: string; from?: string };
/** The largest picture each kind of scene shows. The server refuses anything larger, in the same words. */
const SCENE = { side: 8000, pixels: 40_000_000 }, PAGE = { side: 30_000, pixels: 64_000_000 };
/** Most pictures give their size this early; a photo with a long description needs the rest. */
const START = 256 * 1024;
const ANY = { side: Infinity, pixels: Infinity };

export const HEIC = (name: string) => `${name} is a HEIC photo, which can’t be shown. Save it as a JPEG and add that.`;
/** Whether the bytes are a HEIC or HEIF photo, whatever its name says. */
const isHeic = (b: Uint8Array) => /^ftyp(hei[cfmsx]|hev[cmsx]|mif1|msf1)/.test(String.fromCharCode(...b.subarray(4, 12)));
const clock = (seconds: number) => { const all = Math.round(seconds); return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, "0")}`; };

/** Whether files of this type are looked at before they upload. */
export const looks = (type: SubjectType, mime: string) => (KINDS[type]?.scene !== undefined && (isVideo(mime) || isPicture(mime))) || ((type === "page" || type === "fundraiser" || type === "invitation") && isPicture(mime)) || (type === "sequence" && EMAILS.includes(mime));
/** Reads an email of a sequence for its subject line and sender. One that can’t be read here is left to the server, which says so. */
async function lookEmail(file: File, html: boolean): Promise<Seen> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Loaded only when an email is added, and without the cleaning code the server uses.
    if (html) { const { decodeHtml } = await import("@climbos/email/read"), { titleOf } = await import("@climbos/email/html"); return { subject: cut(titleOf(decodeHtml(bytes)).replace(/\s+/g, " ").trim(), MOST_NAMED), from: "" }; }
    const e = await readEml(bytes);
    return e.subject.trim() ? { subject: e.subject.trim(), from: e.fromAddress.trim() } : { refused: noSubject(cut(file.name, 60), false) };
  } catch { return {}; }
}
export async function look(file: File, type: SubjectType): Promise<Seen> {
  if (type === "sequence") return await lookEmail(file, mimeOf(file.name, file.type) === "text/html");
  if (isVideo(mimeOf(file.name, file.type))) {
    const seconds = await videoLength(file);
    if (seconds === null) return { note: "Its length couldn’t be read here. If the test won’t start, export it again as an MP4 from a video app." };
    // Half a second over is let through, as on the server: many apps round a one-minute video up.
    return seconds > MOST_VIDEO_SECONDS + 0.5 ? { refused: `${file.name} is ${clock(seconds)} long. A video can be ${MOST_VIDEO_SECONDS} seconds at most.` } : {};
  }
  try {
    let bytes = new Uint8Array(await file.slice(0, START).arrayBuffer());
    if (isHeic(bytes)) return { refused: HEIC(file.name) };
    let size = pictureSize(bytes, "", ANY);
    if (!size && file.size > START) { bytes = new Uint8Array(await file.arrayBuffer()); size = pictureSize(bytes, "", ANY); }
    const page = type === "page";
    if (!size) return { refused: `${file.name} isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF${page ? "" : " of up to 8,000 pixels a side"}.` };
    const { width, height } = size, most = page ? PAGE : SCENE, million = (n: number) => Math.round(n / 1_000_000);
    if (width > most.side || height > most.side) return { refused: page ? `${file.name} is too large to show. A picture on a page can be 30,000 pixels a side at most.` : `${file.name} is ${width.toLocaleString("en-US")} × ${height.toLocaleString("en-US")} pixels. A picture can be 8,000 pixels a side at most.` };
    if (width * height > most.pixels) return { refused: page ? `${file.name} is too large to show. A picture on a page can be 64 million pixels at most.` : `${file.name} is ${Math.max(41, million(width * height))} million pixels. A picture can be 40 million at most.` };
    return { pixels: [width, height] };
  } catch { return {}; } // A file the browser can't read fails while uploading, and says so there.
}
