import type { Device, Subject } from "@climbos/engine";
import { escape } from "./html.ts";
import { shell } from "./shell.ts";
import type { Scene, SceneFile } from "./index.ts";

const MAX_PAGES = 30;

// A plain page: the title, pasted text as paragraphs, then the page images in order.
export function pageScene(subject: Subject, files: SceneFile[], _device: Device): Scene {
  const out = new Map<string, SceneFile>();
  const pages = files
    .map((f) => ({ f, n: Number(/^page-(\d+)\.png$/.exec(f.name)?.[1]) }))
    .filter((p) => Number.isInteger(p.n) && p.n > 0)
    .sort((a, b) => a.n - b.n);
  const names = new Set(files.map((f) => f.name));
  let body = `<h1>${escape(subject.title)}</h1>`;
  const text = subject.text?.trim();
  if (text) body += text.split(/\n\s*\n/).map((p) => `<p>${escape(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
  for (const sf of subject.files) {
    if (!names.has(sf.name) && pages.length === 0) body += `<div class="note">This file is missing: ${escape(sf.name)}</div>`;
  }
  pages.slice(0, MAX_PAGES).forEach((p, i) => {
    const path = `/f/page-${i + 1}.png`;
    out.set(path, p.f);
    body += `<img src="${path}" alt="Page ${i + 1}">`;
  });
  if (pages.length > MAX_PAGES) body += `<div class="note">Pages ${MAX_PAGES + 1} to ${pages.length} aren't shown.</div>`;
  return { html: shell(subject.title, body), files: out };
}
