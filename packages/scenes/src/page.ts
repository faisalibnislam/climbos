import type { Device, Subject } from "@climbos/engine";
import { escape } from "./html.ts";
import { pictureSize } from "./picture.ts";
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
// A plain page: the title, pasted text as paragraphs, then each file in the order it was added.
export function pageScene(subject: Subject, files: SceneFile[], _device: Device): Scene {
  const out = new Map<string, SceneFile>();
  const title = subject.title.trim() || "Untitled page";
  let body = `<h1>${escape(title)}</h1>`;
  const text = subject.text?.trim();
  if (text) body += text.split(/\n\s*\n/).map((p) => `<p>${escape(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
  let shown = 0, pixels = 0, tooLarge = false;
  // Every PDF page counts towards the 30, drawn, late or not; pages past them are said together at the end.
  let counted = 0, firstOver = 0, lastOver = 0;
  for (const sf of subject.files) {
    if (isPdf(sf.mime, sf.name)) {
      const all = files.filter((f) => f.from === sf.name && pageNo(f) > 0).sort((a, b) => pageNo(a) - pageNo(b));
      const late = all.filter((f) => f.late);
      if (all.length === 0) { body += files.some((f) => f.late && f.name === sf.name && f.from === undefined) ? slow(sf.name) : missing(sf.name); continue; }
      for (const p of all) {
        counted++;
        if (p.late) continue;
        // A page with no picture was never drawn because it is past the most a test shows.
        if (counted > MAX_PAGES || p.bytes.length === 0) { firstOver ||= counted; lastOver = counted; continue; }
        shown++;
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
      if (!f) { body += missing(sf.name); continue; }
      if (f.late) { body += slow(sf.name); continue; }
      // A file that is no picture, or is far too big, is never served.
      const size = pictureSize(f.bytes, f.mime, PAGE_PICTURE);
      if (!size) { body += refused(sf.name); continue; }
      // Only the pictures that don't fit are left out, so a small one after them still shows. The reason is given once.
      if (pixels + size.width * size.height > PAGE_PIXELS) {
        body += refused(sf.name);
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
  return { html: shell(title, body), files: out };
}

const missing = (name: string) => `<div class="note">This file is missing: ${escape(name)}</div>`;
const refused = (name: string) => `<div class="note">Picture not shown: ${escape(name)}</div>`;
const slow = (name: string) => `<div class="note">This file took too long to open: ${escape(name)}</div>`;
