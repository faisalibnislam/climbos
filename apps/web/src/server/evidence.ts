// Customer notes for Create visitors: pasted text and uploaded .txt, .csv or .pdf files. Each file is read once, then deleted.
// Contact details come out before anything reaches Claude, and the group keeps only one line on what it was based on.
import { cut } from "@climbos/cloud/cut";
import "server-only";
import { cleanEvidence, MOST_EVIDENCE } from "@climbos/engine";
import type { Args } from "@climbos/cloud/client";
import { cloud, CloudError } from "./cloud";

type Team = Args<"web", "teams.get">["team"];
/** What the person gave: pasted text and the ids of their uploaded files. */
export type Notes = { text?: string; files?: string[] };
/** The most of the pasted text that is read. */
export const MOST_PASTED = 200_000;
/** Reading stops after this much raw text: cleaning takes little out, so more would only be clipped. */
const MOST_RAW = 2 * MOST_EVIDENCE;
/** The audience when the person gave notes but no description. */
export const FROM_NOTES = "People like the customers in these notes";

export const hasNotes = (n?: Notes) => Boolean(n && (n.text?.trim() || n.files?.length));

/** The most PDF pages read: a report-sized file, not a book. */
const MOST_PAGES = 300;

/** The text of a PDF, page by page, read in this process with pdf.js. Up to `most` characters and 300 pages; a stopped request stops between pages. */
async function pdfText(bytes: Uint8Array, most: number, signal?: AbortSignal) {
  // pdf.js looks for its worker here before it tries to load one. Loading it ourselves also lets the build see the file.
  const g = globalThis as { pdfjsWorker?: unknown };
  // @ts-expect-error pdf.js ships no types for its worker.
  g.pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise, pages: string[] = [];
    let length = 0;
    for (let n = 1; n <= Math.min(doc.numPages, MOST_PAGES) && length < most; n++) {
      signal?.throwIfAborted();
      const items = (await (await doc.getPage(n)).getTextContent()).items as { str?: string; hasEOL?: boolean }[];
      const text = items.map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : " ")).join("").trim();
      pages.push(text);
      length += text.length;
    }
    return pages.filter(Boolean).join("\n\n");
  } finally { await task.destroy(); }
}

/** Reads one uploaded file. A PDF that can't be read stops it all with a plain sentence. */
async function readFile(f: { name: string; mime: string; url: string }, most: number, signal?: AbortSignal) {
  const r = await fetch(f.url, { signal }).catch(() => null);
  if (!r?.ok) throw new CloudError("not_found", "A file you added is gone. Add it again.");
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (f.mime !== "application/pdf") return decode(bytes).slice(0, most);
  return await pdfText(bytes, most, signal).catch((e: unknown) => {
    if (signal?.aborted) throw e;
    throw new CloudError("invalid", `climbOS couldn’t read the text in ${f.name}. Paste the text instead.`);
  });
}

/** Text in UTF-8, or UTF-16 when the file starts with its byte-order mark, as Excel and Notepad save it. */
const decode = (b: Uint8Array) => new TextDecoder(b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : "utf-8").decode(b);

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * The notes, cleaned and clipped, with one line on what they were. The uploaded files are deleted as soon as they are read,
 * whether or not reading worked.
 */
export async function gatherEvidence(who: { token: string; team: string }, notes: Notes, signal?: AbortSignal) {
  const at = { token: who.token, team: who.team as Team };
  const pasted = cut((notes.text ?? "").trim(), MOST_PASTED), ids = [...new Set(notes.files ?? [])].slice(0, 10), parts = pasted ? [pasted] : [];
  let read = 0, skipped = 0; // files that gave text, and files left unread because the text was already long enough
  if (ids.length) {
    // Only the files found as notes are deleted: the caller's own text, CSV or PDF uploads no test uses.
    let found: { id: string; name: string; mime: string; url: string }[] = [];
    try {
      found = await cloud("assets.evidence", { ...at, ids });
      if (found.length < ids.length) throw new CloudError("not_found", "A file you added is gone. Add it again.");
      let left = MOST_RAW - pasted.length;
      for (const f of found) {
        if (left <= 0) { skipped++; continue; }
        signal?.throwIfAborted();
        const text = (await readFile(f, left, signal)).trim();
        if (text) { parts.push(text); left -= text.length; read++; }
      }
    } finally { if (found.length) await cloud("assets.drop", { ...at, ids: found.map((f) => f.id) }).catch(() => undefined); }
  }
  const all = parts.join("\n\n---\n\n"), { text, removed } = cleanEvidence(all);
  // Cleaning changes the length a little, so a text that ends near the limit and came from more counts as clipped.
  const clipped = all.length > MOST_EVIDENCE && text.length > MOST_EVIDENCE - 500;
  if (!/[\p{L}\p{N}]/u.test(text.replaceAll("[removed]", ""))) throw new CloudError("invalid", "There is no text to read in what you added. A scanned PDF has none: paste the text instead.");
  const from = [pasted ? "pasted notes" : "", read ? count(read, "file", "files") : ""].filter(Boolean).join(" and ");
  const words = text.split(/\s+/).filter((w) => w && w !== "[removed]").length;
  const basedOn = `Written from ${from}, about ${count(words, "word", "words")}${clipped ? " (the first 60,000 characters)" : ""}.`
    + (removed ? ` ${count(removed, "contact detail", "contact details")} left out.` : "")
    + (skipped ? ` ${count(skipped, "file", "files")} not read: too much text.` : "");
  return { text, removed, basedOn };
}
