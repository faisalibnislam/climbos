// Picks the email under test from what the person gave us.
import type { Subject } from "@climbos/engine";
import { imagesOf, previewFrom } from "./html.ts";
import { parseEml, type Email } from "./parse.ts";

export type EmailFile = { name: string; mime: string; bytes: Uint8Array };

const filled = (s: string | undefined) => (s && s.trim() ? s : undefined);
const ext = (f: EmailFile, ...e: string[]) => e.some((x) => f.name.toLowerCase().endsWith(x));

// `o.base` is kept for callers that resolve links later; the email itself keeps what was written.
export async function emailOf(subject: Subject, files: EmailFile[], _o: { base?: string } = {}): Promise<Email> {
  const eml = files.find((f) => ext(f, ".eml"));
  const htm = files.find((f) => ext(f, ".html", ".htm"));
  let e: Email;
  if (eml) e = await parseEml(eml.bytes);
  else {
    const dec = (b: Uint8Array) => new TextDecoder().decode(b);
    const isHtml = !!htm || subject.fields.format === "html";
    const body = htm ? dec(htm.bytes) : (subject.text ?? "");
    e = {
      subject: "", preview: previewFrom(isHtml ? body : null, isHtml ? null : body), fromName: "", fromAddress: "", replyTo: null,
      html: isHtml ? body : null, text: isHtml ? null : body, source: isHtml ? "html" : "text",
      parts: { html: isHtml, text: !isHtml }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [],
      size: new TextEncoder().encode(body).length,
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
