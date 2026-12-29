// A saved copy of a website: the one file it is kept in, and its pages as a visitor is served them. The Mac app's helper makes the file (apps/runner/src/keep.ts), and climbOS's servers and a Mac play it.
import { MOST_COPIED, MOST_COPY_BYTES, NOTHING_ONCE, pageFinder, type Device } from "@climbos/engine";
import { doc, pageFile } from "./doc.ts";
import { SCENE_URL, type Scene, type SceneFile } from "./index.ts";
import { PAGE_PICTURE } from "./page.ts";
import { pictureSize, shown } from "./picture.ts";

/** `path` is where a page asks for it: /f/3.webp. A page itself is /d/2 as a computer showed it, and /m/2 as a phone did. */
export type SavedFile = { path: string; mime: string; bytes: Uint8Array };
/** A page has its own address first, then those it was sent on from. `gone` holds the addresses that links lead to and that aren't in the copy: /gone/3 is the fourth. */
export type SavedCopy = { url: string; at: string; pages: { urls: string[]; title: string }[]; gone: string[]; files: SavedFile[] };
/** What stands after the # of a link that only a script answers: no part of a page has this name, so a press on it leads nowhere and moves nothing. A report may show it, so it names nobody. */
export const NOTHING = "#leads-nowhere";
/** What a copy may hold. A script isn't among them. */
export const SAVED_MIMES = ["text/html", "text/css", "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml", "font/woff2", "font/woff", "font/ttf", "font/otf"];

const HEAD = new TextEncoder().encode("climbOS copy 1\n"), PATH = /^\/(?:[dm]\/\d{1,2}|f\/[\w-]{1,40}\.[a-z0-9]{2,5})$/, MOST_FILES = 5000, MOST_GONE = 20_000, MOST_INDEX = 8_000_000;
type Index = Omit<SavedCopy, "files"> & { files: { path: string; mime: string; size: number }[] };

/** The file: a line that says what it is, the length of its list, the list, and then every file after another. */
export function packCopy({ files, ...rest }: SavedCopy): Uint8Array {
  const list = new TextEncoder().encode(JSON.stringify({ ...rest, files: files.map(({ path, mime, bytes }) => ({ path, mime, size: bytes.length })) } satisfies Index));
  const out = new Uint8Array(HEAD.length + 4 + list.length + files.reduce((n, f) => n + f.bytes.length, 0));
  out.set(HEAD); new DataView(out.buffer).setUint32(HEAD.length, list.length); out.set(list, HEAD.length + 4);
  let at = HEAD.length + 4 + list.length;
  for (const f of files) { out.set(f.bytes, at); at += f.bytes.length; }
  return out;
}

const bad = () => new Error("The saved copy couldn’t be read. Save the website again, then start a new test.");
const web = (url: unknown): url is string => typeof url === "string" && url.length <= 4000 && /^https?:\/\//.test(url) && URL.canParse(url);
const ANY = { side: Infinity, pixels: Infinity };
/** Whether a file may be served: a picture has to be one, of a size a page may show, whatever type it claims. A browser draws a picture by its bytes, except one that is called a drawing. */
const fit = (f: SavedFile) => f.mime === "image/svg+xml" || (/^image\//.test(f.mime) || pictureSize(f.bytes, f.mime, ANY) !== null ? shown(f, PAGE_PICTURE) : true);
/** Reads one, without the pictures that no page may show. Whoever may start a test may have made it, so nothing in it is taken for granted. */
export function readCopy(bytes: Uint8Array): SavedCopy {
  if (bytes.length < HEAD.length + 4 || !HEAD.every((x, n) => bytes[n] === x)) throw bad();
  const long = new DataView(bytes.buffer, bytes.byteOffset).getUint32(HEAD.length), from = HEAD.length + 4;
  if (long > MOST_INDEX || from + long > bytes.length || bytes.length > MOST_COPY_BYTES + MOST_INDEX) throw bad();
  let i: Index;
  try { i = JSON.parse(new TextDecoder().decode(bytes.subarray(from, from + long))) as Index; } catch { throw bad(); }
  const fine = i && web(i.url) && typeof i.at === "string" && !Number.isNaN(Date.parse(i.at)) && Array.isArray(i.pages) && i.pages.length > 0 && i.pages.length <= MOST_COPIED && i.pages.every((p) => Array.isArray(p?.urls) && p.urls.length > 0 && p.urls.length <= 50 && p.urls.every(web) && typeof p.title === "string")
    && Array.isArray(i.gone) && i.gone.length <= MOST_GONE && i.gone.every(web) && Array.isArray(i.files) && i.files.length <= MOST_FILES && i.files.every((f) => PATH.test(String(f?.path)) && SAVED_MIMES.includes(f.mime) && Number.isSafeInteger(f.size) && f.size >= 0 && /^\/[dm]\//.test(f.path) === (f.mime === "text/html"));
  if (!fine || from + long + i.files.reduce((n, f) => n + f.size, 0) !== bytes.length) throw bad();
  let at = from + long;
  const files = i.files.map(({ path, mime, size }): SavedFile => ({ path, mime, bytes: bytes.subarray(at, (at += size)) })), paths = new Set(files.map((f) => f.path));
  if (paths.size !== files.length || i.pages.some((_, n) => !paths.has(`/d/${n}`) || !paths.has(`/m/${n}`))) throw bad();
  return { url: i.url, at: i.at, pages: i.pages.map((p) => ({ urls: p.urls, title: p.title.slice(0, 300) })), gone: i.gone, files: files.filter(fit) };
}
/** The files a page or a style names, read once from end to end. */
export const namedIn = (words: string): Set<string> => new Set(words.match(/\/f\/[\w-]{1,40}\.[a-z0-9]{2,5}/g));

/** Said on a page of climbOS's own where a link leads to one that wasn't saved. */
const NONE = pageFile(doc("Not in the saved copy", "", `<main class="done"><h1 style="font-size:22px;margin:0 0 12px">This page isn’t in the saved copy</h1><p>The website has it. The copy that is tested doesn’t.</p><a class="btn" href="/">Go to the first page</a></main>`));

/** The copy as somebody on this kind of screen goes through it. Its first page is the one it was made from. */
export function copyScene(copy: SavedCopy, device: Device): Scene {
  const own = device === "phone" ? "/m/" : "/d/", files = new Map<string, SceneFile>(), find = pageFinder(copy.pages.map((p) => p.urls)), at = (n: number) => (n === 0 ? SCENE_URL : `${SCENE_URL}p/${n}`);
  for (const f of copy.files) {
    if (f.path.startsWith(own)) files.set(`/p/${f.path.slice(own.length)}`, { name: "page.html", mime: "text/html; charset=utf-8", bytes: f.bytes });
    else if (f.path.startsWith("/f/")) files.set(f.path, { name: f.path.slice(3), mime: f.mime === "text/css" ? "text/css; charset=utf-8" : f.mime, bytes: f.bytes });
  }
  return {
    html: new TextDecoder().decode(files.get("/p/0")!.bytes), files,
    copy: {
      none: NONE,
      to: (url) => { const n = find(url); return n === null ? null : at(n); },
      at: (href) => {
        const u = new URL(href), [, kind, n] = /^\/(p|gone)\/(\d+)$/.exec(u.pathname) ?? [], hash = u.hash === NOTHING || u.hash === NOTHING_ONCE ? "" : u.hash;
        const page = u.pathname === "/" ? copy.pages[0] : kind === "p" ? copy.pages[Number(n)] : undefined;
        return page ? { url: page.urls[0]!.split("#")[0]! + (hash || (/#!?\/.*$/.exec(page.urls[0]!)?.[0] ?? "")) } : { url: (kind === "gone" && copy.gone[Number(n)]) || copy.url, absent: true };
      },
    },
  };
}
