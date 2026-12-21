// Picks the email under test from what the person gave us.
import type { Subject } from "@climbos/engine";
import { imagesOf, previewFrom } from "./html.ts";
import { capHtml, MAX_EMAIL, MAX_HTML, parseEml, TOO_BIG, type Email } from "./parse.ts";

export type EmailFile = { name: string; mime: string; bytes: Uint8Array };

const filled = (s: string | undefined) => (s && s.trim() ? s : undefined);
const ext = (f: EmailFile, ...e: string[]) => e.some((x) => f.name.toLowerCase().endsWith(x));
/** A file's type without its parameters, such as "text/html" from "text/html; charset=utf-8". */
const typeOf = (f: EmailFile) => f.mime.split(";")[0]!.trim().toLowerCase();
/** An email file by its name or, for one without the extension (an API upload may have none), by its type. */
const isEml = (f: EmailFile) => ext(f, ".eml") || typeOf(f) === "message/rfc822";
const isHtml = (f: EmailFile) => ext(f, ".html", ".htm") || typeOf(f) === "text/html";
const isTxt = (f: EmailFile) => ext(f, ".txt") || typeOf(f) === "text/plain";

// Reads an .html file in its own charset: a byte-order mark, then <meta charset>, then UTF-8.
export function decodeHtml(b: Uint8Array): string {
  const bom = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? "utf-8" : b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : null;
  let label = bom;
  if (!label) {
    const head = new TextDecoder("latin1").decode(b.subarray(0, 2048));
    label = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ?? "utf-8";
  }
  try { return new TextDecoder(label).decode(b); } catch { return new TextDecoder("utf-8").decode(b); }
}

/**
 * A page fetched with its charset in the HTTP header, which wins over the page's own <meta charset>, as UTF-8 that says so,
 * so it reads the same wherever the kept file is opened later. A byte-order mark or an unknown charset leaves it as it is.
 */
export function htmlInCharset(b: Uint8Array, charset?: string): Uint8Array {
  const bom = (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) || (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff);
  if (!charset || bom) return b;
  let text: string;
  try { text = new TextDecoder(charset).decode(b); } catch { return b; }
  return new TextEncoder().encode(`<meta charset="utf-8">${text}`);
}

// `o.base` is kept for callers that resolve links later; the email itself keeps what was written.
export async function emailOf(subject: Subject, files: EmailFile[], _o: { base?: string } = {}): Promise<Email> {
  const eml = files.find(isEml);
  const htm = files.find((f) => !isEml(f) && isHtml(f));
  // A .txt counts only without an .eml or .html, and reads like pasted plain text.
  const txt = eml || htm ? undefined : files.find(isTxt);
  if ((eml ?? htm ?? txt)?.bytes.length! > MAX_EMAIL || (subject.text ?? "").length > MAX_EMAIL) throw new Error(TOO_BIG);
  let e: Email;
  if (eml) e = await parseEml(eml.bytes);
  else {
    const isHtml = !!htm || (!txt && subject.fields.format === "html");
    const raw = htm ? decodeHtml(htm.bytes) : txt ? new TextDecoder("utf-8").decode(txt.bytes) : (subject.text ?? "");
    const cap = capHtml(isHtml ? raw : null);
    const body = isHtml ? (cap.html ?? "") : raw.slice(0, MAX_HTML);
    e = {
      subject: "", preview: previewFrom(isHtml ? body : null, isHtml ? null : body), fromName: "", fromAddress: "", replyTo: null,
      html: isHtml ? body : null, text: isHtml ? null : body, source: isHtml ? "html" : "text",
      parts: { html: isHtml, text: !isHtml }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [],
      size: new TextEncoder().encode(raw).length, droppedInline: 0, htmlCut: cap.cut || (!isHtml && raw.length > MAX_HTML),
    };
  }
  return {
    ...e,
    subject: filled(subject.title) ?? e.subject,
    preview: filled(subject.fields.preview) ?? e.preview,
    fromName: filled(subject.fields.fromName) ?? e.fromName,
    fromAddress: filled(subject.fields.fromAddress) ?? e.fromAddress,
  };
}

export function previewOf(email: Email): string {
  return email.preview || previewFrom(email.html, email.text);
}

// Pictures the web server may fetch once at start: real web addresses, no tracking pixels.
export function remoteImages(email: Email, most = 20): string[] {
  const seen = new Set<string>();
  for (const i of imagesOf(email.html ?? "")) {
    if (!/^https?:\/\//i.test(i.src) || i.pixel) continue;
    seen.add(i.src);
    if (seen.size >= most) break;
  }
  return [...seen];
}
