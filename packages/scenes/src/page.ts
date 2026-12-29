import { Itself, textBlocks, type Check, type Device, type Subject } from "@climbos/engine";
import { escape } from "./html.ts";
import { pictureSize } from "./picture.ts";
import { sheetHtml } from "./sheet.ts";
import { shell } from "./shell.ts";
import type { Scene, SceneFile } from "./index.ts";

const MAX_PAGES = 30;
// A page takes a full-page screenshot or a phone's largest photo, which are bigger than an email or a post may show.
export const PAGE_PICTURE = { side: 30_000, pixels: 64_000_000 };
// The most pixels all of a page's pictures have together: the test server has 4 GB, and every open page keeps its pictures there.
export const PAGE_PIXELS = 128_000_000;
/** The widths a page's pictures are drawn at when they don't fit at full size, tried in this order. The web server refuses only what doesn't fit at the last. */
export const PAGE_WIDTHS = [1920, 1440, 1200] as const;

const isPdf = (mime: string, name: string) => mime === "application/pdf" || /\.pdf$/i.test(name);
const isImage = (mime: string) => /^image\/(png|jpeg|webp|gif)$/.test(mime);
const pageNo = (f: SceneFile) => Number(/^page-(\d+)\.png$/.exec(f.name)?.[1]);

// Every scene's pictures have decoding="sync": WebKit otherwise paints a tall one after the page, and a screenshot taken first is blank there.
// A plain page: the title someone typed, pasted text drawn as a pasted proposal is, then each file in the order it was added.
/** The title a person typed. The form names a test by its file or its first line when nobody typed one, and readers would take that for a heading of the page's own. Nor does the name of an invitation or a fundraiser stand on it. */
const typedTitle = (subject: Subject) => (subject.type !== "page" || subject.fields.named === "no" ? "" : subject.title.trim());
export function pageScene(subject: Subject, files: SceneFile[], _device: Device): Scene {
  const { body, out } = drawn(subject, files), title = typedTitle(subject);
  return { html: shell(title || (subject.type === "page" ? "Page" : Itself(subject.type)), `${title && `<h1>${escape(title)}</h1>`}${body}`), files: out };
}
/** How much of a page test's files people could see, for the Checks tab and the report's writer, in the words a document has. */
export function pageChecks(subject: Subject, files: SceneFile[]): Check[] {
  const { pages, shown, lost } = drawn(subject, files), n = lost.length, named = [...lost.slice(0, 5), ...(n > 5 ? [`${n - 5} more`] : [])];
  const check = (id: string, title: string, bad: string | false, ok: string): Check => ({ id, area: "layout", title, result: bad ? "warning" : "pass", detail: bad || ok, examples: [], weight: 0 });
  return [
    check("cut", "How much was shown", shown.length < pages && `Only ${shown.at(-1) === shown.length && shown.length > 1 ? `the first ${shown.length}` : shown.length} of ${pages} pages ${shown.length === 1 ? "was" : "were"} shown.`, "All of it was shown."),
    check("pictures", "Pictures", n > 0 && `${n} ${n === 1 ? "file" : "files"} couldn’t be shown: ${new Intl.ListFormat("en-GB").format(named)}.`, "No picture was left out."),
  ];
}
/** The page's words and files, and what couldn't be shown: `shown` is which of its `pages` were, from 1, and `lost` the files that weren't. */
function drawn(subject: Subject, files: SceneFile[]): { body: string; out: Map<string, SceneFile>; pages: number; shown: number[]; lost: string[] } {
  const out = new Map<string, SceneFile>(), seen: number[] = [], lost: string[] = [], gone = (name: string, says: (name: string) => string) => { lost.push(name); return says(name); };
  let body = sheetHtml({ title: "", blocks: textBlocks(subject.text ?? "") }, () => "", "page", true);
  let shown = 0, pixels = 0, tooLarge = false;
  // Every PDF page counts towards the 30, drawn, late or not; pages past them are said together at the end.
  let counted = 0, firstOver = 0, lastOver = 0;
  for (const sf of subject.files) {
    if (isPdf(sf.mime, sf.name)) {
      const all = files.filter((f) => f.from === sf.name && pageNo(f) > 0).sort((a, b) => pageNo(a) - pageNo(b));
      const late = all.filter((f) => f.late);
      if (all.length === 0) { body += files.some((f) => f.late && f.name === sf.name && f.from === undefined) ? gone(sf.name, slow) : gone(sf.name, missing); continue; }
      for (const p of all) {
        counted++;
        if (p.late) continue;
        // A page with no picture was never drawn because it is past the most a test shows.
        if (counted > MAX_PAGES || p.bytes.length === 0) { firstOver ||= counted; lastOver = counted; continue; }
        shown++;
        seen.push(counted);
        const size = pictureSize(p.bytes, p.mime, PAGE_PICTURE);
        if (size) pixels += size.width * size.height;
        const path = `/f/page-${shown}.png`;
        out.set(path, p);
        body += `<img decoding="sync" src="${path}" alt="Page ${shown}">`;
      }
      // Pages the 180 seconds for drawing ran out for. Pages past the 30 shown are said below, all together.
      const first = late.length ? pageNo(late[0]!) : 0, last = late.length ? pageNo(late.at(-1)!) : 0;
      if (late.length === 1) body += `<div class="note">Page ${first} of ${escape(sf.name)} took too long to draw and isn't shown.</div>`;
      else if (late.length > 1) body += `<div class="note">Pages ${first} to ${last} of ${escape(sf.name)} took too long to draw and aren't shown.</div>`;
    } else if (isImage(sf.mime)) {
      const f = files.find((x) => x.name === sf.name && x.from === undefined);
      if (!f) { body += gone(sf.name, missing); continue; }
      if (f.late) { body += gone(sf.name, slow); continue; }
      // A file that is no picture, or is far too big, is never served.
      const size = pictureSize(f.bytes, f.mime, PAGE_PICTURE);
      if (!size) { body += gone(sf.name, refused); continue; }
      // Only the pictures that don't fit are left out, so a small one after them still shows. The reason is given once.
      if (pixels + size.width * size.height > PAGE_PIXELS) {
        body += gone(sf.name, refused);
        if (!tooLarge) body += `<div class="note">The pictures on this page are too large to show all of them.</div>`;
        tooLarge = true;
        continue;
      }
      pixels += size.width * size.height;
      // Pictures have a folder of their own, so one named page-1.png never takes a PDF page's place.
      const path = `/f/i/${encodeURIComponent(sf.name)}`;
      out.set(path, f);
      body += `<img decoding="sync" src="${escape(path)}" alt="${escape(sf.name)}">`;
    }
  }
  if (firstOver) body += `<div class="note">Pages ${firstOver} to ${lastOver} aren't shown.</div>`;
  return { body, out, pages: counted, shown: seen, lost };
}

const missing = (name: string) => `<div class="note">This file is missing: ${escape(name)}</div>`;
const refused = (name: string) => `<div class="note">Picture not shown: ${escape(name)}</div>`;
const slow = (name: string) => `<div class="note">This file took too long to open: ${escape(name)}</div>`;
