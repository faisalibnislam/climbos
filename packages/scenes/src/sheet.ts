// The slides of a deck and the pages of a document: what each one shows, and the bar around it.
import { isOffice, MOST_CELLS, MOST_ROWS, MOST_SHEETS, PDF, readDoc, textDoc, type DocBlock, type DocSheet, type Subject } from "@climbos/engine";
import { BLUE, doc, pageFile } from "./doc.ts";
import { docOf, firstLine, isGap, NO_CHART, NO_DRAWING, NOT_SHOWN, pageNo, textsOf, visible } from "./doc-files.ts";
import { escape } from "./html.ts";
import type { Scene, SceneFile } from "./index.ts";
import { PAGE_PICTURE } from "./page.ts";
import { pictureSize } from "./picture.ts";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const note = (text: string) => `<p class="note">${escape(text)}</p>`;

const fault = (what: string, thing: string) => note(`${what} That is a fault of this study, not of the ${thing}.`);

/** Whether words run right to left: the way their first letter does. */
const rightToLeft = (words: string) => /^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(words);
const rows = (table: string[][]) => table.map((r, i) => `<tr>${r.map((c) => (i ? `<td dir="auto">${escape(c)}</td>` : `<th scope="col" dir="auto">${escape(c)}</th>`)).join("")}</tr>`).join("");
/** Escaped words, with what stands between two pairs of stars in bold. Only for pasted text: in a file the stars are the author's. */
const bold = (text: string) => escape(text).replace(/\*\*(?=[^\s*])([^*\n]*[^\s*]|[^\s*])\*\*/g, "<b>$1</b>");
const missing = (what: string) => note(`There is a ${what} here. A PowerPoint or Word file is shown as its words, tables and pictures only.`);
function blockHtml(b: DocBlock, path: (pic: string) => string, thing: string, pasted: boolean): string {
  const words = pasted ? bold : escape;
  if (b.t === "h") return `<h${b.level + 1} dir="auto">${words(b.text)}</h${b.level + 1}>`;
  if (b.t === "li") return `<li>${words(b.text)}</li>`;
  if (b.t === "p") return b.text === NOT_SHOWN ? fault("This picture couldn’t be shown.", thing) : isGap(b) && !pasted ? missing(b.text === NO_CHART ? "chart" : "drawing") : `<p dir="auto">${words(b.text)}</p>`;
  if (b.t === "pic") return `<img decoding="sync" src="${escape(path(b.name))}" alt="${escape(oneLine(b.alt) || "A picture")}">`;
  // Rows and columns past the most were left out when the file was read, and nothing says how many.
  const cut = b.rows.length >= MOST_ROWS || b.rows.some((r) => r.length >= MOST_CELLS);
  return `<div class="wide"><table dir="${rightToLeft(b.rows.flat().join(" ")) ? "rtl" : "ltr"}">${rows(b.rows)}</table></div>${cut ? note(`Tables are shown up to ${MOST_ROWS} rows and ${MOST_CELLS} columns.`) : ""}`;
}
const said = (b: DocBlock) => (b.t === "table" ? b.rows.flat() : [b.t === "pic" ? b.alt : b.text]);
/** A slide's or a page's words, tables and pictures. Every word is escaped, and an address stays text. The title is said once: as a heading, unless its words are on the sheet already. `pasted` is for text someone typed or pasted, whose **stars** make words bold. */
export function sheetHtml(sheet: DocSheet, path: (pic: string) => string, thing = "document", pasted = false): string {
  const title = oneLine(sheet.title), there = !title || sheet.blocks.some((b) => said(b).some((t) => oneLine(t).startsWith(title)));
  const body = sheet.blocks.map((b, i, all) => `${b.t === "li" && all[i - 1]?.t !== "li" ? `<ul dir="auto">` : ""}${blockHtml(b, path, thing, pasted)}${b.t === "li" && all[i + 1]?.t !== "li" ? "</ul>" : ""}`).join("");
  return (there ? "" : `<h2 dir="auto">${(pasted ? bold : escape)(title)}</h2>`) + body;
}

/** What differs between a deck and a document: their words, their paths, and whether something comes after the last sheet. */
export type Viewer = {
  noun: "slide" | "page"; thing: string; at: (n: number) => string; list: string; listName: string; previous: string; next: string;
  end?: { path: string; says: string; back: string }; phone: boolean; beside: boolean; css: string;
};
/** `html` is the inside of the sheet, and `read` is whether there is anything on it to see or read. `larger` holds the insides of its larger pages, for a sheet that is a picture. */
type Leaf = { title: string; html: string; read: boolean; larger?: string[] };

// Twice the width would cut the words down the middle, so the halves share a strip of 15 percent and the whole is 1.85 times as wide.
const WIDE = 1.85;
/** The height of one part, in widths of the window, and how much two parts share. A page never has more than MOST_LARGER parts. */
const PART = 1.35, SHARED = 0.08, MOST_LARGER = 12;
/** A drawn sheet at nearly twice its size: each part is a band of it, the half that is read first above the other, so nothing is wider than the window. */
function largerOf(src: string, alt: string, { width, height }: { width: number; height: number }, rtl: boolean): string[] {
  const tall = (height / width) * WIDE, n = Math.min(MOST_LARGER, Math.max(1, Math.ceil(tall / PART))), high = n > 1 ? tall / n + SHARED : tall;
  const half = (name: "Left" | "Right", top: number, says: string) => { const left = name === "Left" ? 0 : WIDE - 1; return `<p class="half">${name} half</p><div class="crop" style="aspect-ratio:1/${high.toFixed(4)}"><img decoding="sync" style="margin:${top ? `-${(top * 100).toFixed(2)}` : "0"}% 0 0 ${left ? `-${(left * 100).toFixed(2)}%` : "0"}" src="${src}" alt="${says}"></div>`; };
  return Array.from({ length: n }, (_, i) => { const top = Math.min((i * tall) / n, tall - high); return rtl ? half("Right", top, alt) + half("Left", top, "The left half of the same picture") : half("Left", top, alt) + half("Right", top, "The right half of the same picture"); });
}

/** The subject's sheets, its pictures added to `out`, and how many sheets it has in all. */
function leavesOf(subject: Subject, files: SceneFile[], view: Viewer, out: Map<string, SceneFile>, ready?: DocSheet[], say?: (text: string) => string): { leaves: Leaf[]; total: number; plain: boolean } {
  const file = ready ? null : readDoc(subject).file, Noun = view.noun === "slide" ? "Slide" : "Page";
  const drawn = (f: SceneFile, n: number, text: string): Leaf => {
    if (f.late) return { title: "", html: fault("This page took too long to draw.", view.thing), read: false };
    const size = pictureSize(f.bytes, f.mime, PAGE_PICTURE);
    if (!size) return { title: "", html: fault(`This ${view.noun} couldn’t be shown.`, view.thing), read: false };
    const src = `/f/d/${n}`, alt = escape(visible(text) ? text.trim() : `${Noun} ${n}, a picture with no text behind it`);
    out.set(src, f);
    // Drawn before anything else is, or a reader's first look at a large page can be a blank one.
    return { title: visible(text) ? firstLine(text) : "", larger: largerOf(src, alt, size, rightToLeft(text)), html: `<img decoding="sync" class="${size.width > size.height ? "drawn flat" : "drawn"}" src="${src}" alt="${alt}">`, read: true };
  };
  if (file && !isOffice(file.mime)) {
    if (file.mime !== PDF) {
      const own = files.find((f) => f.name === file.name && f.from === undefined);
      return { leaves: own ? [drawn(own, 1, "")] : [], total: 1, plain: false };
    }
    const texts = textsOf(files, file.name), all = files.filter((f) => f.from === file.name && pageNo(f) > 0).sort((a, b) => pageNo(a) - pageNo(b));
    return { leaves: all.slice(0, MOST_SHEETS).map((f, i) => drawn(f, i + 1, texts[pageNo(f) - 1]?.text ?? "")), total: all.length, plain: false };
  }
  // A deck is always a file. Only a document can be pasted.
  const read = ready ? { sheets: ready, total: ready.length } : file ? docOf(files, file.name, say) : view.noun === "page" ? textDoc(subject.text ?? "") : null;
  if (!read) return { leaves: [], total: 0, plain: false };
  const pasted = !ready && !file;
  // The scene gives each picture an address of its own, so a name from a file never becomes one.
  const paths = new Map<string, string>();
  const path = (name: string) => {
    const known = paths.get(name);
    if (known) return known;
    const src = `/f/d/pic-${paths.size + 1}`, pic = files.find((f) => f.name === name && f.from === file?.name && pictureSize(f.bytes, f.mime));
    paths.set(name, src);
    if (pic) out.set(src, pic);
    return src;
  };
  const leaves = read.sheets.map((s): Leaf => {
    const title = visible(s.title) ? oneLine(s.title) : "", blocks = s.blocks.filter((b) => b.t === "pic" || said(b).some(visible));
    return { title: pasted ? title.replaceAll("**", "") : title, html: sheetHtml({ title, blocks }, path, view.thing, pasted) || note(`Nothing on this ${view.noun} could be shown.`), read: title !== "" || blocks.some((b) => !isGap(b)) };
  });
  return { leaves, total: read.total, plain: file !== null };
}

const CSS = `nav{position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:4px 8px;min-height:48px;padding:6px 12px;border-bottom:1px solid #dcdfe4;background:#fff;font-size:15px;line-height:20px}
nav a{padding:7px 12px;border:1px solid #cfd3d9;border-radius:8px;text-decoration:none}
.zoomed{display:none}
@media(max-width:1000px){.zoomed{display:inline-block}}
nav span{padding:7px 4px;color:#5b6068;font-variant-numeric:tabular-nums}
.only{margin:0;padding:8px 16px;background:#f4f5f7;color:#5b6068;font-size:13px;line-height:18px;text-align:center}
main{min-width:0;overflow:clip}
main h2,main h3,main h4{margin:0 0 12px;line-height:1.25}
main h2{font-size:26px}
main h3{font-size:21px}
main h4{font-size:17px}
main p{margin:0 0 14px;white-space:pre-line}
main ul{margin:0 0 14px;padding:0 24px}
/* The list runs the way its words do. A line in another direction reads its own way, and stays beside its mark. */
main li{margin:0 0 6px;white-space:pre-line;unicode-bidi:plaintext;text-align:match-parent}
main img{margin:0 auto 14px}
main .drawn{margin:0 auto}
.half{margin:0;padding:6px 12px;background:#f4f5f7;color:#5b6068;font-size:13px;line-height:18px}
.crop{overflow:hidden}
.crop img{display:block;width:185%;max-width:none}
.wide{margin:0 0 14px;overflow-x:auto;overflow-y:hidden}
table{width:100%;border-collapse:collapse;font-size:15px;line-height:1.4}
th,td{min-width:64px;padding:7px 9px;border:1px solid #dcdfe4;text-align:start;vertical-align:top}
th{background:#f4f5f7}
/* A visitor can't swipe a table sideways, so on a phone its columns get narrow before any is out of sight. */
@media(max-width:430px){table{font-size:13px}th,td{min-width:40px;padding:6px 5px}}
main .note{margin:0 0 14px;padding:10px 14px;border-radius:8px;background:#f4f5f7;color:#5b6068;font-size:15px}
.list{max-width:720px;margin:0 auto;padding:24px 20px}
.list ol,aside ol{margin:0;padding:0;list-style:none}
.list a,aside a{display:flex;gap:10px;padding:9px 10px;border-radius:8px;text-decoration:none}
.list b,aside b{min-width:22px;color:#5b6068;font-weight:400;font-variant-numeric:tabular-nums}
.list a span,aside a span{min-width:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;unicode-bidi:isolate}
.done a{color:${BLUE}}
`;

/** A deck or a document as pages with links between them. Throws "unread" when there is nothing at all to see or read, so it never plays blank. `say` gives the words of a PowerPoint or Word file as this reader gets them. */
export function sheetsScene(subject: Subject, files: SceneFile[], view: Viewer, ready?: DocSheet[], say?: (text: string) => string): Scene {
  const out = new Map<string, SceneFile>(), { leaves, total, plain } = leavesOf(subject, files, view, out, ready, say);
  if (!leaves.some((l) => l.read)) throw new Error("unread");
  const Noun = view.noun === "slide" ? "Slide" : "Page", last = leaves.length, css = CSS + view.css, listed = last > 1;
  const bar = (inside: string) => `<nav aria-label="${Noun}s">${inside}</nav>`, link = (to: string, words: string) => `<a href="${to}">${words}</a>`;
  const list = (on = 0) => `<ol>${leaves.map((l, i) => `<li><a href="${view.at(i + 1)}"${on === i + 1 ? ` aria-current="page"` : ""}><b>${i + 1}</b><span dir="auto">${escape(l.title || `${Noun} ${i + 1}`)}</span></a></li>`).join("")}</ol>`;
  const rest = total - last, over = rest <= 0 ? "" : note(rest === 1 ? `${Noun} ${total} isn’t shown.` : `${Noun}s ${last + 1} to ${total} aren’t shown.`);
  const name = (l: Leaf, n: number) => `${Noun} ${n} of ${last}${l.title ? `: ${l.title}` : ""}`, bigger = (n: number, part = 1) => `${n === 1 ? "" : view.at(n)}/larger${part > 1 ? `/${part}` : ""}`;
  const pages = leaves.map((l, i) => {
    const n = i + 1, next = n < last ? view.at(n + 1) : view.end?.path;
    const larger = l.larger ? `<a href="${bigger(n)}"${view.phone ? "" : ` class="zoomed"`}>Larger</a>` : "";
    const top = bar([n > 1 && link(view.at(n - 1), view.previous), `<span>${Noun} ${n} of ${last}</span>`, next && link(next, view.next), larger, listed && link(view.list, view.listName)].filter(Boolean).join(""));
    const main = `<main><div class="sheet">${l.html}${n === last ? over : ""}</div></main>`;
    // A reader who made the pages larger keeps them so, as in any PDF reader, until they go back to normal size.
    l.larger?.forEach((inside, p, all) => {
      const part = p + 1, many = all.length;
      const ways = [link(view.at(n), "Back to normal size"), part > 1 && link(bigger(n, part - 1), "Previous part"), `<span>${Noun} ${n} of ${last}${many > 1 ? `, part ${part} of ${many}` : ""}</span>`, part < many && link(bigger(n, part + 1), "Next part"), next && link(leaves[n]?.larger ? bigger(n + 1) : next, view.next)];
      out.set(bigger(n, part), pageFile(doc(`${name(l, n)}, larger`, css, `${bar(ways.filter(Boolean).join(""))}<main>${inside}</main>`)));
    });
    // The report reads a sheet's number, how many there are and its title from here.
    return doc(name(l, n), css, `${top}${plain ? `<p class="only">Shown without its design: words and pictures only.</p>` : ""}${view.beside && listed ? `<div class="beside"><aside aria-label="Contents">${list(n)}</aside>${main}</div>` : main}`);
  });
  pages.slice(1).forEach((html, i) => out.set(view.at(i + 2), pageFile(html)));
  if (listed) out.set(view.list, pageFile(doc(view.listName, css, `${bar(link(view.at(1), `First ${view.noun}`))}<main class="list"><h2>${view.listName}</h2>${list()}</main>`)));
  if (view.end) out.set(view.end.path, pageFile(doc(view.end.says, css, `${bar(link(view.at(last), view.previous) + (listed ? link(view.list, view.listName) : ""))}<main class="done"><p>${view.end.says}</p>${link(view.at(1), view.end.back)}</main>`)));
  return { html: pages[0]!, files: out, read: view.at(1), message: ".sheet" };
}
