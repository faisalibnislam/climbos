import type { Device, Subject } from "@climbos/engine";
import { escape } from "./html.ts";
import { shell } from "./shell.ts";
import type { Scene, SceneFile } from "./index.ts";

const MAX_PAGES = 30;

const isPdf = (mime: string, name: string) => mime === "application/pdf" || /\.pdf$/i.test(name);
const isImage = (mime: string) => /^image\/(png|jpeg|webp|gif)$/.test(mime);
const pageNo = (f: SceneFile) => Number(/^page-(\d+)\.png$/.exec(f.name)?.[1]);

// A plain page: the title, pasted text as paragraphs, then each file in the order it was added.
export function pageScene(subject: Subject, files: SceneFile[], _device: Device): Scene {
  const out = new Map<string, SceneFile>();
  const title = subject.title.trim() || "Untitled page";
  let body = `<h1>${escape(title)}</h1>`;
  const text = subject.text?.trim();
  if (text) body += text.split(/\n\s*\n/).map((p) => `<p>${escape(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
  let shown = 0;
  let total = 0;
  for (const sf of subject.files) {
    if (isPdf(sf.mime, sf.name)) {
      const pages = files.filter((f) => f.from === sf.name && pageNo(f) > 0).sort((a, b) => pageNo(a) - pageNo(b));
      if (pages.length === 0) { body += missing(sf.name); continue; }
      for (const p of pages) {
        total++;
        if (shown >= MAX_PAGES) continue;
        shown++;
        const path = `/f/page-${shown}.png`;
        out.set(path, p);
        body += `<img src="${path}" alt="Page ${shown}">`;
      }
    } else if (isImage(sf.mime)) {
      const f = files.find((x) => x.name === sf.name && x.from === undefined);
      if (!f) { body += missing(sf.name); continue; }
      const path = `/f/${encodeURIComponent(sf.name)}`;
      out.set(path, f);
      body += `<img src="${escape(path)}" alt="${escape(sf.name)}">`;
    }
  }
  if (total > shown) body += `<div class="note">Pages ${shown + 1} to ${total} aren't shown.</div>`;
  return { html: shell(title, body), files: out };
}

const missing = (name: string) => `<div class="note">This file is missing: ${escape(name)}</div>`;
