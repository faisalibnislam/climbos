// Tests of something other than a website: the subject drawn as a page on a private host, which the visitor engine browses as it would a site.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { adShown, cutText, isPicture, isVideo, KINDS, kindOf, MOST_SCREENS, readBanner, type Auditor, type Check, type Device, type Kind, type Setup, type Subject, type SubjectFile } from "@climbos/engine";
import { contentChecks, emailOf, type Email } from "@climbos/email";
import { authChecks, type Dns } from "@climbos/email/node";
import { scene as draw, SCENE_URL, pictureSize, type Scene, type SceneFile } from "@climbos/scenes";
import { webkit, type Browser as Engine, type Route } from "playwright";
import { CloudBrowser } from "./browser.ts";
import type { Proxy } from "./net.ts";
import { shrunk, whole } from "./shrink.ts";
import { UNREAD_VIDEO, videoFrames } from "./video.ts";
import { TimeUp, within } from "./within.ts";

/** Where every subject test starts. */
export { SCENE_URL };
/** The most PDF pages a test shows, across all its files. The scene says how many more there were. */
const MOST_PAGES = 30;
/** Getting and drawing the files never takes longer than this in all. */
const FILES_SECONDS = 180;
/** The most characters of the page's text the report's checks keep: the website audit's own limit, said here too since pasted text can be long. */
const AUDIT_TEXT = 6000;

const isPdf = (f: SubjectFile) => f.mime === "application/pdf" || /\.pdf$/i.test(f.name);

/** A scene asks nothing of the network, so its browser needs no proxy. */
const sealed: Proxy = { url: "", refused: new Set(), check: async () => {}, close: async () => {} };

/**
 * Checks a subject without Claude: the scene's text, the kind's free checks, and a picture on desktop and phone.
 * An inbox scene is read on its email's own page, and an email also gets the email checks: its content, and with `dns` how its sender is set up.
 */
export const subjectAuditor = (engine: Engine, scene: Scene | ((device: Device) => Scene), kind: Kind, subject: Subject, o: { dns?: Dns } = {}): Auditor => async (setup, progress, signal) => {
  if (setup.url !== SCENE_URL) throw new Error(`This ${kind.noun} couldn’t be opened. Start a new test.`);
  const of = (device: Device) => (typeof scene === "function" ? scene(device) : scene);
  const { read, message, email } = of("desktop"), at = read ? new URL(read, SCENE_URL).href : setup.url;
  // The DNS lookups take their time (15 seconds at most), so they go on while the browsers work.
  const sending = email && o.dns && isEmail(subject.type) ? authChecks(email, { dns: o.dns, type: subject.type }) : Promise.resolve([]);
  sending.catch(() => {});
  const desktop = await CloudBrowser.open(engine, "desktop", "none", sealed, signal, null, "en-US", of("desktop"));
  const phone = await CloudBrowser.open(engine, "phone", "none", sealed, signal, null, "en-US", of("phone"));
  try {
    progress(`Opening the ${kind.noun}`);
    const loadSeconds = await desktop.open(at), homeDesktop = (await desktop.picture()).jpeg, { title } = await desktop.state();
    // In an inbox, only the email itself: its header and the message box, not the mail app around it.
    const words = message ? ((await desktop.run<string>(MESSAGE_TEXT, { parts: message })) ?? "") : await desktop.text();
    await phone.open(at);
    const homePhone = (await phone.picture()).jpeg;
    signal.throwIfAborted();
    const checks = [...kind.checks(subject), ...(email ? await emailChecks(email, subject, sending) : [])];
    signal.throwIfAborted();
    return { audit: { pages: [{ url: at, title, text: words.slice(0, AUDIT_TEXT), loadSeconds }], checks }, homeDesktop, homePhone };
  } finally { await Promise.allSettled([desktop.close(), phone.close()]); }
};

/** The text of the parts of the page a scene names. */
const MESSAGE_TEXT = "return [...document.querySelectorAll(parts)].map((e) => e.innerText.trim()).filter(Boolean).join('\\n\\n');";
const isEmail = (type: Subject["type"]): type is "newsletter" | "coldEmail" => type === "newsletter" || type === "coldEmail";
/** The email's own checks. The brand is the website the test named, kept by the server when it started. */
async function emailChecks(email: Email, subject: Subject, sending: Promise<Check[]>): Promise<Check[]> {
  if (!isEmail(subject.type)) return [];
  return [...contentChecks(email, { type: subject.type, brand: subject.fields.brand ?? "" }), ...(await sending.catch(() => []))];
}

/**
 * Gets the files the subject's scene shows and turns each PDF into page pictures. A file the cloud can't hand out or a PDF that can't be read
 * is left out: the scene then shows it as missing and the test goes on. A file or page the time ran out for is kept as late, with no bytes,
 * so the scene says it took too long. Stopping the test stops this too.
 * A post's video becomes its still frames. In a feed, an article, a profile or a prototype every file is what is being tested, so one that can't be
 * shown throws, and the test stops before anyone is paid for: people would be judged on something nobody saw.
 */
export async function subjectFiles(subject: Subject, get: (asset: string, signal: AbortSignal) => Promise<Uint8Array | null>, o: { engine?: Engine; signal?: AbortSignal; until?: number } = {}): Promise<SceneFile[]> {
  let until = o.until ?? Date.now() + FILES_SECONDS * 1000;
  const out: SceneFile[] = [], kind = KINDS[subject.type], shows = kind?.shows ?? (() => false);
  // A post shows one video, its first.
  const video = subject.files.find((f) => isVideo(f.mime));
  // Large photos are made smaller, which nobody can see. A banner keeps its exact size, an email its own files, and a picture the scene would refuse stays refused.
  const smaller = (bytes: Uint8Array, f: SubjectFile) => isPicture(f.mime) && (subject.type === "page" || (kind?.scene !== undefined && kind.scene !== "article" && pictureSize(bytes, f.mime) !== null));
  let left = MOST_PAGES;
  for (const f of subject.files.filter((f) => shows(f.mime))) {
    o.signal?.throwIfAborted();
    const time = until - Date.now(), late = { name: f.name, mime: f.mime, bytes: new Uint8Array(0), late: true };
    if (isVideo(f.mime)) {
      if (f !== video) continue;
      const bytes = time > 0 ? await get(f.asset, AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(time)])) : null;
      o.signal?.throwIfAborted();
      if (!bytes) throw new Error(UNREAD_VIDEO);
      const read = await videoFrames(bytes, { signal: o.signal, until });
      until += read.waited;
      read.frames.forEach(({ at, jpeg }, i) => out.push({ name: `frame-${i + 1}.jpg`, mime: "image/jpeg", bytes: jpeg, from: f.name, at }));
      if (read.late) out.push({ name: "frame-late.jpg", mime: "image/jpeg", bytes: new Uint8Array(0), from: f.name, late: true });
      continue;
    }
    if (time <= 0) { out.push(late); continue; }
    const bytes = await get(f.asset, AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(time)]));
    o.signal?.throwIfAborted();
    if (!bytes) { if (Date.now() >= until) out.push(late); continue; }
    if (!isPdf(f)) {
      const small = smaller(bytes, f) ? await shrunk(bytes, { signal: o.signal }) : bytes;
      // One that was made smaller has been read to its end already. One the scene would refuse has its own words.
      if ((kind?.scene || subject.type === "page") && small === bytes && isPicture(f.mime) && pictureSize(bytes, "", PAGE_PICTURE) !== null && !(await whole(bytes, o.signal))) throw new Error(unreadPicture(f.name));
      o.signal?.throwIfAborted();
      out.push({ name: f.name, mime: f.mime, bytes: small });
      continue;
    }
    const read = await pdfPages(bytes, left, o.engine, { signal: o.signal, until }).catch((e: unknown) => { if (o.signal?.aborted) throw e; return null; });
    if (!read) { if (Date.now() >= until) out.push(late); continue; }
    const drawn = read.pages.length, room = left, cut = drawn < Math.min(read.total, room);
    left -= drawn;
    // Pages past the most are counted with no picture, so the scene can say they aren't shown.
    // When the time ran out first, the pages it would have drawn are marked late instead.
    for (let n = 1; n <= read.total; n++) out.push({ name: `page-${n}.png`, mime: "image/png", bytes: read.pages[n - 1] ?? new Uint8Array(0), from: f.name, ...(cut && n > drawn && n <= room ? { late: true } : {}) });
  }
  if (kind?.scene) allShown(subject, out);
  return subject.type === "page" ? await fitted(subject, out, o.signal) : out;
}

/** The largest picture a page shows, and the most pixels all of its pictures have together. page.ts leaves out what is past them, and a test that started must never get that far. */
const PAGE_PICTURE = { side: 30_000, pixels: 64_000_000 }, PAGE_PIXELS = 128_000_000;
/** How wide a page's pictures become when they don't fit at 2,560 pixels, until they do. The last is a little under the page's own width, for long phone screenshots. */
const NARROWER = [1920, 1440, 1200];
export const TOO_MUCH_PAGE = "The pictures on this page are too large to show together. Start a new test with fewer or shorter pictures.";
/** A page's files with its pictures small enough to all be shown. Throws when they can't be, before anyone is paid for. */
async function fitted(subject: Subject, files: SceneFile[], signal?: AbortSignal): Promise<SceneFile[]> {
  const isOwn = (f: SceneFile) => f.from === undefined && isPicture(f.mime) && !f.late, wanted = new Set(subject.files.map((f) => f.name));
  const pixels = (list: SceneFile[]) => list.reduce((sum, f) => { const s = f.from !== undefined || wanted.has(f.name) ? pictureSize(f.bytes, f.mime, PAGE_PICTURE) : null; return sum + (s ? s.width * s.height : 0); }, 0);
  // Pages of a PDF are always shown, so without a picture there is nothing to leave out.
  if (!files.some(isOwn) || pixels(files) <= PAGE_PIXELS) return files;
  for (const widest of NARROWER) {
    const small: SceneFile[] = [];
    for (const f of files) small.push(isOwn(f) ? { ...f, bytes: await shrunk(f.bytes, { widest, signal }) } : f);
    if (pixels(small) <= PAGE_PIXELS) return small;
  }
  throw new Error(TOO_MUCH_PAGE);
}

/** Said when a picture, a banner or a PDF of screens under test can't be shown: it is missing, came too late, is empty, is damaged or isn't what it claims to be. */
export const unreadPicture = (name: string) => `The picture “${cutText(name, 60)}” couldn’t be shown. Start a new test with it saved as a PNG or JPEG.`;
export const wrongSize = (name: string) => `The banner “${cutText(name, 60)}” isn’t the size this test was started with. Upload it again and start a new test.`;
export const unreadScreens = (name: string) => `Some screens in “${cutText(name, 60)}” couldn’t be shown. Start a new test with the screens saved as pictures.`;
export const TOO_MANY_SCREENS = `A prototype can have ${MOST_SCREENS} screens at most. Start a new test with fewer.`;
/** Throws unless every picture and screen under test can be shown. A video has already become its frames, or thrown. */
function allShown(subject: Subject, files: SceneFile[]): void {
  const banners = subject.type === "banner" ? readBanner(subject).banners : [];
  let screens = 0;
  for (const f of subject.files.filter((f) => !isVideo(f.mime))) {
    if (isPdf(f)) {
      const pages = files.filter((x) => x.from === f.name);
      if (!pages.length || pages.some((p, i) => p.late || (i < MOST_PAGES && !p.bytes.length && screens + i < MOST_SCREENS))) throw new Error(unreadScreens(f.name));
      screens += pages.length;
      continue;
    }
    const sizes = files.flatMap((x) => (x.name === f.name && x.from === undefined && !x.late && pictureSize(x.bytes, x.mime)) || []);
    if (!isPicture(f.mime) || !sizes.length) throw new Error(unreadPicture(f.name));
    screens++;
    const expected = banners.find((b) => b.file === f)?.size;
    if (banners.length && !sizes.some((s) => s.width === expected?.[0] && s.height === expected[1])) throw new Error(wrongSize(f.name));
  }
  if (KINDS[subject.type]?.scene === "screens" && screens > MOST_SCREENS) throw new Error(TOO_MANY_SCREENS);
}

/** Said when an email test's email can't be read: its file is missing, came too late, or isn't an email. */
export const UNREAD_EMAIL = "The email couldn’t be read. Start a new test.";
const EMAIL_FILE = /\.(?:eml|html?|txt)$/i;
/** The email under test, from its file or else its pasted text. A file that didn't arrive never plays as a blank email. */
export async function emailFrom(subject: Subject, files: SceneFile[]): Promise<Email> {
  const arrived = (name: string) => files.some((f) => f.name === name && f.from === undefined && !f.late && f.bytes.length > 0);
  if (subject.files.some((f) => f.source === undefined && EMAIL_FILE.test(f.name) && !arrived(f.name))) throw new Error(UNREAD_EMAIL);
  try { return await emailOf(subject, files.filter((f) => !f.late)); } catch { throw new Error(UNREAD_EMAIL); }
}

/**
 * The scene for each device, drawn once. An email test passes the email read from its file. A kind that shows each reader their own version
 * has one scene per reader too, worked out from the setup as the report does, so a test taken over by another runner shows everyone the same page.
 */
export function scenes(setup: Setup, files: SceneFile[], email?: Email): (device: Device, reader?: string) => Scene {
  const subject = setup.subject!, rotates = kindOf(setup).rotates, drawn = new Map<string, Scene>();
  return (device, reader) => {
    const own = rotates ? reader : undefined, key = own === undefined ? device : `${device} ${own}`;
    let s = drawn.get(key);
    if (!s) drawn.set(key, (s = draw(subject, files, device, email, own === undefined ? undefined : adShown(setup, own, device))));
    return s;
  };
}

// PDF pages, drawn by pdf.js inside WebKit. That needs nothing native besides the browser the runner already has, on a Mac and on Linux,
// and keeps the reading of an uploaded file out of the runner's own process.

const PDF_HOST = "pdf.climbos.invalid", WIDTH = 1280, TALLEST = 8 * WIDTH;
const PAGE_SECONDS = 30, OPEN_SECONDS = 60;
/** Where pdf.js is, found on first use: a helper packed without it can still play every test but one with a PDF. */
let pdfjsFolder: string | undefined;
const pdfjs = () => (pdfjsFolder ??= path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")));
/** The parts of pdf.js the page may load. */
const SHARED = ["build/", "cmaps/", "standard_fonts/", "wasm/", "iccs/"];
const types: Record<string, string> = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };

async function servePdf(route: Route, pdf: Uint8Array, folder: string) {
  const url = new URL(route.request().url());
  if (url.hostname !== PDF_HOST) return await route.abort("blockedbyclient");
  if (url.pathname === "/") return await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>PDF</title>" });
  if (url.pathname === "/file.pdf") return await route.fulfill({ contentType: "application/pdf", body: Buffer.from(pdf) });
  let wanted = "";
  try { wanted = path.posix.normalize(decodeURIComponent(url.pathname)).replace(/^\/pdfjs\//, ""); } catch { /* not a file of ours */ }
  if (!url.pathname.startsWith("/pdfjs/") || wanted.includes("..") || !SHARED.some((d) => wanted.startsWith(d))) return await route.fulfill({ status: 404, body: "" });
  const body = await readFile(path.join(folder, wanted)).catch(() => null);
  return body ? await route.fulfill({ contentType: types[path.extname(wanted)] ?? "application/octet-stream", body }) : await route.fulfill({ status: 404, body: "" });
}

// Scripts for the page, kept as text: they run in WebKit, not here.
const OPEN = `(async () => {
  const lib = await import("/pdfjs/build/pdf.mjs");
  lib.GlobalWorkerOptions.workerSrc = "/pdfjs/build/pdf.worker.mjs";
  window.doc = await lib.getDocument({ url: "/file.pdf", cMapUrl: "/pdfjs/cmaps/", standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", iccUrl: "/pdfjs/iccs/", enableXfa: false, isEvalSupported: false }).promise;
  return window.doc.numPages;
})()`;
const DRAW = `async (n, width, tallest) => {
  const page = await window.doc.getPage(n), plain = page.getViewport({ scale: 1 });
  const view = page.getViewport({ scale: Math.min(width / plain.width, tallest / plain.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(view.width); canvas.height = Math.round(view.height);
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#fff"; pen.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: pen, viewport: view }).promise;
  page.cleanup();
  return canvas.toDataURL("image/png");
}`;
/**
 * Draws a PDF's first `most` pages as PNGs 1280 pixels wide (narrower only for a very tall page), and counts all its pages.
 * Pages not drawn by `until` are left undrawn. Throws for a file that isn't a readable PDF, or when `signal` stops it.
 */
export async function pdfPages(pdf: Uint8Array, most = MOST_PAGES, engine?: Engine, o: { signal?: AbortSignal; until?: number } = {}): Promise<{ pages: Uint8Array[]; total: number }> {
  o.signal?.throwIfAborted();
  const folder = pdfjs();
  const own = engine ? null : await webkit.launch(), browser = engine ?? own!;
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 800 }, acceptDownloads: false, serviceWorkers: "block" });
  try {
    await context.route("**/*", (route) => servePdf(route, pdf, folder));
    await context.routeWebSocket(/.*/, (ws) => void ws.close());
    const tab = await context.newPage();
    await tab.goto(`https://${PDF_HOST}/`);
    const left = () => ((o.until ?? Infinity) - Date.now()) / 1000;
    // Counting the pages is quick, so it gets a few seconds even when the time is up.
    const total = await within(Math.min(OPEN_SECONDS, Math.max(5, left())), tab.evaluate<number>(OPEN), o.signal);
    const pages: Uint8Array[] = [];
    for (let n = 1; n <= Math.min(total, most) && left() > 0; n++) {
      const data = await within(Math.min(PAGE_SECONDS, left()), tab.evaluate<string>(`(${DRAW})(${n}, ${WIDTH}, ${TALLEST})`), o.signal).catch((e: unknown) => { if (e instanceof TimeUp) return null; throw e; });
      if (data === null) break;
      pages.push(new Uint8Array(Buffer.from(data.slice(data.indexOf(",") + 1), "base64")));
    }
    return { pages, total };
  } finally { await context.close().catch(() => {}); await own?.close().catch(() => {}); }
}
